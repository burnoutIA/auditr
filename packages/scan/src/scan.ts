import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Box, Sobriety } from '@auditr/core';
import { NetworkLog, probeScroll, startCoverage, stopCoverage, type CoverageEntry } from './network.ts';
import { collectSobriety } from './sobriety.ts';
import { chromium, type Browser, type BrowserContext } from 'playwright';

const require = createRequire(import.meta.url);
const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
/** Masquage des bandeaux de consentement pendant une capture (voir overlays.js). */
export const OVERLAYS_SOURCE = readFileSync(new URL('./overlays.js', import.meta.url), 'utf8');
export const HIDE_OVERLAYS = `(() => { ${OVERLAYS_SOURCE}; return window.__auditrOverlays.hide(); })()`;
export const RESTORE_OVERLAYS = `(() => { if (window.__auditrOverlays) window.__auditrOverlays.restore(); })()`;
/** Messages d'axe en français (traduction fournie par axe-core) : les preuves et le rapport restent en français. */
/** Bibliothèque des instruments (inventaires, capteurs), injectée avant les scripts de la page. */
export const PAGE_LIB = readFileSync(new URL('./inspect/page-lib.js', import.meta.url), 'utf8');
const AXE_LOCALE_FR: unknown = JSON.parse(readFileSync(require.resolve('axe-core/locales/fr.json'), 'utf8'));
export const AXE_VERSION: string = require('axe-core/package.json').version;

/** Un nœud signalé par axe, situé sur la capture. */
export interface ScanNode {
  /** Sélecteur CSS (chaîne simple), ou chemin iframe/shadow joint par « >>> ». */
  selector: string;
  html: string;
  summary?: string;
  box?: Box;
}

export interface RuleOutcome {
  rule: string;
  impact?: string | null;
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  nodes: ScanNode[];
}

export interface PageScan {
  /** Éléments masqués pendant la capture (bandeau cookies), toujours audités par axe. */
  hiddenOverlays: string[];
  url: string;
  finalUrl: string;
  title: string;
  lang?: string;
  viewport: { width: number; height: number };
  /** Dimensions de la capture (page entière, tronquée à `maxHeight`). */
  size: { width: number; height: number };
  screenshot: Uint8Array;
  axe: {
    version: string;
    violations: RuleOutcome[];
    incomplete: RuleOutcome[];
    passes: string[];
    inapplicable: string[];
    /** L'analyse a dû ignorer les cadres (cadre d'une autre origine qui faisait échouer axe) : leur contenu n'est pas audité. */
    framesSkipped?: boolean;
  };
  metrics: Record<string, number>;
  /** Inventaire de sobriété, si demandé (`sobriety: true`). */
  sobriety?: Sobriety;
  takenAt: string;
}

export interface ScanOptions {
  viewport?: { width: number; height: number };
  /** Hauteur maximale de la capture, en pixels CSS. */
  maxHeight?: number;
  timeoutMs?: number;
  /** Tags axe exécutés. Par défaut : WCAG 2.x A et AA. */
  axeTags?: string[];
  /** Nombre maximal de nœuds conservés par règle. */
  maxNodes?: number;
  /**
   * Relève aussi l'inventaire de sobriété (RGESN) : réseau, cache, compression,
   * couverture du code, images, polices, capteurs, défilement. Ajoute quelques
   * secondes par page (la sonde de défilement).
   */
  sobriety?: boolean;
  /**
   * Archives HAR à rejouer, sans réseau : la page est celle de l'archive, à
   * l'identique d'un passage à l'autre. Une requête absente des archives échoue.
   */
  replay?: string[];
}

/**
 * Rejoue des archives HAR dans un contexte, hors ligne. Les routes ajoutées en
 * dernier passent en premier : chaque archive répond si elle a la requête,
 * sinon la main passe à la suivante, puis au refus final.
 */
export async function replayArchives(context: BrowserContext, hars: string[] = []): Promise<void> {
  if (!hars.length) return;
  await context.route('**/*', (route) => route.abort('internetdisconnected'));
  for (const har of hars) await context.routeFromHAR(har, { notFound: 'fallback' });
}

export const DEFAULT_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
export const AAA_TAGS = ['wcag2aaa', 'wcag21aaa', 'wcag22aaa'];

/** Refuse tout ce qui n'est pas une page web (file:, data:, chrome:…). */
export function assertWebUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`URL invalide : ${url}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Seules les URL http(s) sont scannées : ${url}`);
  return u;
}

/**
 * Ouvre un navigateur et scanne des pages une à une. Un seul navigateur pour
 * tout un audit ; un contexte neuf (sans cookies) par page.
 */
export class Scanner {
  private browser?: Browser;

  constructor(private readonly opts: ScanOptions = {}) {}

  async open(): Promise<this> {
    this.browser ??= await chromium.launch({ headless: true });
    return this;
  }

  async close(): Promise<void> {
    await this.browser?.close();
    this.browser = undefined;
  }

  async scan(url: string, override: ScanOptions = {}): Promise<PageScan> {
    const o = { ...this.opts, ...override };
    const viewport = o.viewport ?? { width: 1280, height: 800 };
    const maxHeight = o.maxHeight ?? 8000;
    const timeout = o.timeoutMs ?? 30_000;
    const maxNodes = o.maxNodes ?? 20;
    assertWebUrl(url);

    await this.open();
    // Service workers bloqués en relecture : leurs requêtes échapperaient aux archives.
    const context: BrowserContext = await this.browser!.newContext({ viewport, deviceScaleFactor: 1, locale: 'fr-FR', serviceWorkers: o.replay?.length ? 'block' : 'allow' });
    try {
      await replayArchives(context, o.replay);
      // tsx/esbuild (keepNames) insère `__name(...)` dans les fonctions passées
      // à page.evaluate ; on le neutralise côté navigateur.
      await context.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' });
      if (o.sobriety) await context.addInitScript({ content: PAGE_LIB });
      const page = await context.newPage();
      const log = new NetworkLog(page);
      await log.watchProtocols();
      if (o.sobriety) await startCoverage(page);

      const started = Date.now();
      const response = await page.goto(url, { waitUntil: 'load', timeout });
      const loadMs = Date.now() - started;
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
      // Couverture arrêtée avant axe : son script ne doit pas compter.
      const coverage: CoverageEntry[] = o.sobriety ? await stopCoverage(page) : [];

      await page.addScriptTag({ content: AXE_SOURCE });
      const raw = await page.evaluate(async ({ tags, locale }) => {
        const axe = (window as any).axe;
        axe.configure({ locale });
        const options = { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'] };
        // Un cadre d'une autre origine, où axe n'est pas chargé, peut faire échouer l'analyse
        // (« Respondable target must be a frame ») : on relance alors sans les cadres.
        let framesSkipped = false;
        let r: any;
        try {
          r = await axe.run(document, options);
        } catch {
          framesSkipped = true;
          r = await axe.run(document, { ...options, iframes: false });
        }
        const pick = (list: any[]) =>
          list.map((x) => ({
            rule: x.id,
            impact: x.impact,
            description: x.description,
            help: x.help,
            helpUrl: x.helpUrl,
            tags: x.tags,
            nodes: x.nodes.map((n: any) => ({
              target: n.target,
              html: n.html,
              summary: n.failureSummary,
            })),
          }));
        return {
          violations: pick(r.violations),
          incomplete: pick(r.incomplete),
          passes: r.passes.map((x: any) => x.id),
          inapplicable: r.inapplicable.map((x: any) => x.id),
          framesSkipped,
        };
      }, { tags: o.axeTags ?? DEFAULT_TAGS, locale: AXE_LOCALE_FR });

      // Positions des nœuds dans le repère de la page entière.
      const toNodes = async (list: any[]): Promise<RuleOutcome[]> => {
        const out: RuleOutcome[] = [];
        for (const r of list) {
          const nodes = r.nodes.slice(0, maxNodes);
          const simple = nodes.map((n: any) => (n.target.length === 1 && typeof n.target[0] === 'string' ? n.target[0] : null));
          const boxes: (Box | null)[] = await page.evaluate((sels) => {
            return sels.map((s: string | null) => {
              if (!s) return null;
              const el = document.querySelector(s);
              if (!el) return null;
              const b = el.getBoundingClientRect();
              if (!b.width && !b.height) return null;
              return { x: Math.round(b.left + scrollX), y: Math.round(b.top + scrollY), width: Math.round(b.width), height: Math.round(b.height) };
            });
          }, simple);
          out.push({
            ...r,
            nodes: nodes.map((n: any, i: number) => ({
              selector: n.target.flat().join(' >>> '),
              html: String(n.html).slice(0, 600),
              summary: n.summary ?? undefined,
              box: boxes[i] ?? undefined,
            })),
          });
        }
        return out;
      };
      const violations = await toNodes(raw.violations);
      const incomplete = await toNodes(raw.incomplete);

      const info = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        return {
          title: document.title,
          lang: document.documentElement.lang || undefined,
          height: Math.ceil(document.documentElement.scrollHeight),
          domNodes: document.getElementsByTagName('*').length,
          domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : undefined,
          images: document.images.length,
        };
      });

      const height = Math.min(Math.max(info.height, viewport.height), maxHeight);
      await page.evaluate(() => scrollTo(0, 0));
      // axe a déjà tourné avec le bandeau cookies : on ne le masque que pour l'image.
      const hiddenOverlays = ((await page.evaluate(HIDE_OVERLAYS).catch(() => [])) as string[]) ?? [];
      const screenshot = await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height } });
      await page.evaluate(RESTORE_OVERLAYS).catch(() => undefined);
      await log.flush();

      // Mesures du chargement de la page, avant tout défilement.
      const metrics: Record<string, number> = {
        status: response?.status() ?? 0,
        loadMs,
        domNodes: info.domNodes,
        images: info.images,
        pageHeight: info.height,
        ...log.metrics('load'),
      };
      if (info.domContentLoadedMs !== undefined) metrics.domContentLoadedMs = info.domContentLoadedMs;

      let sobriety: Sobriety | undefined;
      if (o.sobriety) {
        const scroll = await probeScroll(page, log);
        const after = log.metrics('scroll');
        metrics['scroll.requests'] = after.requests!;
        metrics['scroll.transferBytes'] = after.transferBytes!;
        const lib = <T,>(call: string) => page.evaluate(`(() => { if (!window.__auditr) { ${PAGE_LIB} } return window.__auditr.${call}; })()`) as Promise<T>;
        sobriety = await collectSobriety(page, log, coverage, scroll, lib);
      }

      return {
        hiddenOverlays,
        url,
        finalUrl: page.url(),
        title: info.title,
        lang: info.lang,
        viewport,
        size: { width: viewport.width, height },
        screenshot: new Uint8Array(screenshot),
        axe: { version: AXE_VERSION, violations, incomplete, passes: raw.passes, inapplicable: raw.inapplicable, ...(raw.framesSkipped ? { framesSkipped: true } : {}) },
        metrics,
        sobriety,
        takenAt: new Date().toISOString(),
      };
    } finally {
      await context.close();
    }
  }
}
