import { readFileSync } from 'node:fs';
import type { Box } from '@auditr/core';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import type { Sobriety } from '@auditr/core';
import { HIDE_OVERLAYS, RESTORE_OVERLAYS, assertWebUrl } from '../scan.ts';
import { NetworkLog, probeScroll, startCoverage, stopCoverage, summarizeNetwork, type NetworkSummary, type ResourceEntry } from '../network.ts';
import { collectSobriety } from '../sobriety.ts';

const PAGE_LIB = readFileSync(new URL('./page-lib.js', import.meta.url), 'utf8');
// tsx/esbuild (keepNames) insère `__name(...)` dans les fonctions passées au navigateur.
const NAME_SHIM = 'globalThis.__name = globalThis.__name || ((f) => f);';

export type Collector = 'page' | 'images' | 'headings' | 'structure' | 'links' | 'forms' | 'tables' | 'frames' | 'media';
export const COLLECTORS: Collector[] = ['page', 'images', 'headings', 'structure', 'links', 'forms', 'tables', 'frames', 'media'];

/** Ce que l'arbre d'accessibilité du navigateur expose pour un élément : ce que reçoit un lecteur d'écran. */
export interface AxInfo {
  role?: string;
  name?: string;
  description?: string;
  ignored?: boolean;
  /** Le nœud n'existe pas dans l'arbre d'accessibilité (élément non exposé). */
  absent?: boolean;
  states?: Record<string, unknown>;
}

/** Un nœud exposé aux technologies d'assistance, dans l'ordre de lecture. */
export interface AxLine {
  n: number;
  /** Profondeur dans l'arbre (parents exposés seulement). */
  depth: number;
  /** Rôle calculé par le navigateur (ARIA ou implicite). */
  role: string;
  /** Nom accessible calculé (absent si vide). */
  name?: string;
  description?: string;
  value?: string;
  /** États et propriétés : level, checked, expanded, required, invalid, focusable… */
  props?: Record<string, unknown>;
  box?: Box;
}

export interface KeyStep {
  n: number;
  selector: string;
  tag: string;
  name?: string;
  role?: string;
  tabindex?: string;
  box?: Box;
  /** La zone de l'élément change-t-elle à l'écran quand il prend le focus ? */
  focusVisible: boolean;
  outline: string;
  /** Le focus remonte nettement plus haut que l'élément précédent. */
  jumpsBack?: boolean;
}

export type Variant = 'reflow-320' | 'zoom-200' | 'text-spacing' | 'no-css';

/** Rôles sans intérêt pour la lecture : on remonte leurs enfants d'un cran. */
const TRANSPARENT = new Set(['generic', 'none', 'presentation', 'InlineTextBox', 'LineBreak', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell']);
const NOISY_PROPS = new Set(['editable', 'settable', 'readonly', 'multiline', 'hiddenRoot', 'root', 'url']);

let sharedBrowser: Promise<Browser> | undefined;
function browser(): Promise<Browser> {
  sharedBrowser ??= chromium.launch({ headless: true });
  return sharedBrowser;
}
export async function closeSharedBrowser(): Promise<void> {
  const b = sharedBrowser;
  sharedBrowser = undefined;
  await (await b)?.close();
}

/**
 * Une page ouverte dans un vrai navigateur, que l'agent explore à sa guise.
 * La page est celle qu'un utilisateur voit : JavaScript exécuté (Angular,
 * React…), donc DOM rendu, pas le source HTML.
 *
 * Ces outils sont des **instruments** : ils montrent ce que la page expose
 * (arbre d'accessibilité, ordre de tabulation, rendu à 320 px…). Décider si
 * un critère est respecté reste un jugement, de l'agent puis de l'humain.
 */
export class PageSession {
  /** Tout ce que la page a reçu depuis l'ouverture de la session. */
  readonly network: NetworkLog;

  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private cdp: CDPSession,
    readonly viewport: { width: number; height: number },
  ) {
    this.network = new NetworkLog(page);
  }

  static async open(url: string, opts: { viewport?: { width: number; height: number }; timeoutMs?: number; browser?: Browser } = {}): Promise<PageSession> {
    assertWebUrl(url);
    const viewport = opts.viewport ?? { width: 1280, height: 800 };
    const b = opts.browser ?? (await browser());
    const context = await b.newContext({ viewport, deviceScaleFactor: 1, locale: 'fr-FR' });
    await context.addInitScript({ content: NAME_SHIM });
    await context.addInitScript({ content: PAGE_LIB });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const s = new PageSession(context, page, cdp, viewport);
    await s.network.watchProtocols();
    await startCoverage(page);
    await s.goto(url, opts.timeoutMs);
    return s;
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
  }

  async goto(url: string, timeoutMs = 30_000) {
    assertWebUrl(url);
    await this.page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
    await this.settle();
    return this.where();
  }

  async where() {
    return { url: this.page.url(), title: await this.page.title() };
  }

  /** Laisse le temps aux frameworks de rendre (réseau calme, ou 5 s au plus). */
  private async settle() {
    await this.page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
  }

  private lib<T>(call: string): Promise<T> {
    return this.page.evaluate(`(() => { if (!window.__auditr) { ${PAGE_LIB} } return window.__auditr.${call}; })()`) as Promise<T>;
  }

  // ── Arbre d'accessibilité (CDP) ────────────────────────────────────────

  private async axTree() {
    await this.cdp.send('Accessibility.enable');
    const { nodes } = await this.cdp.send('Accessibility.getFullAXTree');
    return nodes;
  }

  private static axOf(node: any): AxInfo {
    const states: Record<string, unknown> = {};
    for (const p of node.properties ?? []) states[p.name] = p.value?.value;
    return {
      role: node.role?.value,
      name: node.name?.value || undefined,
      description: node.description?.value || undefined,
      ignored: node.ignored || undefined,
      states: Object.keys(states).length ? states : undefined,
    };
  }

  /** Associe aux éléments marqués par un collecteur leur nœud d'accessibilité. */
  private async axForMarked(): Promise<Map<string, AxInfo>> {
    const { root } = await this.cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const backendByMark = new Map<number, string>();
    const walk = (n: any) => {
      const attrs: string[] = n.attributes ?? [];
      const i = attrs.indexOf('data-auditr-i');
      if (i >= 0) backendByMark.set(n.backendNodeId, attrs[i + 1]);
      for (const c of n.children ?? []) walk(c);
      for (const c of n.shadowRoots ?? []) walk(c);
      if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    const out = new Map<string, AxInfo>();
    for (const node of await this.axTree()) {
      const mark = node.backendDOMNodeId !== undefined ? backendByMark.get(node.backendDOMNodeId) : undefined;
      if (mark) out.set(mark, PageSession.axOf(node));
    }
    return out;
  }

  // ── Inventaires ────────────────────────────────────────────────────────

  /**
   * Inventaire d'un type de contenu sur la page rendue, enrichi de ce que le
   * navigateur expose aux technologies d'assistance (`ax`).
   */
  async collect(what: Collector): Promise<unknown> {
    if (!COLLECTORS.includes(what)) throw new Error(`Inventaire inconnu : ${what} (attendus : ${COLLECTORS.join(', ')})`);
    await this.lib('unmarkAll()');
    const data = await this.lib<any>(`${what}()`);
    const ax = await this.axForMarked();
    const enrich = (v: any): any => {
      if (Array.isArray(v)) return v.map(enrich);
      if (v && typeof v === 'object') {
        const o: any = {};
        for (const [k, x] of Object.entries(v)) if (k !== 'i') o[k] = enrich(x);
        // Absent de l'arbre d'accessibilité : l'élément n'est pas exposé aux technologies d'assistance.
        if (typeof v.i === 'string') o.ax = ax.get(v.i) ?? { ignored: true, absent: true };
        return o;
      }
      return v;
    };
    const out = enrich(data);
    await this.lib('unmarkAll()');
    return out;
  }

  /** Vignettes d'éléments (ex. chaque image, pour juger la pertinence de son alternative). */
  async crops(boxes: (Box | undefined)[], max = 24): Promise<(Uint8Array | null)[]> {
    const out: (Uint8Array | null)[] = [];
    for (const b of boxes.slice(0, max)) {
      if (!b || b.width < 2 || b.height < 2) {
        out.push(null);
        continue;
      }
      const clip = { x: Math.max(0, b.x - 4), y: Math.max(0, b.y - 4), width: Math.min(b.width + 8, 1200), height: Math.min(b.height + 8, 900) };
      out.push(new Uint8Array(await this.page.screenshot({ type: 'jpeg', quality: 70, fullPage: true, clip }).catch(() => Buffer.alloc(0))));
    }
    return out;
  }

  // ── Réseau et sobriété ─────────────────────────────────────────────────

  /**
   * Ressources reçues depuis le repère `since` (rendu par l'appel précédent) :
   * pour voir ce qu'une action (saisie, clic) déclenche comme requêtes.
   */
  async networkSince(since = 0, limit = 150): Promise<{ mark: number; entries: Omit<ResourceEntry, 'phase'>[]; summary: NetworkSummary }> {
    await this.network.flush();
    const all = this.network.entries;
    return {
      mark: all.length,
      entries: all.slice(since, since + limit).map(({ phase: _, ...e }) => e),
      summary: summarizeNetwork(all.slice(since), this.page.url()),
    };
  }

  /**
   * Inventaire de sobriété de la page dans son état actuel, comme le scan
   * RGESN : la couverture du code porte sur ce qui s'est exécuté depuis le
   * dernier chargement (ou le dernier inventaire), puis la sonde de
   * défilement fait descendre la page jusqu'en bas.
   */
  async sobriety(): Promise<Sobriety> {
    const coverage = await stopCoverage(this.page);
    await startCoverage(this.page);
    const scroll = await probeScroll(this.page, this.network);
    return collectSobriety(this.page, this.network, coverage, scroll, (call) => this.lib(call));
  }

  // ── Arbre d'accessibilité ──────────────────────────────────────────────

  /**
   * L'arbre d'accessibilité calculé par Chromium, dans l'ordre de lecture :
   * rôle, nom accessible, description, valeur et états de chaque nœud exposé.
   * C'est l'entrée que le navigateur fournit à NVDA, JAWS, VoiceOver ou
   * TalkBack. Ce n'est PAS une simulation de lecteur : prédire l'annonce de
   * chaque lecteur, et leurs écarts, reste le travail de l'agent.
   */
  async accessibilityTree(opts: { offset?: number; limit?: number; boxes?: boolean; textNodes?: boolean } = {}): Promise<{ nodes: AxLine[]; total: number }> {
    const all = await this.axTree();
    const byId = new Map(all.map((n: any) => [n.nodeId, n]));
    const flat: (Omit<AxLine, 'n' | 'box'> & { backend?: number })[] = [];
    const visit = (n: any, depth: number) => {
      if (!n) return;
      const role: string = n.role?.value ?? '';
      const isText = role === 'StaticText';
      const skip = n.ignored || TRANSPARENT.has(role) || (isText && opts.textNodes === false);
      if (!skip) {
        const props: Record<string, unknown> = {};
        for (const p of n.properties ?? []) if (!NOISY_PROPS.has(p.name)) props[p.name] = p.value?.value;
        const name = (n.name?.value ?? '').trim();
        // Un texte qui répète le nom de son parent (lien, bouton, titre) n'apporte rien.
        const parent = flat.at(-1);
        if (!(isText && parent && parent.depth === depth - 1 && parent.name === name)) {
          flat.push({
            depth,
            role: isText ? 'text' : role,
            name: name || undefined,
            description: n.description?.value || undefined,
            value: n.value?.value !== undefined && n.value?.value !== '' ? String(n.value.value) : undefined,
            props: Object.keys(props).length ? props : undefined,
            backend: n.backendDOMNodeId,
          });
        }
      }
      for (const c of n.childIds ?? []) visit(byId.get(c), skip ? depth : depth + 1);
    };
    const root = all.find((n: any) => n.role?.value === 'RootWebArea') ?? all[0];
    visit(root, 0);

    const offset = opts.offset ?? 0;
    const slice = flat.slice(offset, offset + (opts.limit ?? 300));
    const { scrollX, scrollY } = (await this.page.evaluate('({ scrollX, scrollY })')) as { scrollX: number; scrollY: number };
    const out: AxLine[] = [];
    for (const [k, { backend, ...l }] of slice.entries()) {
      let box: Box | undefined;
      if (opts.boxes !== false && backend !== undefined && l.role !== 'text' && l.role !== 'RootWebArea') {
        try {
          const { model } = await this.cdp.send('DOM.getBoxModel', { backendNodeId: backend });
          const [x1, y1, x2, , , y3] = model.border;
          box = { x: Math.round(x1 + scrollX), y: Math.round(y1 + scrollY), width: Math.round(x2 - x1), height: Math.round(y3 - y1) };
        } catch {
          box = undefined;
        }
      }
      out.push({ n: offset + k + 1, ...l, box });
    }
    return { nodes: out, total: flat.length };
  }

  // ── Clavier ────────────────────────────────────────────────────────────

  /**
   * Parcourt la page à la touche Tab et relève, à chaque étape, l'élément
   * focalisé, sa position et si la prise de focus se voit (la zone de
   * l'élément change-t-elle quand il prend le focus ?).
   */
  async keyboard(opts: { max?: number; withCrops?: boolean } = {}): Promise<{
    steps: KeyStep[];
    ended: 'cycle' | 'left-page' | 'max' | 'trap';
    /**
     * Appuis sur Tab après lesquels aucun élément n'a le focus. Une perte
     * isolée à la fin est la sortie vers le navigateur ; ailleurs, c'est un
     * élément qui rejette le focus (ex. `onfocus="blur()"`).
     */
    focusLost: { afterStep: number; afterSelector?: string; presses: number }[];
    crops: (Uint8Array | null)[];
  }> {
    const max = opts.max ?? 60;
    const focusLost: { afterStep: number; afterSelector?: string; presses: number }[] = [];
    let lostRun = 0;
    await this.page.evaluate('document.activeElement && document.activeElement.blur(); scrollTo(0, 0)');
    const steps: KeyStep[] = [];
    const crops: (Uint8Array | null)[] = [];
    let ended: 'cycle' | 'left-page' | 'max' | 'trap' = 'max';
    let prevY: number | undefined;
    let repeats = 0;
    for (let n = 1; n <= max; n++) {
      await this.page.keyboard.press('Tab');
      await this.page.waitForTimeout(60);
      const f = await this.lib<any>('focused()');
      if (!f) {
        if (lostRun++ === 0) focusLost.push({ afterStep: steps.length, afterSelector: steps.at(-1)?.selector, presses: 1 });
        else focusLost[focusLost.length - 1].presses++;
        if (lostRun >= 25) {
          ended = 'left-page';
          break;
        }
        continue;
      }
      lostRun = 0;
      if (steps.length && steps[0].selector === f.selector) {
        ended = 'cycle';
        break;
      }
      if (steps.length && steps[steps.length - 1].selector === f.selector) {
        if (++repeats >= 2) {
          ended = 'trap';
          break;
        }
        continue;
      }
      repeats = 0;
      let focusVisible = true;
      let crop: Uint8Array | null = null;
      const v = f.viewportBox;
      if (v && v.width > 0 && v.height > 0 && f.inViewport) {
        const clip = {
          x: Math.max(0, v.x - 6),
          y: Math.max(0, v.y - 6),
          width: Math.min(v.width + 12, this.viewport.width),
          height: Math.min(v.height + 12, this.viewport.height),
        };
        const on = await this.page.screenshot({ clip, type: 'png' });
        await this.lib('blurActive()');
        await this.page.waitForTimeout(40);
        const off = await this.page.screenshot({ clip, type: 'png' });
        await this.lib('refocus()');
        focusVisible = !on.equals(off);
        if (opts.withCrops) crop = new Uint8Array(on);
      }
      const step: KeyStep = {
        n: steps.length + 1,
        selector: f.selector,
        tag: f.tag,
        name: f.name,
        role: f.role,
        tabindex: f.tabindex,
        box: f.box,
        focusVisible,
        outline: f.outline,
      };
      if (prevY !== undefined && f.box && f.box.y < prevY - 80) step.jumpsBack = true;
      prevY = f.box?.y ?? prevY;
      steps.push(step);
      crops.push(crop);
    }
    return { steps, ended, focusLost, crops };
  }

  // ── Variantes de présentation ──────────────────────────────────────────

  /**
   * Met la page dans une condition d'usage et relève ce qui casse :
   * - `reflow-320` : 320 px de large (RGAA 10.11, WCAG 1.4.10) ;
   * - `zoom-200` : équivalent d'un zoom à 200 % (fenêtre deux fois plus étroite) ;
   * - `text-spacing` : espacements WCAG 1.4.12 (RGAA 10.12) ;
   * - `no-css` : feuilles de style désactivées (RGAA 10.2, 10.3).
   * La page est remise dans son état d'origine ensuite.
   */
  async variant(v: Variant): Promise<{ report: unknown; screenshot: Uint8Array }> {
    const shot = async () => new Uint8Array(await this.page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: this.page.viewportSize()!.width, height: Math.min(6000, await this.page.evaluate('document.documentElement.scrollHeight') as number) } }));
    if (v === 'reflow-320' || v === 'zoom-200') {
      const size = v === 'reflow-320' ? { width: 320, height: 256 } : { width: Math.round(this.viewport.width / 2), height: Math.round(this.viewport.height / 2) };
      await this.page.setViewportSize(size);
      await this.page.waitForTimeout(400);
      try {
        return { report: { viewport: size, ...(await this.lib<object>('overflow()')), clipped: await this.lib('clipped()') }, screenshot: await shot() };
      } finally {
        await this.page.setViewportSize(this.viewport);
      }
    }
    if (v === 'text-spacing') {
      const before = new Set((await this.lib<any[]>('clipped()')).map((c) => c.selector));
      await this.lib('textSpacing(true)');
      await this.page.waitForTimeout(200);
      try {
        const after = await this.lib<any[]>('clipped()');
        return { report: { newlyClipped: after.filter((c) => !before.has(c.selector)), alreadyClipped: before.size }, screenshot: await shot() };
      } finally {
        await this.lib('textSpacing(false)');
      }
    }
    if (v === 'no-css') {
      await this.lib('stripCss(true)');
      await this.page.waitForTimeout(200);
      try {
        const text = (await this.page.evaluate('document.body.innerText')) as string;
        return { report: { linearText: text.replace(/\n{3,}/g, '\n\n').slice(0, 6000) }, screenshot: await shot() };
      } finally {
        await this.lib('stripCss(false)');
      }
    }
    throw new Error(`Variante inconnue : ${v}`);
  }

  // ── Accès libre ────────────────────────────────────────────────────────

  /** Éléments correspondant à un sélecteur : code rendu, styles calculés, position, nœud d'accessibilité. */
  async query(selector: string, limit = 10): Promise<unknown> {
    await this.lib('unmarkAll()');
    const items = await this.lib<any[]>(`query(${JSON.stringify(selector)}, ${Number(limit) || 10})`);
    const ax = await this.axForMarked();
    await this.lib('unmarkAll()');
    return items.map(({ i, ...rest }) => ({ ...rest, ax: ax.get(i) ?? { ignored: true, absent: true } }));
  }

  /**
   * Exécute du JavaScript dans la page, comme dans la console du navigateur.
   * Le code est le corps d'une fonction asynchrone : `return` renvoie la valeur.
   */
  async evaluate(code: string): Promise<unknown> {
    const value = await this.page.evaluate(`(async () => { ${code}\n})()`);
    const json = JSON.stringify(value ?? null);
    return json.length > 30_000 ? { truncated: true, json: json.slice(0, 30_000) } : value;
  }

  /** Agit sur la page pour atteindre un état (menu ouvert, modale, erreur de formulaire…). */
  async act(a: { action: 'click' | 'hover' | 'focus' | 'fill' | 'press' | 'select' | 'check' | 'scroll'; selector?: string; value?: string }) {
    const loc = a.selector ? this.page.locator(a.selector).first() : undefined;
    const need = () => {
      if (!loc) throw new Error(`L'action ${a.action} demande un sélecteur`);
      return loc;
    };
    switch (a.action) {
      case 'click':
        await need().click({ timeout: 5_000 });
        break;
      case 'hover':
        await need().hover({ timeout: 5_000 });
        break;
      case 'focus':
        await need().focus({ timeout: 5_000 });
        break;
      case 'fill':
        await need().fill(a.value ?? '', { timeout: 5_000 });
        break;
      case 'select':
        await need().selectOption(a.value ?? '', { timeout: 5_000 });
        break;
      case 'check':
        await need().check({ timeout: 5_000 });
        break;
      case 'press':
        if (loc) await loc.press(a.value ?? 'Enter', { timeout: 5_000 });
        else await this.page.keyboard.press(a.value ?? 'Enter');
        break;
      case 'scroll':
        if (loc) await loc.scrollIntoViewIfNeeded({ timeout: 5_000 });
        else await this.page.evaluate(`scrollBy(0, ${Number(a.value) || 600})`);
        break;
    }
    await this.page.waitForTimeout(300);
    await this.settle();
    return { ...(await this.where()), focused: await this.lib('focused()') };
  }

  async screenshot(opts: { selector?: string; fullPage?: boolean } = {}): Promise<Uint8Array> {
    if (opts.selector) return new Uint8Array(await this.page.locator(opts.selector).first().screenshot({ type: 'png', timeout: 5_000 }));
    if (opts.fullPage) {
      const h = Math.min(8000, (await this.page.evaluate('document.documentElement.scrollHeight')) as number);
      return new Uint8Array(await this.page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: this.viewport.width, height: h } }));
    }
    return new Uint8Array(await this.page.screenshot({ type: 'png' }));
  }

  /** Capture pleine page à enregistrer dans l'audit (pour citer des zones en preuve). */
  async capture() {
    const height = Math.min(8000, Math.max(this.viewport.height, (await this.page.evaluate('document.documentElement.scrollHeight')) as number));
    const hiddenOverlays = ((await this.page.evaluate(HIDE_OVERLAYS).catch(() => [])) as string[]) ?? [];
    const png = new Uint8Array(await this.page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: this.viewport.width, height } }));
    await this.page.evaluate(RESTORE_OVERLAYS).catch(() => undefined);
    const where = await this.where();
    return { png, url: where.url, title: where.title, viewport: this.viewport, size: { width: this.viewport.width, height }, hiddenOverlays };
  }
}
