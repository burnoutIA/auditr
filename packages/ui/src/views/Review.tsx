import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type BoardView, type Evidence, type Result } from '../api.ts';
import { CaptureImage } from '../components/CaptureImage.tsx';
import { Proposal } from '../components/Inspector.tsx';
import { Inline, plain } from '../components/Md.tsx';
import { attempt, notify } from '../components/common.tsx';
import { BANDS, bandOf, byConfidence, href, latestCapture, pendingResults, shortCodeOf, setParams, statusOf, useReviewer, useRoute, type BandId } from '../lib.ts';

/**
 * Revue des propositions des outils et de l'IA, par confiance décroissante.
 * La file est figée à l'ouverture : une proposition traitée reste à sa place
 * (cochée), pour qu'on voie où on en est. Les nouvelles s'ajoutent à la fin
 * de leur groupe.
 */
export function Review({ board }: { board: BoardView }) {
  const { params } = useRoute();
  const [name] = useReviewer();
  const [order, setOrder] = useState<string[]>([]);

  useEffect(() => {
    const pending = pendingResults(board).sort(byConfidence);
    setOrder((prev) => {
      const known = new Set(prev);
      const added = pending.filter((r) => !known.has(r.id)).map((r) => r.id);
      return added.length ? [...prev, ...added] : prev;
    });
  }, [board]);

  const byId = useMemo(() => new Map(board.audit.results.map((r) => [r.id, r])), [board]);
  const groups = useMemo(() => {
    const out = new Map<BandId, Result[]>(BANDS.map((b) => [b.id, []]));
    for (const id of order) {
      const r = byId.get(id);
      if (r) out.get(bandOf(r))!.push(r);
    }
    return out;
  }, [order, byId]);
  const sequence = useMemo(() => BANDS.flatMap((b) => groups.get(b.id)!), [groups]);
  const isPending = (r: Result) => r.review.state === 'proposed';

  const current = sequence.find((r) => r.id === params.get('r')) ?? sequence.find(isPending) ?? sequence[0];
  const index = current ? sequence.indexOf(current) : -1;
  // Suivante : la prochaine encore en attente, sinon la prochaine tout court.
  const next = sequence.slice(index + 1).find(isPending) ?? sequence.find((r, i) => i !== index && isPending(r));
  const prev = index > 0 ? sequence[index - 1] : undefined;
  const left = sequence.filter(isPending).length;

  const go = (r?: Result) => r && setParams({ r: r.id });
  // La proposition en cours est fixée dans l'URL : une fois traitée, elle reste
  // affichée avec sa décision, et c'est « Suivante » qui fait avancer.
  useEffect(() => {
    if (current && params.get('r') !== current.id) setParams({ r: current.id });
  }, [current?.id]);
  const me = () => {
    if (!name) notify('Indique d’abord ton nom (en haut à droite) : il signe la validation.', true);
    return name ? { origin: 'human' as const, name } : null;
  };
  const correct = async (r: Result, status: string) => {
    const by = me();
    if (by) await attempt(() => api.correct(board.audit.id, r.id, status, by), 'Proposition corrigée');
  };
  const decide = async (r: Result, decision: 'validated' | 'rejected') => {
    const by = me();
    if (by) await attempt(() => api.review(board.audit.id, r.id, decision, by));
  };

  // Raccourcis : V valider, X rejeter, → suivante, ← précédente.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest('input, textarea, select, dialog[open]') || !current) return;
      if (e.key === 'ArrowRight' || e.key === 'n') (e.preventDefault(), go(next));
      else if (e.key === 'ArrowLeft' || e.key === 'p') (e.preventDefault(), go(prev));
      else if ((e.key === 'v' || e.key === 'x') && isPending(current)) void decide(current, e.key === 'v' ? 'validated' : 'rejected');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!sequence.length) {
    return (
      <div className="review-empty">
        <div className="no-capture">
          <h2>Rien à revoir</h2>
          <p>Aucune proposition d’outil ou d’IA n’attend de décision. Lance un scan ou une passe d’agent pour en obtenir.</p>
          <a className="btn" href={href(['a', board.audit.id])}>
            Retour à la planche
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="review">
      <Queue board={board} groups={groups} current={current} left={left} total={sequence.length} onPick={go} />
      <section className="canvas" aria-label="Page concernée">
        {current && <Where board={board} result={current} />}
      </section>
      <aside className="inspect review-panel" aria-label="Proposition en cours">
        {current && (
          <>
            <Focus board={board} result={current} index={index} total={sequence.length} onDecide={(d) => decide(current, d)} onCorrect={(st) => correct(current, st)} />
            <nav className="review-nav" aria-label="Parcourir les propositions">
              <button type="button" className="btn ghost" onClick={() => go(prev)} disabled={!prev}>
                ← Précédente
              </button>
              <NextButton result={current} next={next} left={left} onNext={() => go(next)} />
            </nav>
          </>
        )}
      </aside>
    </div>
  );
}

/** Suivante, mise en avant (et focalisée) dès que la proposition en cours est traitée. */
function NextButton({ result, next, left, onNext }: { result: Result; next?: Result; left: number; onNext: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const done = result.review.state !== 'proposed';
  useEffect(() => {
    if (done) ref.current?.focus();
  }, [done, result.id]);
  if (!next) {
    return <span className="muted">{left ? '' : 'Tout est revu ✓'}</span>;
  }
  return (
    <button ref={ref} type="button" className={`btn ${done ? 'accent' : ''} next`} onClick={onNext}>
      Suivante →<kbd>→</kbd>
    </button>
  );
}

// ── File, par groupe de confiance ─────────────────────────────────────────

function Queue({
  board,
  groups,
  current,
  left,
  total,
  onPick,
}: {
  board: BoardView;
  groups: Map<BandId, Result[]>;
  current?: Result;
  left: number;
  total: number;
  onPick: (r: Result) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [current?.id]);
  return (
    <nav className="layers" aria-label="File de revue">
      <div className="layers-head">
        <div className="score">
          <b style={{ fontSize: 18 }}>
            {total - left} / {total}
          </b>
          <small>propositions traitées</small>
        </div>
        <div className="progress">
          <i style={{ width: `${total ? ((total - left) / total) * 100 : 0}%` }} />
        </div>
      </div>
      <div className="layers-scroll">
        {BANDS.map((band) => {
          const items = groups.get(band.id)!;
          if (!items.length) return null;
          return (
            <section key={band.id} aria-label={band.label}>
              <BandHeader board={board} band={band} items={items} />
              {items.map((r) => {
                const sample = board.audit.sample.find((s) => s.id === r.sampleId);
                const crit = board.criteria.find((c) => c.id === r.criterionId);
                const st = statusOf(board, r.status);
                const on = r.id === current?.id;
                const done = r.review.state !== 'proposed';
                return (
                  <button
                    key={r.id}
                    ref={on ? ref : undefined}
                    type="button"
                    className={`queue-item ${done ? `done ${r.review.state}` : ''}`}
                    aria-current={on}
                    onClick={() => onPick(r)}
                    title={crit ? plain(crit.title) : r.criterionId}
                  >
                    <span className={`cell ${st?.kind ?? ''}`}>{done ? (r.review.state === 'validated' ? '✓' : '✕') : shortCodeOf(board, r.status)}</span>
                    <span className="q-main">
                      <b>{crit?.number ?? r.criterionId}</b>
                      {r.inferredFrom.length > 0 && (
                        <span className="q-inferred" title="Constat repris d’une autre page, non refait ici" aria-label="repris d’une autre page">
                          ↺
                        </span>
                      )}
                      {r.testId && <span className="muted"> · {r.testId}</span>}
                      <span className="q-page">{sample?.name}</span>
                    </span>
                    <span className="q-conf">{r.confidence != null ? `${Math.round(r.confidence * 100)} %` : '—'}</span>
                  </button>
                );
              })}
            </section>
          );
        })}
        <HumanChecks board={board} />
      </div>
    </nav>
  );
}

/**
 * Ce que l'agent a laissé à l'humain et qui attend encore : un passage de main
 * dont au moins un point reste non testé. Les autres sont sans objet.
 */
function HumanChecks({ board }: { board: BoardView }) {
  const items = board.audit.handoffs.flatMap((h) => {
    if (h.closed) return [];
    const crit = board.criteria.find((c) => c.id === h.criterionId);
    if (!crit) return [];
    const samples = (h.sampleId ? [h.sampleId] : board.audit.sample.map((s) => s.id)).filter((sid) => crit.bySample[sid] === 'untested');
    return samples.length ? [{ h, crit, samples }] : [];
  });
  if (!items.length) return null;
  const name = (sid: string) => board.audit.sample.find((s) => s.id === sid)?.name ?? sid;
  return (
    <section aria-label="À vérifier par toi">
      <div className="band">
        <div className="band-title">
          <span>
            À vérifier par toi <small className="muted">· laissé par l’agent</small>
          </span>
          <small className="muted">{items.reduce((n, i) => n + i.samples.length, 0)}</small>
        </div>
      </div>
      {items.map(({ h, crit, samples }) =>
        samples.map((sid) => (
          <a key={`${h.id}-${sid}`} className="queue-item" href={href(['a', board.audit.id], { p: sid, c: crit.id })} title={h.humanCheck}>
            <span className="cell untested">◐</span>
            <span className="q-main">
              <b>{crit.number}</b>
              <span className="q-page">{name(sid)}</span>
            </span>
            <span className="q-conf">→</span>
          </a>
        )),
      )}
    </section>
  );
}

/** En-tête d'un groupe, avec « Tout valider » en deux temps (confirmation sur place). */
function BandHeader({ board, band, items }: { board: BoardView; band: (typeof BANDS)[number]; items: Result[] }) {
  const [name] = useReviewer();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = items.filter((r) => r.review.state === 'proposed');
  useEffect(() => setConfirm(false), [pending.length]);

  const run = async () => {
    if (!name) return notify('Indique d’abord ton nom (en haut à droite) : il signe la validation.', true);
    setBusy(true);
    const out = await attempt(() =>
      api.reviewMany(
        board.audit.id,
        pending.map((r) => r.id),
        'validated',
        { origin: 'human', name },
      ),
    );
    setBusy(false);
    setConfirm(false);
    if (out) notify(`${out.reviewed.length} proposition${out.reviewed.length > 1 ? 's' : ''} validée${out.reviewed.length > 1 ? 's' : ''}${out.skipped.length ? ` (${out.skipped.length} déjà revue${out.skipped.length > 1 ? 's' : ''})` : ''}`);
  };

  return (
    <div className="band">
      <div className="band-title">
        <span>
          {band.label} <small className="muted">· {band.hint}</small>
        </span>
        <small className="muted">
          {pending.length}/{items.length}
        </small>
      </div>
      {pending.length > 0 &&
        (confirm ? (
          <div className="band-confirm" role="group" aria-label="Confirmer">
            <button type="button" className="btn small primary" onClick={run} disabled={busy} autoFocus>
              Valider les {pending.length}
            </button>
            <button type="button" className="btn small ghost" onClick={() => setConfirm(false)}>
              Annuler
            </button>
          </div>
        ) : (
          <button type="button" className="btn small" onClick={() => setConfirm(true)}>
            Tout valider ({pending.length})
          </button>
        ))}
    </div>
  );
}

// ── Proposition en cours ──────────────────────────────────────────────────

function Focus({
  board,
  result,
  index,
  total,
  onDecide,
  onCorrect,
}: {
  board: BoardView;
  result: Result;
  index: number;
  total: number;
  onDecide: (d: 'validated' | 'rejected') => void;
  onCorrect: (status: string) => void;
}) {
  const crit = board.criteria.find((c) => c.id === result.criterionId);
  const sample = board.audit.sample.find((s) => s.id === result.sampleId);
  const band = BANDS.find((b) => b.id === bandOf(result))!;
  return (
    <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
      <div className="k">
        <span>
          Proposition {index + 1} sur {total}
        </span>
        <span>{band.label}</span>
        <span>{sample?.name}</span>
      </div>
      <h3>
        {board.referential.shortName} {crit?.number ?? result.criterionId} · <Inline text={crit?.title ?? ''} />
      </h3>
      <Proposal board={board} result={result} onReview={onDecide} onCorrect={onCorrect} large />
      <a className="muted" style={{ fontSize: 12 }} href={href(['a', board.audit.id], { p: result.sampleId, c: result.criterionId })}>
        Voir le critère sur la planche (tests, autres propositions, historique)
      </a>
    </div>
  );
}

/** La page concernée, avec les preuves de la proposition encadrées. */
function Where({ board, result }: { board: BoardView; result: Result }) {
  const boxed = result.evidence.filter((e): e is Evidence & { box: NonNullable<Evidence['box']> } => !!e.box && !!e.captureId);
  const capture = board.audit.captures.find((c) => c.id === boxed[0]?.captureId && c.image) ?? latestCapture(board, result.sampleId);
  const marks = boxed.filter((e) => e.captureId === capture?.id);
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    first.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [result.id]);

  if (!capture) {
    return (
      <div className="stage">
        <div className="no-capture">
          <p>Pas de capture pour cette page : la proposition s’appuie sur les preuves listées à droite.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="stage">
      {!marks.length && <p className="page-meta">Cette proposition ne situe pas de zone sur la page : ses preuves sont à droite.</p>}
      <CaptureImage auditId={board.audit.id} capture={capture}>
        {(pos) =>
          marks.map((m, i) => (
            <div key={i} ref={i === 0 ? first : undefined} className="hl" style={pos(m.box)}>
              {i === 0 && <span className="hl-label">{m.label ?? m.value}</span>}
            </div>
          ))
        }
      </CaptureImage>
    </div>
  );
}
