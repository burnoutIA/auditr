import type { Sobriety } from '@auditr/core';
import type { Page } from 'playwright';
import { summarizeNetwork, type CoverageEntry, type NetworkLog, type ScrollProbe } from './network.ts';

/** Seuil au-delà duquel une image est « nettement » plus définie que son affichage. */
const OVERSIZE = 1.5;
/** Images trop petites pour peser (pictos, pixels de suivi). */
const TINY = 24;

interface PageFacts {
  dpr: number;
  images: {
    selector: string;
    box?: Sobriety['images']['oversized'][number]['box'];
    src?: string;
    natural: [number, number];
    rendered: [number, number];
    responsive: boolean;
    visible: boolean;
  }[];
  inlineSvg: number;
  fonts: { family: string; weight: string; style: string }[];
  iframes: { src?: string; loading?: string }[];
  sensors: Sobriety['sensors'];
  serviceWorker: boolean;
}

interface MediaFacts {
  media: { selector: string; tag: string; src?: string; autoplay?: boolean; muted?: boolean; loop?: boolean; paused?: boolean; box?: Sobriety['media'][number]['box'] }[];
  motion: { runningAnimations?: number };
}

/**
 * Relève l'inventaire de sobriété d'une page chargée. `lib` évalue une
 * fonction de page-lib.js dans la page (`sobriety()`, `media()`).
 */
export async function collectSobriety(
  page: Page,
  log: NetworkLog,
  coverage: CoverageEntry[],
  scroll: ScrollProbe,
  lib: <T>(call: string) => Promise<T>,
): Promise<Sobriety> {
  await log.flush();
  const facts = await lib<PageFacts>('sobriety()');
  const media = await lib<MediaFacts>('media()');
  const net = summarizeNetwork(log.entries, page.url());
  const bytesOf = new Map(log.entries.map((e) => [e.url, e.bytes]));
  const mimeOf = new Map(log.entries.map((e) => [e.url, e.mime]));

  const imgs = facts.images.filter((i) => i.natural[0] > 0);
  const oversized = imgs
    .filter((i) => {
      if (!i.visible || i.rendered[0] < TINY || i.rendered[1] < TINY) return false;
      if (/\.svg(\?|#|$)/i.test(i.src ?? '') || mimeOf.get(i.src ?? '') === 'image/svg+xml') return false;
      return i.natural[0] > i.rendered[0] * facts.dpr * OVERSIZE || i.natural[1] > i.rendered[1] * facts.dpr * OVERSIZE;
    })
    .map((i) => ({ src: i.src ?? '', selector: i.selector, box: i.box, natural: i.natural, rendered: i.rendered, bytes: bytesOf.get(i.src ?? '') }))
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    .slice(0, 30);

  const formats: Record<string, number> = {};
  for (const e of log.entries) {
    if (e.type !== 'image') continue;
    const f = (e.mime ?? 'inconnu').replace(/^image\//, '');
    formats[f] = (formats[f] ?? 0) + 1;
  }

  const fontEntries = log.entries.filter((e) => e.type === 'font');
  const variants = new Set(facts.fonts.map((f) => `${f.family}|${f.weight}|${f.style}`));

  const total = (kind: 'js' | 'css') =>
    coverage.filter((c) => c.kind === kind).reduce((acc, c) => ({ total: acc.total + c.total, unused: acc.unused + c.unused }), { total: 0, unused: 0 });

  return {
    ...net,
    coverage: { js: total('js'), css: total('css'), files: coverage.slice(0, 20) },
    images: {
      total: imgs.length + facts.inlineSvg,
      vector: facts.inlineSvg + imgs.filter((i) => /\.svg(\?|#|$)/i.test(i.src ?? '')).length,
      responsive: imgs.filter((i) => i.responsive).length,
      oversized,
      formats,
    },
    fonts: {
      families: [...new Set(facts.fonts.map((f) => f.family))],
      variants: variants.size,
      files: fontEntries.length,
      bytes: fontEntries.reduce((n, e) => n + e.bytes, 0),
    },
    media: media.media.slice(0, 30).map(({ selector, tag, src, autoplay, muted, loop, paused, box }) => ({ selector, tag, src, autoplay, muted, loop, paused, box })),
    runningAnimations: media.motion.runningAnimations,
    iframes: facts.iframes.map((f) => ({ ...f, host: f.src && /^https?:/.test(f.src) ? new URL(f.src).hostname : undefined })),
    scroll,
    sensors: facts.sensors,
    serviceWorker: facts.serviceWorker,
  };
}
