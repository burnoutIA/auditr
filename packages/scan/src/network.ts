import type { Page, Request } from 'playwright';

/**
 * Instruments de sobriété côté navigateur : ce que la page charge, d'où, avec
 * quels en-têtes de cache et de compression, et quelle part du code sert.
 *
 * Comme les autres instruments, ils relèvent des FAITS. Juger si un critère
 * RGESN est respecté revient à l'agent, puis à l'humain.
 */

/** Moment du chargement : à l'ouverture de la page, ou en la faisant défiler. */
export type Phase = 'load' | 'scroll';

export interface ResourceEntry {
  url: string;
  host: string;
  /** Même site que la page (domaine enregistrable estimé), ou tiers. */
  party: 'first' | 'third';
  /** Type de ressource du navigateur : document, script, stylesheet, image, font, media, fetch, xhr… */
  type: string;
  status: number;
  mime?: string;
  /** Octets transférés (en-têtes + corps, tel que reçu, donc compressé le cas échéant). */
  bytes: number;
  /** `content-encoding` : gzip, br, zstd… */
  encoding?: string;
  cacheControl?: string;
  expires?: string;
  etag?: boolean;
  lastModified?: boolean;
  /** Lecture des en-têtes de cache. Voir `cachePolicy`. */
  cache: CachePolicy;
  /** Protocole de la réponse (h2, h3, http/1.1), relevé par CDP : la page ne le voit pas pour les autres origines. */
  protocol?: string;
  phase: Phase;
}

/**
 * - `long` : réutilisable sans requête au moins un jour (max-age, expires, immutable) ;
 * - `short` : réutilisable moins d'un jour ;
 * - `revalidate` : seulement un validateur (ETag, Last-Modified), ou no-cache : une requête à chaque fois ;
 * - `none` : no-store, ou aucun en-tête de cache.
 */
export type CachePolicy = 'long' | 'short' | 'revalidate' | 'none';

const DAY = 86_400;

export function cachePolicy(h: { cacheControl?: string; expires?: string; etag?: boolean; lastModified?: boolean; date?: string }): CachePolicy {
  const cc = (h.cacheControl ?? '').toLowerCase();
  if (/\bno-store\b/.test(cc)) return 'none';
  const validator = h.etag || h.lastModified;
  if (/\bno-cache\b/.test(cc)) return validator ? 'revalidate' : 'none';
  if (/\bimmutable\b/.test(cc)) return 'long';
  const m = cc.match(/\b(?:s-)?max-age=(\d+)/);
  let ttl: number | undefined = m ? Number(m[1]) : undefined;
  if (ttl === undefined && h.expires) {
    const exp = Date.parse(h.expires);
    const now = h.date ? Date.parse(h.date) : Date.now();
    if (!Number.isNaN(exp)) ttl = Math.round((exp - (Number.isNaN(now) ? Date.now() : now)) / 1000);
  }
  if (ttl !== undefined && ttl > 0) return ttl >= DAY ? 'long' : 'short';
  return validator ? 'revalidate' : 'none';
}

/** Suffixes à deux niveaux courants (gouv.fr, co.uk…) : le domaine enregistrable a alors trois étiquettes. */
const SECOND_LEVEL = new Set(['gouv', 'co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'asso', 'nom', 'ne', 'or']);

/** Domaine enregistrable, estimé sans la liste publique des suffixes (approximation signalée). */
export function siteOf(host: string): string {
  if (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) return host;
  const labels = host.split('.');
  const n = labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-n).join('.');
}

/** Types dont le contenu est du texte : la compression HTTP les réduit fortement. */
const TEXT_MIME = /^(text\/|application\/(javascript|x-javascript|ecmascript|json|ld\+json|manifest\+json|xml|xhtml\+xml|rss\+xml|atom\+xml|wasm)|image\/svg\+xml)/i;
/** En dessous, l'absence de compression ne change presque rien. */
const COMPRESS_MIN = 1024;
const STATIC_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'media']);

/** Écoute le réseau d'une page et garde une ligne par ressource reçue. */
export class NetworkLog {
  readonly entries: ResourceEntry[] = [];
  private pending: Promise<void>[] = [];
  private protocols = new Map<string, string>();
  phase: Phase = 'load';

  constructor(private readonly page: Page) {
    page.on('requestfinished', (req) => this.pending.push(this.record(req)));
  }

  /** Relève le protocole de chaque réponse par CDP (Chromium). À appeler avant de charger la page. */
  async watchProtocols(): Promise<void> {
    try {
      const cdp = await this.page.context().newCDPSession(this.page);
      await cdp.send('Network.enable');
      cdp.on('Network.responseReceived', (e: { response: { url: string; protocol?: string } }) => {
        if (e.response.protocol) this.protocols.set(e.response.url, e.response.protocol);
      });
    } catch {
      // Hors Chromium : pas de protocole relevé.
    }
  }

  private async record(req: Request) {
    const res = await req.response().catch(() => null);
    if (!res) return;
    const url = req.url();
    if (!/^https?:/.test(url)) return;
    const sizes = await req.sizes().catch(() => undefined);
    const h = res.headers();
    const head = {
      cacheControl: h['cache-control'] || undefined,
      expires: h['expires'] || undefined,
      etag: !!h['etag'] || undefined,
      lastModified: !!h['last-modified'] || undefined,
    };
    const host = new URL(url).hostname;
    const pageHost = safeHost(this.page.url());
    this.entries.push({
      url,
      host,
      party: pageHost && siteOf(pageHost) !== siteOf(host) ? 'third' : 'first',
      type: req.resourceType(),
      status: res.status(),
      mime: h['content-type']?.split(';')[0]?.trim() || undefined,
      bytes: sizes ? sizes.responseBodySize + sizes.responseHeadersSize : 0,
      encoding: h['content-encoding'] || undefined,
      ...head,
      cache: cachePolicy({ ...head, date: h['date'] }),
      protocol: this.protocols.get(url),
      phase: this.phase,
    });
  }

  /** Attend que toutes les tailles soient connues. */
  async flush(): Promise<void> {
    while (this.pending.length) {
      const batch = this.pending.splice(0);
      await Promise.all(batch);
    }
  }

  /** Requêtes et octets par type (format historique des mesures de capture). */
  metrics(phase?: Phase): Record<string, number> {
    const list = phase ? this.entries.filter((e) => e.phase === phase) : this.entries;
    const out: Record<string, number> = { requests: list.length, transferBytes: sum(list) };
    for (const e of list) {
      out[`requests.${e.type}`] = (out[`requests.${e.type}`] ?? 0) + 1;
      out[`bytes.${e.type}`] = (out[`bytes.${e.type}`] ?? 0) + e.bytes;
    }
    return out;
  }
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

const sum = (list: { bytes: number }[]) => list.reduce((n, e) => n + e.bytes, 0);

// ── Synthèse réseau ─────────────────────────────────────────────────────────

export interface NetworkSummary {
  site: string;
  /** Domaines contactés, du plus lourd au plus léger. */
  hosts: { host: string; party: 'first' | 'third'; requests: number; bytes: number; types: string[]; protocols: string[] }[];
  /** Ressources statiques (scripts, styles, images, polices, médias) par lecture des en-têtes de cache. */
  cache: Record<CachePolicy, number>;
  /** Ressources statiques sans cache durable, les plus lourdes d'abord. */
  notCached: Pick<ResourceEntry, 'url' | 'type' | 'bytes' | 'cache' | 'cacheControl'>[];
  /** Ressources texte de plus de 1 Ko reçues sans compression HTTP. */
  uncompressed: Pick<ResourceEntry, 'url' | 'type' | 'mime' | 'bytes'>[];
  /** Domaines qui servent les ressources statiques propres au site. */
  staticHosts: string[];
  /** Les ressources les plus lourdes. */
  heaviest: Pick<ResourceEntry, 'url' | 'type' | 'party' | 'bytes'>[];
  errors: Pick<ResourceEntry, 'url' | 'type' | 'status'>[];
}

export function summarizeNetwork(entries: ResourceEntry[], pageUrl: string, max = 30): NetworkSummary {
  const site = siteOf(safeHost(pageUrl) ?? '');
  const hosts = new Map<string, NetworkSummary['hosts'][number]>();
  for (const e of entries) {
    const h = hosts.get(e.host) ?? { host: e.host, party: e.party, requests: 0, bytes: 0, types: [], protocols: [] };
    h.requests++;
    h.bytes += e.bytes;
    if (!h.types.includes(e.type)) h.types.push(e.type);
    if (e.protocol && !h.protocols.includes(e.protocol)) h.protocols.push(e.protocol);
    hosts.set(e.host, h);
  }
  const statics = entries.filter((e) => STATIC_TYPES.has(e.type) && e.status < 400);
  const cache: Record<CachePolicy, number> = { long: 0, short: 0, revalidate: 0, none: 0 };
  for (const e of statics) cache[e.cache]++;
  const byBytes = (a: { bytes: number }, b: { bytes: number }) => b.bytes - a.bytes;
  return {
    site,
    hosts: [...hosts.values()].sort(byBytes),
    cache,
    notCached: statics
      .filter((e) => e.cache !== 'long' && e.party === 'first')
      .sort(byBytes)
      .slice(0, max)
      .map(({ url, type, bytes, cache: c, cacheControl }) => ({ url, type, bytes, cache: c, cacheControl })),
    uncompressed: entries
      .filter((e) => !e.encoding && e.mime && TEXT_MIME.test(e.mime) && e.bytes > COMPRESS_MIN && e.status < 400)
      .sort(byBytes)
      .slice(0, max)
      .map(({ url, type, mime, bytes }) => ({ url, type, mime, bytes })),
    staticHosts: [...new Set(statics.filter((e) => e.party === 'first').map((e) => e.host))],
    heaviest: [...entries]
      .sort(byBytes)
      .slice(0, 10)
      .map(({ url, type, party, bytes }) => ({ url, type, party, bytes })),
    errors: entries.filter((e) => e.status >= 400).slice(0, max).map(({ url, type, status }) => ({ url, type, status })),
  };
}

// ── Couverture du code (Chromium) ───────────────────────────────────────────

export interface CoverageEntry {
  url: string;
  kind: 'js' | 'css';
  /** Taille du code (caractères du source, non compressé). */
  total: number;
  /** Part jamais exécutée (JS) ou jamais appliquée (CSS) pendant la mesure. */
  unused: number;
}

/** Démarre la couverture JS et CSS. À appeler avant de charger la page. */
export async function startCoverage(page: Page): Promise<void> {
  await Promise.all([page.coverage.startJSCoverage({ resetOnNavigation: true }), page.coverage.startCSSCoverage({ resetOnNavigation: true })]);
}

/**
 * Arrête la couverture et donne, par fichier, le code chargé et la part
 * inutilisée. Les scripts et styles en ligne sont regroupés sous l'URL de la page.
 */
export async function stopCoverage(page: Page): Promise<CoverageEntry[]> {
  const [js, css] = await Promise.all([page.coverage.stopJSCoverage().catch(() => []), page.coverage.stopCSSCoverage().catch(() => [])]);
  const byKey = new Map<string, CoverageEntry>();
  const add = (url: string, kind: 'js' | 'css', total: number, used: number) => {
    if (!/^https?:/.test(url) || !total) return;
    const k = `${kind} ${url}`;
    const e = byKey.get(k) ?? { url, kind, total: 0, unused: 0 };
    e.total += total;
    e.unused += Math.max(0, total - used);
    byKey.set(k, e);
  };
  for (const entry of js) {
    const source = entry.source ?? '';
    if (!source.length) continue;
    // Les plages V8 sont imbriquées : une plage intérieure corrige l'extérieure.
    const covered = new Uint8Array(source.length);
    for (const fn of entry.functions) {
      for (const r of fn.ranges) covered.fill(r.count > 0 ? 1 : 0, r.startOffset, Math.min(r.endOffset, source.length));
    }
    let used = 0;
    for (const c of covered) used += c;
    add(entry.url, 'js', source.length, used);
  }
  for (const entry of css) {
    const total = entry.text?.length ?? 0;
    const used = entry.ranges.reduce((n, r) => n + (r.end - r.start), 0);
    add(entry.url, 'css', total, used);
  }
  return [...byKey.values()].sort((a, b) => b.unused - a.unused);
}

// ── Sonde de défilement ─────────────────────────────────────────────────────

export interface ScrollProbe {
  /** Hauteur du document avant, puis après chaque défilement jusqu'en bas. */
  heights: number[];
  /** Requêtes et octets reçus pendant chaque défilement. */
  steps: { requests: number; bytes: number }[];
  /**
   * La page s'est allongée en chargeant du contenu à au moins deux défilements
   * successifs : signe d'un défilement infini, à confirmer à l'œil.
   */
  keepsGrowing: boolean;
}

/**
 * Fait défiler la page jusqu'en bas, plusieurs fois, en notant ce qui se
 * charge. Remonte ensuite en haut de page. Sans effet hors de la page.
 */
export async function probeScroll(page: Page, log: NetworkLog, rounds = 4, waitMs = 1200): Promise<ScrollProbe> {
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  const before = log.phase;
  log.phase = 'scroll';
  const heights = [await height()];
  const steps: ScrollProbe['steps'] = [];
  for (let i = 0; i < rounds; i++) {
    await log.flush();
    const n = log.entries.length;
    const b = sum(log.entries);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(waitMs);
    await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => undefined);
    await log.flush();
    heights.push(await height());
    steps.push({ requests: log.entries.length - n, bytes: sum(log.entries) - b });
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  log.phase = before;
  let streak = 0;
  let keepsGrowing = false;
  for (let i = 0; i < steps.length; i++) {
    const grew = heights[i + 1]! > heights[i]! + 50 && steps[i]!.requests > 0;
    streak = grew ? streak + 1 : 0;
    if (streak >= 2) keepsGrowing = true;
  }
  return { heights, steps, keepsGrowing };
}
