import { readFileSync } from 'node:fs';
import type { Box } from '@auditr/core';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import type { Sobriety } from '@auditr/core';
import { HIDE_OVERLAYS, RESTORE_OVERLAYS, assertWebUrl, replayArchives } from '../scan.ts';
import { NetworkLog, probeScroll, startCoverage, stopCoverage, summarizeNetwork, type NetworkSummary, type ResourceEntry } from '../network.ts';
import { collectSobriety } from '../sobriety.ts';
import type { PageNavigation } from './compare.ts';
import { listenerInventory, type ListenerInventory } from './listeners.ts';
import { VALIDATION_NOTE, VALIDATOR_NAME, validateHtml, type PageValidation } from './validate.ts';
import { analyseMediaBytes, parseJson3, playerAnalysis, type MediaAnalysis, type TrackInput } from './media.ts';
import { FormSandbox, type InterceptedRequest, type SandboxResponse } from './sandbox.ts';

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
  /** Champ de date ou d'heure : tabulations passées dans ses sous-champs (jour, mois, année…) avant d'en sortir. */
  subfieldPresses?: number;
  /** L'élément focalisé reste hors de la fenêtre (ou sans taille) : la prise de focus ne peut pas se voir. */
  offscreen?: boolean;
  /** Cadre d'une autre origine : tabulations passées dedans avant que le focus en sorte (100 sans sortie : piège). */
  framePresses?: number;
}

export type Variant = 'reflow-320' | 'zoom-200' | 'text-spacing' | 'no-css' | 'slow-device' | 'orientation';
export const VARIANTS: Variant[] = ['reflow-320', 'zoom-200', 'text-spacing', 'no-css', 'slow-device', 'orientation'];

export interface VariantOptions {
  /** slow-device : facteur de ralentissement du processeur (4 par défaut, comme un mobile d'entrée de gamme). */
  cpuRate?: number;
  /** slow-device : réseau 4G lent (150 ms, 1,6 Mbit/s) ou réseau inchangé. */
  network?: 'slow-4g' | 'none';
}

/** Réseau « 4G lente » des outils de développement de Chromium. */
const SLOW_4G = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

interface TextBlock {
  selector: string;
  text: string;
  box?: Box;
  live?: boolean;
}

/** Ce qui apparaît et disparaît entre deux relevés de textes (comparés par texte : un rendu change les sélecteurs). */
function textDiff(before: TextBlock[], after: TextBlock[], max = 30) {
  const count = (l: TextBlock[]) => l.reduce((m, b) => m.set(b.text, (m.get(b.text) ?? 0) + 1), new Map<string, number>());
  const pick = (l: TextBlock[], other: Map<string, number>) => {
    const seen = new Map<string, number>();
    return l
      .filter((b) => {
        const n = (seen.get(b.text) ?? 0) + 1;
        seen.set(b.text, n);
        return n > (other.get(b.text) ?? 0);
      })
      .slice(0, max);
  };
  return { appeared: pick(after, count(before)), disappeared: pick(before, count(after)).map(({ selector, text }) => ({ selector, text })) };
}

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
  /** Bac à sable des envois : actif dès l'ouverture (`sandbox`) ou au premier `submit`. */
  readonly sandbox: FormSandbox;
  /** WebSockets ouverts avant le bac à sable : leurs messages lui échappent. */
  private sockets = new Set<string>();

  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private cdp: CDPSession,
    readonly viewport: { width: number; height: number },
  ) {
    this.network = new NetworkLog(page);
    this.sandbox = new FormSandbox(context, page);
    page.on('websocket', (ws) => {
      if (this.sandbox.enabled) return;
      this.sockets.add(ws.url());
      ws.on('close', () => this.sockets.delete(ws.url()));
    });
  }

  /**
   * `sandbox` : bac à sable actif dès l'ouverture, service workers bloqués
   * (leurs requêtes échapperaient à l'interception). À choisir pour tester
   * un formulaire. `replay` : archives HAR rejouées sans réseau (page figée).
   */
  static async open(url: string, opts: { viewport?: { width: number; height: number }; timeoutMs?: number; browser?: Browser; sandbox?: boolean; replay?: string[] } = {}): Promise<PageSession> {
    assertWebUrl(url);
    const viewport = opts.viewport ?? { width: 1280, height: 800 };
    const b = opts.browser ?? (await browser());
    const context = await b.newContext({ viewport, deviceScaleFactor: 1, locale: 'fr-FR', serviceWorkers: opts.sandbox || opts.replay?.length ? 'block' : 'allow' });
    await replayArchives(context, opts.replay);
    await context.addInitScript({ content: NAME_SHIM });
    await context.addInitScript({ content: PAGE_LIB });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const s = new PageSession(context, page, cdp, viewport);
    if (opts.sandbox) await s.sandbox.enable();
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
      // Retour au premier élément après en être parti : la boucle est faite (une répétition sur place n'en est pas une).
      if (steps.length > 1 && steps[0].selector === f.selector && steps[steps.length - 1].selector !== f.selector) {
        ended = 'cycle';
        break;
      }
      if (steps.length && steps[steps.length - 1].selector === f.selector) {
        // Dans un cadre d'une autre origine, la page ne voit que l'iframe : on continue jusqu'à ce que le focus en sorte.
        const last = steps[steps.length - 1];
        if (f.tag === 'iframe') {
          last.framePresses = (last.framePresses ?? 0) + 1;
          if (last.framePresses < 100) {
            n--;
            continue;
          }
          ended = 'trap';
          break;
        }
        // Champs de date et d'heure : Tab parcourt leurs sous-champs (jour, mois, année) sur le même élément.
        if (f.tag === 'input' && /^(date|time|datetime-local|month|week)$/.test(f.type ?? '')) {
          last.subfieldPresses = (last.subfieldPresses ?? 0) + 1;
          if (last.subfieldPresses < 8) {
            n--;
            continue;
          }
          ended = 'trap';
          break;
        }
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
      // Hors de la fenêtre même après le défilement du navigateur (menu hors champ, x négatif) ou sans taille : rien ne se voit.
      const offscreen = !v || v.width <= 0 || v.height <= 0 || !f.inViewport;
      if (offscreen) focusVisible = false;
      const step: KeyStep = {
        n: steps.length + 1,
        selector: f.selector,
        tag: f.tag,
        name: f.name,
        role: f.role,
        tabindex: f.tabindex,
        box: f.box,
        focusVisible,
        ...(offscreen ? { offscreen: true } : {}),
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
   * - `no-css` : feuilles de style désactivées (RGAA 10.2, 10.3) ; relève aussi, styles actifs,
   *   l'ordre visuel inversé, le texte généré par le CSS et les images de fond sans texte ;
   * - `slow-device` : rechargement avec processeur ralenti et réseau lent,
   *   comparé à un rechargement normal (RGESN 2.2 : appareils anciens) ;
   * - `orientation` : mobile en portrait puis en paysage (RGAA 13.9, WCAG 1.3.4).
   * La page est remise dans son état d'origine ensuite (rechargée pour `slow-device`).
   */
  async variant(v: Variant, opts: VariantOptions = {}): Promise<{ report: unknown; screenshots: Uint8Array[] }> {
    const shot = async () => new Uint8Array(await this.page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: this.page.viewportSize()!.width, height: Math.min(6000, await this.page.evaluate('document.documentElement.scrollHeight') as number) } }));
    if (v === 'reflow-320' || v === 'zoom-200') {
      const size = v === 'reflow-320' ? { width: 320, height: 256 } : { width: Math.round(this.viewport.width / 2), height: Math.round(this.viewport.height / 2) };
      await this.page.setViewportSize(size);
      await this.page.waitForTimeout(400);
      try {
        return { report: { viewport: size, ...(await this.lib<object>('overflow()')), clipped: await this.lib('clipped()') }, screenshots: [await shot()] };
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
        return { report: { newlyClipped: after.filter((c) => !before.has(c.selector)), alreadyClipped: before.size }, screenshots: [await shot()] };
      } finally {
        await this.lib('textSpacing(false)');
      }
    }
    if (v === 'no-css') {
      // Relevé styles actifs : ce que le CSS déplace ou ajoute, et qui change ou disparaît sans lui.
      const cssDependence = await this.lib<object>('cssDependence()');
      await this.lib('stripCss(true)');
      await this.page.waitForTimeout(200);
      try {
        const text = (await this.page.evaluate('document.body.innerText')) as string;
        return { report: { cssDependence, linearText: text.replace(/\n{3,}/g, '\n\n').slice(0, 6000) }, screenshots: [await shot()] };
      } finally {
        await this.lib('stripCss(false)');
      }
    }
    if (v === 'slow-device') return this.slowDevice(opts);
    if (v === 'orientation') return this.orientation();
    throw new Error(`Variante inconnue : ${v}`);
  }

  /** Recharge la page dans les conditions données et relève les temps du chargement. */
  private async loadUnder(cpuRate: number, slowNetwork: boolean, peekAtMs?: number) {
    await this.cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    await this.cdp.send('Network.enable');
    // Chargement à froid (première visite) : sans cela, le cache sert presque tout et masque le réseau lent.
    await this.cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    if (slowNetwork) await this.cdp.send('Network.emulateNetworkConditions', SLOW_4G);
    try {
      const t0 = Date.now();
      const loaded = this.page.reload({ waitUntil: 'load', timeout: 120_000 });
      let peek: Uint8Array | undefined;
      if (peekAtMs) {
        await this.page.waitForTimeout(peekAtMs);
        peek = new Uint8Array(await this.page.screenshot({ type: 'png', timeout: 30_000 }).catch(() => Buffer.alloc(0)));
      }
      await loaded;
      const wallLoadMs = Date.now() - t0;
      await this.page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      // Laisse aux tâches longues de fin de chargement le temps d'être notées.
      await this.page.waitForTimeout(1_000);
      return { perf: { ...(await this.lib<Record<string, unknown>>('perf()')), wallLoadMs }, peek };
    } finally {
      await this.cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await this.cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
      if (slowNetwork) await this.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
  }

  private async slowDevice(opts: VariantOptions) {
    const cpuRate = Math.min(20, Math.max(1, opts.cpuRate ?? 4));
    const slowNetwork = (opts.network ?? 'slow-4g') === 'slow-4g';
    const slow = await this.loadUnder(cpuRate, slowNetwork, 3_000);
    // Le rechargement normal en dernier : la page reste dans son état habituel.
    const normal = await this.loadUnder(1, false);
    await this.settle();
    const ratio = (k: string) => {
      const a = Number((slow.perf as any)[k]);
      const b = Number((normal.perf as any)[k]);
      return a && b ? Math.round((a / b) * 10) / 10 : undefined;
    };
    return {
      report: {
        conditions: { cpuRate, network: slowNetwork ? 'slow-4g (150 ms, 1,6 Mbit/s)' : 'inchangé' },
        slow: slow.perf,
        normal: normal.perf,
        slowdown: { fcp: ratio('fcpMs'), lcp: ratio('lcpMs'), load: ratio('loadMs') },
        screenshots: ['appareil lent, 3 s après le début du chargement', 'chargement normal terminé'],
        note: "Deux chargements à froid (cache désactivé, comme une première visite). Ralentissement simulé par Chromium : il approche un appareil ancien sans le remplacer (navigateur et système récents). Temps en ms depuis le début de la navigation ; blockingMs est le temps de blocage total (TBT).",
      },
      screenshots: [slow.peek ?? new Uint8Array(), await this.screenshot()],
    };
  }

  private async orientation() {
    const sides = [
      { name: 'portrait', width: 390, height: 844, type: 'portraitPrimary', angle: 0 },
      { name: 'paysage', width: 844, height: 390, type: 'landscapePrimary', angle: 90 },
    ] as const;
    const out: Record<string, unknown> = {};
    const texts: TextBlock[][] = [];
    const screenshots: Uint8Array[] = [];
    try {
      await this.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      for (const o of sides) {
        await this.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: o.width,
          height: o.height,
          deviceScaleFactor: 1,
          mobile: true,
          screenWidth: o.width,
          screenHeight: o.height,
          screenOrientation: { type: o.type, angle: o.angle },
        });
        await this.page.waitForTimeout(600);
        const t = await this.lib<TextBlock[]>('textSnapshot()');
        texts.push(t);
        out[o.name] = {
          viewport: [o.width, o.height],
          matchesPortrait: await this.page.evaluate('matchMedia("(orientation: portrait)").matches'),
          ...(await this.lib<object>('overflow()')),
          visibleTextBlocks: t.length,
        };
        // Capture par CDP : page.screenshot réappliquerait la fenêtre de Playwright (rendu bureau).
        const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png' });
        screenshots.push(new Uint8Array(Buffer.from(data, 'base64')));
      }
    } finally {
      await this.cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
      await this.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => undefined);
      await this.page.setViewportSize(this.viewport);
    }
    const d = textDiff(texts[0], texts[1]);
    return {
      report: {
        ...out,
        onlyInPortrait: d.disappeared,
        onlyInLandscape: d.appeared.map(({ selector, text }) => ({ selector, text })),
        orientationRules: await this.lib('orientationRules()'),
        lockCalls: (await this.lib<{ api: string; detail?: string }[]>('sensorCalls()')).filter((c) => c.api === 'screen.orientation.lock'),
        screenshots: ['portrait (390 × 844)', 'paysage (844 × 390)'],
        note: "Fenêtre mobile émulée (tactile, viewport mobile) sans changer le user agent : un site qui choisit sa version mobile d'après le user agent n'est pas couvert. Les textes propres à une orientation incluent ceux d'un menu replié ou déplié selon la largeur.",
      },
      screenshots,
    };
  }

  // ── Bac à sable des formulaires ────────────────────────────────────────

  /**
   * Soumet un formulaire sans que rien ne parte : le bac à sable intercepte
   * l'envoi et répond à la place du serveur (`respond`). Relève l'état avant,
   * pendant (requête retenue `holdMs`, pour voir l'indicateur d'attente) et
   * après : champs invalides et leurs messages, textes apparus, zones
   * annoncées aux technologies d'assistance, focus, requêtes interceptées.
   *
   * `selector` : le bouton d'envoi (cliqué) ou le formulaire (`requestSubmit`).
   */
  async submit(opts: { selector: string; respond?: SandboxResponse; holdMs?: number; allowGet?: boolean; responseBody?: string }) {
    const respond = opts.respond ?? 'success';
    const holdMs = Math.min(15_000, Math.max(0, opts.holdMs ?? 2_000));
    const before = await this.lib<any>(`formState(${JSON.stringify(opts.selector)})`);
    if (!this.sandbox.enabled) {
      if (before.serviceWorker) {
        throw new Error("Un service worker contrôle la page : ses requêtes échapperaient au bac à sable. Rouvre la page avec inspect_open sandbox: true (service workers bloqués), puis remplis à nouveau le formulaire.");
      }
      await this.sandbox.enable();
    }
    const warnings: string[] = [];
    if (this.sockets.size) warnings.push(`WebSocket ouvert avant le bac à sable (${[...this.sockets].join(', ')}) : ses messages ne sont pas retenus. Rouvre la page avec sandbox: true si le formulaire peut passer par là.`);

    const textsBefore = await this.lib<TextBlock[]>('textSnapshot()');
    const urlBefore = this.page.url();
    const from = this.sandbox.intercepted.length;
    this.sandbox.open({ hold: holdMs > 0, allowGet: !!opts.allowGet, respond, body: opts.responseBody });
    const screenshots: Uint8Array[] = [];
    const shotLabels: string[] = [];
    let pending: unknown;
    try {
      const loc = this.page.locator(opts.selector).first();
      const isForm = await loc.evaluate((el) => el.localName === 'form', undefined, { timeout: 5_000 });
      if (isForm) await loc.evaluate((f: any) => f.requestSubmit(), undefined, { timeout: 5_000 });
      else await loc.click({ timeout: 5_000 });
      // Attend la première requête interceptée (au plus 2 s : sinon, l'envoi a été arrêté dans la page).
      const t0 = Date.now();
      while (this.sandbox.intercepted.length === from && Date.now() - t0 < 2_000) await this.page.waitForTimeout(50);
      if (this.sandbox.holding) {
        await this.page.waitForTimeout(Math.min(400, holdMs));
        const during = await this.lib<TextBlock[]>('textSnapshot()').catch(() => textsBefore);
        const state = await this.lib<any>(`formState(${JSON.stringify(opts.selector)})`).catch(() => undefined);
        pending = { afterMs: Date.now() - t0, busy: state?.busy ?? [], ...textDiff(textsBefore, during, 20), cursor: await this.page.evaluate('getComputedStyle(document.body).cursor').catch(() => undefined) };
        screenshots.push(new Uint8Array(await this.page.screenshot({ type: 'png' })));
        shotLabels.push('pendant l’envoi (requête retenue)');
        await this.page.waitForTimeout(Math.max(0, holdMs - (Date.now() - t0)));
      }
    } finally {
      await this.sandbox.release();
    }
    await this.page.waitForTimeout(500);
    await this.settle();

    const navigated = this.page.url() !== urlBefore;
    const after = await this.lib<any>(`formState(${JSON.stringify(opts.selector)})`).catch(() => undefined);
    const textsAfter = await this.lib<TextBlock[]>('textSnapshot()').catch(() => [] as TextBlock[]);
    const requests: InterceptedRequest[] = this.sandbox.intercepted.slice(from);
    screenshots.push(await this.screenshot({ fullPage: true }));
    shotLabels.push('après la réponse simulée');
    const invalid = (after?.fields ?? []).filter((f: any) => f.valid === false || f.ariaInvalid === 'true');
    return {
      report: {
        sent: requests.length > 0,
        stoppedInPage: requests.length === 0 && !navigated,
        respond,
        requests,
        before: { form: before.form, invalidFields: before.fields.filter((f: any) => f.valid === false).length },
        pending,
        after: {
          url: this.page.url(),
          navigated,
          invalidFields: invalid,
          ...textDiff(textsBefore, textsAfter),
          liveRegions: after?.liveRegions ?? [],
          busy: after?.busy ?? [],
          focused: await this.lib('focused()').catch(() => null),
        },
        warnings,
        screenshots: shotLabels,
        note: "Rien n'a quitté le navigateur : la réponse est simulée. Les contrôles faits par le serveur (adresse déjà utilisée, code erroné) ne sont pas testés ainsi. validationMessage est le texte de la bulle native du navigateur, absente du DOM et des captures. Le bac à sable reste actif jusqu'à la fermeture de la session.",
      },
      screenshots,
    };
  }

  /**
   * Validité du code (RGAA 8.2) : le code source envoyé par le serveur et le
   * code généré après exécution des scripts, validés hors ligne (validate.ts).
   */
  async validate(limit?: number): Promise<PageValidation> {
    await this.lib('unmarkAll()');
    const source = (await this.page.evaluate('fetch(location.href, { credentials: "include" }).then((r) => r.text())')) as string;
    const generated = (await this.page.evaluate(
      '(document.doctype ? "<!DOCTYPE " + document.doctype.name + ">\\n" : "") + document.documentElement.outerHTML',
    )) as string;
    return { validator: VALIDATOR_NAME, source: await validateHtml(source, limit), generated: await validateHtml(generated, limit), note: VALIDATION_NOTE };
  }

  /** Écouteurs d'événements de la page et des délégations jQuery (voir listeners.ts). */
  async listeners(opts: { limit?: number; selector?: string } = {}): Promise<ListenerInventory> {
    await this.lib('unmarkAll()');
    const detailsFor = opts.selector ? [...(opts.selector === 'window' || opts.selector === 'document' ? [opts.selector] : await this.lib<string[]>(`selectorsOf(${JSON.stringify(opts.selector)})`))] : [];
    return listenerInventory(this.cdp, { limit: opts.limit, detailsFor }, () => this.lib('jqueryDelegates()'));
  }

  /** Régions de navigation, liens et moyens d'aide, pour comparer les pages entre elles (voir compare.ts). */
  async navigation(): Promise<PageNavigation> {
    return this.lib<PageNavigation>('navigation()');
  }

  /**
   * Lit un média de la page (voir media.ts) : bande son transcrite, images clés,
   * pistes `<track>` comparées à ce qui est dit, et part de ce qui est dit
   * qu'on retrouve dans le texte de la page. `index` : rang dans l'inventaire
   * des médias (inspect_collect media), ou `selector`.
   * Un lecteur tiers (YouTube, Vimeo…) n'est pas téléchargé : ses conditions
   * d'utilisation l'interdisent ; l'instrument le dit et s'arrête là.
   */
  async media(opts: { index?: number; selector?: string; maxSeconds?: number; frames?: number } = {}): Promise<MediaAnalysis | { thirdParty: { provider: string; src: string; id?: string }; limits: string[] }> {
    const inventory = (await this.lib<{ media: any[] }>('media()')).media;
    await this.lib('unmarkAll()');
    const item = opts.selector ? inventory.find((m) => m.selector === opts.selector) ?? (await this.lib<any[]>(`query(${JSON.stringify(opts.selector)}, 1)`))[0] : inventory[opts.index ?? 0];
    await this.lib('unmarkAll()');
    if (!item) throw new Error(inventory.length ? `Média introuvable : ${opts.selector ?? `n° ${opts.index}`} (${inventory.length} médias dans la page)` : 'Aucun média dans la page');
    const src: string | undefined = item.src;
    const provider = src && /youtu\.?be|vimeo|dailymotion|soundcloud|spotify/i.exec(src)?.[0];
    if (provider) {
      const id = /(?:embed\/|v=|youtu\.be\/|video\/)([\w-]{6,})/.exec(src!)?.[1];
      if (/youtu/i.test(provider)) return this.youtube(item.selector, src!, id, opts.frames ?? 6);
      return { thirdParty: { provider: provider.toLowerCase(), src: src!, id }, limits: [`Lecteur tiers (${provider}) : l'outil ne sait lire que les lecteurs YouTube et les fichiers <video> / <audio>. Regarde ce que la page offre autour (transcription, lien vers une version accessible) et ce que le lecteur expose (bouton de sous-titres).`] };
    }
    if (!src || src.startsWith('blob:') || src.startsWith('mediasource:')) throw new Error(`Ce média n'a pas d'adresse de fichier (${src ?? 'aucune'}) : flux assemblé par script (MSE), que l'instrument ne sait pas encore lire.`);
    const sel = item.selector as string;
    const trackList = (await this.page.evaluate(
      `[...(document.querySelector(${JSON.stringify(sel)})?.querySelectorAll('track') ?? [])].map((t) => ({ kind: t.kind, srclang: t.srclang || undefined, label: t.label || undefined, src: t.src }))`,
    )) as { kind: string; srclang?: string; label?: string; src: string }[];
    const request = this.page.context().request;
    const get = async (url: string, max: number) => {
      const r = await request.get(url, { timeout: 180_000 });
      if (!r.ok()) throw new Error(`HTTP ${r.status()}`);
      const len = Number(r.headers()['content-length'] ?? 0);
      if (len > max) throw new Error(`fichier trop lourd (${Math.round(len / 1e6)} Mo)`);
      const b = await r.body();
      if (b.length > max) throw new Error(`fichier trop lourd (${Math.round(b.length / 1e6)} Mo)`);
      return new Uint8Array(b);
    };
    const bytes = await get(src, 800e6).catch((e: Error) => {
      throw new Error(`Impossible de récupérer ${src} : ${e.message}`);
    });
    const tracks: TrackInput[] = [];
    for (const t of trackList) {
      try {
        tracks.push({ ...t, text: new TextDecoder().decode(await get(t.src, 5e6)) });
      } catch (e) {
        tracks.push({ ...t, error: (e as Error).message });
      }
    }
    const pageText = (await this.page.evaluate('document.body.innerText')) as string;
    const analysis = await analyseMediaBytes(bytes, { maxSeconds: opts.maxSeconds, frames: opts.frames, tracks, pageText, src, kind: item.tag === 'audio' ? 'audio' : 'video' });
    if (!trackList.length && item.tag === 'video') analysis.limits.push("Aucune piste <track> : des sous-titres incrustés dans l'image se voient sur les images clés ; un lecteur personnalisé peut aussi charger ses sous-titres par script.");
    return analysis;
  }

  /**
   * Lecteur YouTube intégré : sans télécharger la vidéo, lit ce que le lecteur
   * offre à tout visiteur. Liste des pistes (auteur ou automatiques), texte de
   * chacune tel que le lecteur le charge en les activant, et captures du
   * lecteur à plusieurs instants (sous-titres masqués) pour l'image.
   */
  private async youtube(selector: string, src: string, id: string | undefined, frames: number): Promise<MediaAnalysis> {
    const handle = await this.page.$(selector);
    const frame = await handle?.contentFrame();
    if (!handle || !frame) throw new Error(`Lecteur YouTube introuvable dans la page (${selector})`);
    await handle.scrollIntoViewIfNeeded().catch(() => undefined);
    const ready = await frame.waitForFunction(`!!document.querySelector('#movie_player')?.getOption`, undefined, { timeout: 20_000 }).then(() => true, () => false);
    if (!ready) throw new Error("Le lecteur YouTube ne s'est pas chargé (vidéo retirée, archive sans lecteur, ou réseau bloqué)");
    const P = `document.querySelector('#movie_player')`;
    const loaded = new Map<string, unknown>();
    const onResponse = async (res: import('playwright').Response) => {
      if (!res.url().includes('/api/timedtext')) return;
      const u = new URL(res.url());
      if (u.searchParams.get('tlang')) return;
      const json = await res.json().catch(() => null);
      if (json) loaded.set(`${u.searchParams.get('lang')}|${u.searchParams.get('kind') ?? ''}`, json);
    };
    this.page.on('response', onResponse);
    try {
      const info = (await frame.evaluate(`(() => { const pl = ${P}; pl.mute(); pl.playVideo(); pl.loadModule && pl.loadModule('captions'); const d = pl.getVideoData ? pl.getVideoData() : {}; return { title: d.title, duration: pl.getDuration ? pl.getDuration() : undefined }; })()`)) as { title?: string; duration?: number };
      await this.page.waitForTimeout(2_500);
      const list = ((await frame.evaluate(`${P}.getOption('captions', 'tracklist', { includeAsr: true }) || []`)) as any[]).slice(0, 6);
      for (const t of list) {
        const key = `${t.languageCode}|${t.kind ?? ''}`;
        if (loaded.has(key)) continue;
        await frame.evaluate(`(() => { const pl = ${P}; const t = (pl.getOption('captions', 'tracklist', { includeAsr: true }) || []).find((x) => x.vss_id === ${JSON.stringify(t.vss_id)}); if (t) pl.setOption('captions', 'track', t); })()`);
        for (let i = 0; i < 20 && !loaded.has(key); i++) await this.page.waitForTimeout(250);
      }
      const duration = Number((await frame.evaluate(`${P}.getDuration()`)) as number) || info.duration || undefined;
      // Captures du lecteur, sous-titres masqués, à intervalles réguliers.
      await frame.evaluate(`(() => { const pl = ${P}; pl.unloadModule && pl.unloadModule('captions'); pl.pauseVideo(); })()`);
      const keyframes: MediaAnalysis['keyframes'] = [];
      if (duration) {
        for (let i = 0; i < frames; i++) {
          const t = Math.round(((i + 0.5) * duration) / frames);
          await frame.evaluate(`${P}.seekTo(${t}, true)`);
          await this.page.waitForTimeout(1_200);
          await frame.evaluate(`${P}.pauseVideo()`);
          keyframes.push({ t, png: new Uint8Array(await handle.screenshot({ type: 'png', timeout: 10_000 }).catch(() => Buffer.alloc(0))) });
        }
      }
      const tracks = list.map((t) => {
        const json = loaded.get(`${t.languageCode}|${t.kind ?? ''}`) as Parameters<typeof parseJson3>[0] | undefined;
        return { kind: 'captions', srclang: t.languageCode as string, label: (t.displayName || t.languageName) as string, src: `youtube:${id ?? ''}:${t.vss_id}`, automatic: t.kind === 'asr', cues: json ? parseJson3(json) : [], error: json ? undefined : 'Piste non chargée par le lecteur' };
      });
      const limits = ["Lecteur YouTube : la vidéo n'est pas téléchargée. Les images clés sont des captures du lecteur, qui peut y afficher titre ou commandes."];
      if (!list.length) limits.push("Le lecteur n'annonce aucune piste de sous-titres, ni de l'auteur ni automatique.");
      const pageText = (await this.page.evaluate('document.body.innerText')) as string;
      return playerAnalysis({ src, player: { provider: 'youtube', id, title: info.title }, duration: duration && Math.round(duration), tracks, pageText, keyframes: keyframes.filter((k) => k.png.length), limits });
    } finally {
      this.page.off('response', onResponse);
      await frame.evaluate(`${P}.pauseVideo()`).catch(() => undefined);
    }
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
    const interceptedBefore = this.sandbox.intercepted.length;
    // Un clic sur un bouton d'envoi, ou Entrée dans un champ, soumet le formulaire : bac à sable d'office.
    if (!this.sandbox.enabled && (a.action === 'click' || (a.action === 'press' && (a.value ?? 'Enter') === 'Enter'))) {
      const target = loc ?? this.page.locator(':focus').first();
      const submits = await target
        .evaluate((el: any) => {
          const form = el.form || el.closest('form');
          if (!form) return false;
          if (el.localName === 'button') return (el.getAttribute('type') || 'submit') === 'submit';
          if (el.localName === 'input') return true;
          return false;
        }, undefined, { timeout: 2_000 })
        .catch(() => false);
      if (submits) {
        if (await this.page.evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)')) {
          throw new Error("Cette action soumettrait le formulaire, et un service worker contrôle la page : ses requêtes échapperaient au bac à sable. Rouvre la page avec inspect_open sandbox: true, puis utilise inspect_submit.");
        }
        await this.sandbox.enable();
      }
    }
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
    // Seules les requêtes interceptées pendant cette action, sans leur corps : le détail est dans inspect_submit.
    const blocked = this.sandbox.intercepted.slice(interceptedBefore).map(({ n, method, url, navigation, fields }) => ({ n, method, url, navigation, fields: fields?.slice(0, 8) }));
    return { ...(await this.where()), focused: await this.lib('focused()'), ...(this.sandbox.enabled ? { sandbox: { active: true, intercepted: this.sandbox.intercepted.length, duringThisAction: blocked } } : {}) };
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
