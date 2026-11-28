import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, type AuditSummary, type StatusKind } from '../api.ts';
import { KIND_LABEL, percent, useReviewer } from '../lib.ts';

// ── Messages éphémères ───────────────────────────────────────────────────

let toast: { text: string; error: boolean } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const toastListeners = new Set<() => void>();

export function notify(text: string, error = false) {
  toast = { text, error };
  toastListeners.forEach((fn) => fn());
  clearTimeout(timer);
  timer = setTimeout(() => {
    toast = null;
    toastListeners.forEach((fn) => fn());
  }, 3500);
}

/** Exécute une action et signale l'erreur éventuelle. */
export async function attempt<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const out = await fn();
    if (done) notify(done);
    return out;
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e), true);
    return undefined;
  }
}

function Toast() {
  const t = useSyncExternalStore(
    (fn) => {
      toastListeners.add(fn);
      return () => toastListeners.delete(fn);
    },
    () => toast,
  );
  return (
    <div role="status" aria-live="polite">
      {t && <div className={`toast ${t.error ? 'err' : ''}`}>{t.text}</div>}
    </div>
  );
}

// ── Coquille ───────────────────────────────────────────────────────────────

export function Shell({ crumb, actions, children }: { crumb?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="app">
      <header className="bar">
        <a className="logo" href="#/">
          <i aria-hidden="true" />
          auditr
        </a>
        {crumb && <nav className="crumb" aria-label="Fil d’Ariane">{crumb}</nav>}
        <div className="right">
          {actions}
          <Reviewer />
        </div>
      </header>
      {children}
      <Toast />
    </div>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/** L'interface trace qui valide : on demande un nom une fois. */
function Reviewer() {
  const [name, setName] = useReviewer();
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(name);
  useEffect(() => {
    if (!name) ref.current?.showModal();
  }, [name]);
  return (
    <>
      <button
        type="button"
        className="btn ghost who-am-i"
        onClick={() => {
          setDraft(name);
          ref.current?.showModal();
        }}
        title="Nom enregistré avec chaque validation"
      >
        <span className="avatar" aria-hidden="true">
          {initials(name) || '?'}
        </span>
        {name || 'Qui revoit ?'}
      </button>
      <dialog ref={ref} aria-labelledby="who-title">
        <form
          className="dialog-body"
          method="dialog"
          onSubmit={() => {
            if (draft.trim()) setName(draft);
          }}
        >
          <h2 id="who-title">Qui revoit ?</h2>
          <p className="muted" style={{ margin: 0 }}>
            Chaque validation ou rejet porte ton nom. C’est ce qui fait d’une proposition d’outil ou d’IA un résultat d’audit.
          </p>
          <label className="field">
            <span>Ton nom</span>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus required />
          </label>
          <div className="dialog-actions">
            <button className="btn primary" type="submit" disabled={!draft.trim()}>
              Enregistrer
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

// ── Petits éléments ────────────────────────────────────────────────────────

export function Dot({ kind, pending }: { kind: StatusKind; pending?: boolean }) {
  const label = pending ? `${KIND_LABEL[kind]}, proposition en attente` : KIND_LABEL[kind];
  return <span className={`dot ${pending && kind === 'untested' ? 'pending' : kind}`} role="img" aria-label={label} title={label} />;
}

export function Mini({ auditId, captureId, flag }: { auditId: string; captureId?: string; flag?: number }) {
  return (
    <div className="mini">
      {captureId ? (
        <img src={api.captureUrl(auditId, captureId)} alt="" loading="lazy" />
      ) : (
        <div className="wireframe" aria-hidden="true">
          <i style={{ width: '40%' }} />
          <i className="img" />
          <i />
          <i style={{ width: '70%' }} />
        </div>
      )}
      {!!flag && (
        <span className="flag" aria-hidden="true">
          {flag}
        </span>
      )}
    </div>
  );
}

/** Chiffre principal d'un audit, selon la méthode de la norme. */
export function headline(s: AuditSummary['scores']): { value: string; sub: string } {
  switch (s.method) {
    case 'rgaa':
    case 'raam':
      if (s.global.rate == null) {
        return { value: '—', sub: s.progress.evaluated ? 'aucun critère encore évalué sur toutes les pages' : 'aucun résultat validé' };
      }
      if (!s.provisional) return { value: percent(s.global.rate), sub: 'taux de conformité' };
      return {
        value: percent(s.global.rate),
        sub: `provisoire, sur ${s.global.criteria.complete} critères évalués partout (${s.global.criteria.total} au total)`,
      };
    case 'wcag-em':
      return {
        value: s.conformant == null ? 'En cours' : s.conformant ? `${s.targetLevel} atteint` : `${s.targetLevel} non atteint`,
        sub: `niveau ${s.targetLevel}`,
      };
    case 'rgesn':
      return {
        value: s.score == null ? '—' : percent(s.score),
        sub: `${s.numerator.toLocaleString('fr-FR')} / ${s.denominator.toLocaleString('fr-FR')} points`,
      };
  }
}

export function Progress({ value, total }: { value: number; total: number }) {
  const p = total ? Math.round((value / total) * 100) : 0;
  return (
    <div className="progress" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label="Avancement">
      <i style={{ width: `${p}%` }} />
    </div>
  );
}
