import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, subscribe, type BoardView, type Capture, type Result, type StatusKind } from './api.ts';

// ── Routage par le fragment d'URL (#/a/:id?p=…&c=…) ─────────────────────────

export interface Route {
  path: string[];
  params: URLSearchParams;
}

function readRoute(): Route {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  return { path: path.split('/').filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(query) };
}

let current = readRoute();
const routeListeners = new Set<() => void>();
window.addEventListener('hashchange', () => {
  current = readRoute();
  routeListeners.forEach((fn) => fn());
});

export function useRoute(): Route {
  return useSyncExternalStore(
    (fn) => {
      routeListeners.add(fn);
      return () => routeListeners.delete(fn);
    },
    () => current,
  );
}

export function href(path: string[], params: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const qs = q.toString();
  return `#/${path.map(encodeURIComponent).join('/')}${qs ? `?${qs}` : ''}`;
}

/** Change les paramètres sans empiler l'historique à chaque clic. */
export function setParams(patch: Record<string, string | undefined>, replace = true) {
  const params = new URLSearchParams(current.params);
  for (const [k, v] of Object.entries(patch)) (v ? params.set(k, v) : params.delete(k));
  const url = href(current.path, Object.fromEntries(params));
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
  current = readRoute();
  routeListeners.forEach((fn) => fn());
}

// ── Qui revoit : un nom suffit (validation humaine tracée) ────────────────────

const KEY = 'auditr.reviewer';
function readName(): string {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}
let reviewer = readName();
const nameListeners = new Set<() => void>();

export function useReviewer(): [string, (name: string) => void] {
  const name = useSyncExternalStore(
    (fn) => {
      nameListeners.add(fn);
      return () => nameListeners.delete(fn);
    },
    () => reviewer,
  );
  const set = useCallback((n: string) => {
    reviewer = n.trim();
    try {
      localStorage.setItem(KEY, reviewer);
    } catch {
      // stockage indisponible : le nom vaut pour la session
    }
    nameListeners.forEach((fn) => fn());
  }, []);
  return [name, set];
}

// ── Données d'un audit, tenues à jour par le flux temps réel ─────────────────

export function useBoard(auditId: string) {
  const [board, setBoard] = useState<BoardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const b = await api.board(auditId);
      if (n === seq.current) {
        setBoard(b);
        setError(null);
      }
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, [auditId]);

  useEffect(() => {
    setBoard(null);
    void reload();
    return subscribe(() => void reload(), auditId);
  }, [auditId, reload]);

  return { board, error, reload };
}

// ── Statuts ───────────────────────────────────────────────────────────────

export const KIND_LABEL: Record<StatusKind, string> = {
  pass: 'Conforme',
  fail: 'Non conforme',
  partial: 'Partiel',
  inapplicable: 'Non applicable',
  untested: 'Non testé',
};

export function statusOf(board: BoardView, code: string) {
  return board.referential.statuses.find((s) => s.code === code);
}

/** Ce qu'affiche un bouton de statut : le code court (C, NC, NA…), ou le libellé si le code est long (RGESN). */
export const statusText = (s: { code: string; label: string }) => (s.code.length <= 3 ? s.code : s.label);

/** Lettre courte du référentiel pour un type de statut (C, NC, NA, NT…). */
export function codeFor(board: BoardView, kind: StatusKind): string {
  const status = board.referential.statuses.find((s) => s.kind === kind);
  return status ? shortCode(status) : KIND_LABEL[kind].slice(0, 2);
}

/**
 * Code court d'un statut, pour les cases de la grille. Les codes RGAA (C, NC, NA)
 * le sont déjà ; ceux du RGESN sont des identifiants (« non-valide ») : on prend les
 * initiales du libellé (« Non validé » → NV).
 */
export function shortCode(status: { code: string; label: string }): string {
  if (status.code.length <= 3) return status.code;
  return status.label
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/** Code court d'un statut donné par son code (proposition en attente). */
export function shortCodeOf(board: BoardView, code: string): string {
  const status = board.referential.statuses.find((s) => s.code === code);
  return status ? shortCode(status) : code;
}

export const ORIGIN_LABEL = { tool: 'Outil', ai: 'IA', human: 'Humain' } as const;

// ── Captures et preuves ─────────────────────────────────────────────────────

/** Dernière capture d'un élément d'échantillon, ou d'un de ses écrans mesurés (RGESN). */
export function latestCapture(board: BoardView, sampleId: string, screenId?: string): Capture | undefined {
  return board.audit.captures
    .filter((c) => c.sampleId === sampleId && c.image && (screenId === undefined || c.screenId === screenId))
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
}

/** Propositions en attente (outil / IA), les plus récentes d'abord. */
export function pendingResults(board: BoardView, filter: { sampleId?: string; criterionId?: string } = {}): Result[] {
  return board.audit.results
    .filter(
      (r) =>
        r.review.state === 'proposed' &&
        r.author.origin !== 'human' &&
        (!filter.sampleId || r.sampleId === filter.sampleId) &&
        (!filter.criterionId || r.criterionId === filter.criterionId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Tri des propositions : confiance décroissante, sans confiance en dernier. */
export const byConfidence = (a: Result, b: Result) => (b.confidence ?? -1) - (a.confidence ?? -1);

/** Groupes de confiance pour la revue. */
export const BANDS = [
  { id: 'sure', label: 'Sûres', hint: 'confiance de 80 % ou plus', min: 0.8 },
  { id: 'likely', label: 'Probables', hint: 'confiance de 60 à 79 %', min: 0.6 },
  { id: 'check', label: 'À vérifier', hint: 'confiance sous 60 %, ou non indiquée', min: -Infinity },
] as const;
export type BandId = (typeof BANDS)[number]['id'];
export const bandOf = (r: Result): BandId => BANDS.find((b) => (r.confidence ?? -1) >= b.min)!.id;

/** Poids lisible en français : 820 o, 14 Ko, 1,2 Mo. */
export function bytes(n: number | undefined): string {
  if (n == null) return '—';
  if (n < 1000) return `${n} o`;
  if (n < 1_000_000) return `${Math.round(n / 1000).toLocaleString('fr-FR')} Ko`;
  return `${(n / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`;
}

export function percent(v: number | null | undefined, digits = 0): string {
  if (v == null) return '—';
  return `${(v * 100).toLocaleString('fr-FR', { maximumFractionDigits: digits })} %`;
}

export function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' });
  if (diff < 60) return 'à l’instant';
  if (diff < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  if (diff < 86400 * 7) return rtf.format(-Math.round(diff / 86400), 'day');
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
