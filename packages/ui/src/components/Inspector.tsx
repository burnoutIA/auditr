import { useEffect, useState } from 'react';
import { api, type BoardView, type CriterionDetail, type CriterionView, type Evidence, type Handoff, type Result, type StatusKind } from '../api.ts';
import { QuestionCard } from '../views/Questions.tsx';
import { KIND_LABEL, ORIGIN_LABEL, byConfidence, pendingResults, statusOf, statusText, useReviewer } from '../lib.ts';
import { Dot, attempt, notify } from './common.tsx';
import { Block, Inline, type Glossary } from './Md.tsx';

const details = new Map<string, Promise<CriterionDetail>>();
function criterionDetail(ref: string, id: string) {
  const key = `${ref}:${id}`;
  if (!details.has(key)) details.set(key, api.criterion(ref, id).catch((e) => (details.delete(key), Promise.reject(e))));
  return details.get(key)!;
}

export interface InspectorProps {
  board: BoardView;
  criterionId: string;
  sampleId: string;
  /** Met en avant une preuve sur la capture. */
  onFocusEvidence?: (e: Evidence) => void;
}

/** Fiche d'un critère sur une page : statut, propositions à revoir, passages de main, tests. */
export function Inspector({ board, criterionId, sampleId, onFocusEvidence }: InspectorProps) {
  const auditId = board.audit.id;
  const crit = board.criteria.find((c) => c.id === criterionId);
  const sample = board.audit.sample.find((s) => s.id === sampleId);
  const [detail, setDetail] = useState<CriterionDetail | null>(null);
  const [view, setView] = useState<CriterionView | null>(null);
  const [name] = useReviewer();

  useEffect(() => {
    setDetail(null);
    void criterionDetail(board.referential.id, criterionId).then(setDetail, () => undefined);
  }, [board.referential.id, criterionId]);

  // Statuts des tests : recalculés à chaque changement de l'audit.
  useEffect(() => {
    let live = true;
    void api.auditCriterion(auditId, criterionId).then((v) => live && setView(v), () => undefined);
    return () => {
      live = false;
    };
  }, [auditId, criterionId, board.audit.updatedAt]);

  if (!crit || !sample) return <aside className="inspect muted">Choisis un critère.</aside>;

  const me = name ? { origin: 'human' as const, name } : null;
  const need = () => {
    if (!me) notify('Indique d’abord ton nom (en haut à droite) : il signe la validation.', true);
    return me;
  };
  const kind = crit.bySample[sampleId] ?? 'untested';
  const proposals = pendingResults(board, { sampleId, criterionId }).sort(byConfidence);
  // Un passage de main ne sert plus quand le point est évalué : on ne le montre plus.
  const handoffs = board.audit.handoffs.filter(
    (h) => h.criterionId === criterionId && !h.closed && (!h.sampleId || h.sampleId === sampleId) && (crit?.bySample[sampleId] ?? 'untested') === 'untested',
  );
  const findings = board.audit.findings.filter((f) => f.criterionIds.includes(criterionId) && f.sampleIds.includes(sampleId));
  const history = board.audit.results
    .filter((r) => r.criterionId === criterionId && r.sampleId === sampleId && r.review.state !== 'proposed')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const testStatus = new Map(view?.bySample.find((b) => b.sampleId === sampleId)?.tests.map((t) => [t.testId, t.status]) ?? []);
  const theme = board.referential.themes.find((t) => t.id === crit.themeId);
  const glossary: Glossary = new Map(detail?.glossary.map((g) => [g.id, g]) ?? []);

  const setStatus = async (code: string, testId?: string) => {
    const by = need();
    if (!by) return;
    await attempt(
      () => api.record(auditId, { criterionId, testId, sampleId, status: code, author: by }),
      `${testId ? `Test ${testId}` : `Critère ${crit.number}`} : ${statusOf(board, code)?.label ?? code}`,
    );
  };

  const review = async (r: Result, decision: 'validated' | 'rejected') => {
    const by = need();
    if (!by) return;
    await attempt(() => api.review(auditId, r.id, decision, by), decision === 'validated' ? 'Proposition validée' : 'Proposition rejetée');
  };

  const correct = async (r: Result, status: string) => {
    const by = need();
    if (!by) return;
    await attempt(() => api.correct(auditId, r.id, status, by), `Corrigé : ${statusOf(board, status)?.label ?? status}`);
  };
  const failing = board.audit.sample.filter((s) => crit.bySample[s.id] === 'fail').map((s) => s.id);

  return (
    <aside className="inspect" aria-label={`Critère ${crit.number}`}>
      <div style={{ display: 'grid', gap: 6 }}>
        <div className="k">
          <span>
            {board.referential.shortName} {crit.number}
          </span>
          {crit.level && <span>niveau {crit.level}</span>}
          {theme && <span>{theme.title}</span>}
        </div>
        <h3>
          <Inline text={crit.title} glossary={glossary} />
        </h3>
        <span className="muted" style={{ fontSize: 12 }}>
          Sur <b style={{ color: 'var(--ink)' }}>{sample.name}</b> : {KIND_LABEL[kind]}
          {crit.overall !== kind && ` · sur l’échantillon : ${KIND_LABEL[crit.overall]}`}
        </span>
      </div>

      <StatusPick board={board} current={kind} proposed={proposals.filter((p) => !p.testId).map((p) => p.status)} onPick={(c) => setStatus(c)} />

      {proposals.length > 0 && (
        <section style={{ display: 'grid', gap: 8 }} aria-label="Propositions à revoir">
          <div className="section" style={{ display: 'flex', alignItems: 'center' }}>
            {proposals.length} proposition{proposals.length > 1 ? 's' : ''} à revoir
            <span className="spacer" />
            {proposals.length > 1 && (
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  const by = need();
                  if (!by) return;
                  for (const p of proposals) await attempt(() => api.review(auditId, p.id, 'validated', by));
                  notify(`${proposals.length} propositions validées`);
                }}
              >
                Tout valider
              </button>
            )}
          </div>
          {proposals.map((p) => (
            <Proposal key={p.id} board={board} result={p} onReview={(d) => review(p, d)} onCorrect={(st) => correct(p, st)} onFocusEvidence={onFocusEvidence} />
          ))}
        </section>
      )}

      {board.audit.questions
        .filter((q) => q.criterionIds.includes(criterionId))
        .map((q) => (
          <section key={q.id} aria-label="Question au commanditaire" style={{ display: 'grid', gap: 6 }}>
            <div className="section">Question au commanditaire{q.answer ? ', avec réponse' : ', en attente'}</div>
            <QuestionCard board={board} question={q} compact />
          </section>
        ))}

      {handoffs.map((h) => (
        <HandoffCard key={h.id} handoff={h} onTake={async () => {
          const by = need();
          if (by) await attempt(() => api.closeHandoff(auditId, h.id, by), 'Vérification prise en charge');
        }} />
      ))}

      {findings.map((f) => (
        <div key={f.id} className="card">
          <div className="who">
            Non-conformité {f.severity && <span className="tag plain">{{ blocking: 'bloquante', major: 'majeure', minor: 'mineure' }[f.severity]}</span>}
            <span className="muted">
              {ORIGIN_LABEL[f.author.origin]} · {f.author.name}
            </span>
          </div>
          <strong>{f.title}</strong>
          {f.description && <p>{f.description}</p>}
          {f.impact && <p className="muted">Impact : {f.impact}</p>}
          {f.recommendation && <p>→ {f.recommendation}</p>}
          {f.review.state === 'proposed' && f.author.origin !== 'human' && (
            <div className="row">
              <button type="button" className="btn small primary" onClick={async () => { const by = need(); if (by) await attempt(() => api.reviewFinding(auditId, f.id, 'validated', by), 'Non-conformité validée'); }}>Valider</button>
              <button type="button" className="btn small ghost" onClick={async () => { const by = need(); if (by) await attempt(() => api.reviewFinding(auditId, f.id, 'rejected', by), 'Non-conformité rejetée'); }}>Rejeter</button>
            </div>
          )}
        </div>
      ))}

      {(kind === 'fail' || proposals.some((p) => statusOf(board, p.status)?.kind === 'fail')) && (
        <FindingForm board={board} criterionId={criterionId} sampleId={sampleId} failing={failing} need={need} hasOne={findings.length > 0} />
      )}

      {crit.tests.length > 0 && (
        <section className="tests" aria-label="Tests">
          <div className="section" style={{ marginBottom: 4 }}>Tests</div>
          {crit.tests.map((t) => {
            const d = detail?.criterion.tests.find((x) => x.id === t.id);
            const st = testStatus.get(t.id) ?? 'untested';
            const pend = proposals.filter((p) => p.testId === t.id);
            return (
              <details key={t.id}>
                <summary>
                  <Dot kind={st} pending={pend.length > 0} />
                  <b style={{ fontFamily: 'var(--mono)', fontWeight: 500 }}>{t.id}</b>
                  <span className="t">{d ? <Inline text={d.statement} glossary={glossary} /> : '…'}</span>
                </summary>
                <div className="body">
                  {d && d.conditions.length > 0 && (
                    <ul>
                      {d.conditions.map((c, i) => (
                        <li key={i}>
                          <Inline text={c} glossary={glossary} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {d?.methodology && (
                    <details>
                      <summary style={{ display: 'block', padding: 0, color: 'var(--ink)', fontWeight: 600 }}>Méthodologie</summary>
                      <Block text={d.methodology} glossary={glossary} />
                    </details>
                  )}
                  <StatusPick board={board} current={st} compact proposed={pend.map((p) => p.status)} onPick={(c) => setStatus(c, t.id)} />
                </div>
              </details>
            );
          })}
        </section>
      )}

      {detail && (detail.wcag.length > 0 || detail.criterion.url) && (
        <div className="refs">
          {detail.wcag.map((w) => (
            <span key={w.id}>
              WCAG {w.id} {w.level}
            </span>
          ))}
          {detail.criterion.url && (
            <a href={detail.criterion.url} target="_blank" rel="noreferrer">
              Texte officiel ↗
            </a>
          )}
        </div>
      )}

      {history.length > 0 && (
        <details>
          <summary className="section" style={{ cursor: 'pointer' }}>
            Historique ({history.length})
          </summary>
          <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
            {history.map((r) => (
              <div key={r.id} className="muted" style={{ fontSize: 12 }}>
                <b style={{ color: 'var(--ink)' }}>{statusOf(board, r.status)?.label ?? r.status}</b>
                {r.testId && ` · test ${r.testId}`} · {r.author.name}
                {r.review.state === 'rejected' && ' · rejeté'}
                {r.review.state === 'superseded' && ' · remplacé par un scan plus récent'}
                {r.review.state === 'validated' && r.review.by && r.review.by.name !== r.author.name && ` · validé par ${r.review.by.name}`}
              </div>
            ))}
          </div>
        </details>
      )}
    </aside>
  );
}

function StatusPick({
  board,
  current,
  proposed,
  compact,
  onPick,
}: {
  board: BoardView;
  current: StatusKind;
  proposed: string[];
  compact?: boolean;
  onPick: (code: string) => void;
}) {
  return (
    <div className="status-pick" role="group" aria-label="Statut" style={compact ? { gridTemplateColumns: 'repeat(auto-fit, minmax(40px, 1fr))' } : undefined}>
      {board.referential.statuses.map((s) => {
        const on = s.kind === current && current !== 'untested';
        const prop = !on && proposed.includes(s.code);
        return (
          <button
            key={s.code}
            type="button"
            className={`${s.kind} ${prop ? 'proposed' : ''}`}
            aria-pressed={on}
            title={prop ? `${s.label} (proposé, à revoir)` : s.label}
            onClick={() => onPick(s.code)}
          >
            {statusText(s)}
          </button>
        );
      })}
    </div>
  );
}

export function Proposal({
  board,
  result,
  onReview,
  onFocusEvidence,
  onCorrect,
  large,
}: {
  /** Boutons plus grands, avec leurs raccourcis (vue Revue). */
  large?: boolean;
  board: BoardView;
  result: Result;
  onReview: (d: 'validated' | 'rejected') => void;
  onFocusEvidence?: (e: Evidence) => void;
  /** Poser un autre statut que celui proposé, en gardant les preuves. */
  onCorrect?: (status: string) => void;
}) {
  const st = statusOf(board, result.status);
  const [more, setMore] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const inferred = result.inferredFrom.map((id) => board.audit.sample.find((s) => s.id === id)?.name ?? id);
  const ev = result.evidence;
  const shown = more ? ev : ev.slice(0, 4);
  return (
    <div className="card proposal">
      <div className="who">
        {ORIGIN_LABEL[result.author.origin]}
        <span className="muted">
          {result.author.name}
          {result.author.version && ` ${result.author.version}`}
        </span>
      </div>
      <div className="row">
        <span className={`verdict ${st?.kind ?? 'untested'}`}>{st?.label ?? result.status}</span>
        {result.testId && <span className="muted">test {result.testId}</span>}
        <span className="spacer" />
        {result.confidence != null && (
          <span className="meter" title="Confiance déclarée">
            <i>
              <b style={{ width: `${Math.round(result.confidence * 100)}%` }} />
            </i>
            {Math.round(result.confidence * 100)} %
          </span>
        )}
      </div>
      {inferred.length > 0 && (
        <p className="inferred" role="note">
          ↺ Constat repris de {inferred.join(', ')}, non refait sur cette page.
        </p>
      )}
      {result.comment && <p>{result.comment}</p>}
      {(result.checks ?? []).length > 0 && (
        <div className="checks">
          <p className="checks-title">Méthodologie suivie</p>
          <ul>
            {result.checks.map((c) => (
              <li key={c.testId}>
                <b>{c.testId}</b> — cherché : {c.searched}. Trouvés : {c.found}
                {c.found > 0 && <>, en défaut : {c.failing}</>}.
                {c.particularCase && <> Cas particulier : {c.particularCase}.</>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {shown.length > 0 && (
        <div className="evidence">
          {shown.map((e, i) => (
            <EvidenceLine key={i} e={e} onFocus={onFocusEvidence} />
          ))}
          {ev.length > 4 && (
            <button type="button" className="btn ghost small" onClick={() => setMore(!more)}>
              {more ? 'Moins de preuves' : `${ev.length - 4} preuves de plus`}
            </button>
          )}
        </div>
      )}
      {result.review.state === 'proposed' ? (
        <div className="row">
          <button type="button" className={`btn primary ${large ? '' : 'small'}`} onClick={() => onReview('validated')}>
            Valider{large && <kbd>V</kbd>}
          </button>
          <button type="button" className={`btn ghost ${large ? '' : 'small'}`} onClick={() => onReview('rejected')}>
            Rejeter{large && <kbd>X</kbd>}
          </button>
          {onCorrect && (
            <button type="button" className={`btn ghost ${large ? '' : 'small'}`} aria-expanded={correcting} onClick={() => setCorrecting(!correcting)}>
              Corriger…
            </button>
          )}
        </div>
      ) : null}
      {result.review.state === 'proposed' && correcting && onCorrect && (
        <div className="row" role="group" aria-label="Statut corrigé">
          <span className="muted">Statut correct :</span>
          {board.referential.statuses
            .filter((s) => s.code !== result.status)
            .map((s) => (
              <button key={s.code} type="button" className="btn small" onClick={() => onCorrect(s.code)} title={`${s.label}, en gardant les preuves`}>
                {statusText(s)}
              </button>
            ))}
        </div>
      )}
      {result.review.state !== 'proposed' && (
        <p className={`decision ${result.review.state}`} role="status">
          {result.review.state === 'validated'
            ? '✓ Validée'
            : result.review.state === 'rejected'
              ? result.review.comment?.startsWith('Corrigé')
                ? `✎ ${result.review.comment.replace(/^Corrigé/, 'Corrigée')}`
                : '✕ Rejetée'
              : 'Remplacée par un scan plus récent'}
          {result.review.by && ` par ${result.review.by.name}`}
        </p>
      )}
    </div>
  );
}

export function EvidenceLine({ e, onFocus }: { e: Evidence; onFocus?: (e: Evidence) => void }) {
  switch (e.kind) {
    case 'selector':
      return e.box && onFocus ? (
        <button type="button" className="sel" onClick={() => onFocus(e)} title="Montrer sur la capture">
          <code>⌖ {e.value}</code>
        </button>
      ) : (
        <code className="sel">{e.value}</code>
      );
    case 'snippet':
      return <pre>{e.value}</pre>;
    case 'url':
      return (
        <a href={e.value} target="_blank" rel="noreferrer" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
          {e.label ?? e.value}
        </a>
      );
    default:
      return (
        <p className="muted" style={{ fontSize: 12 }}>
          {e.label && <b>{e.label} : </b>}
          {e.value}
        </p>
      );
  }
}

/** Documenter une non-conformité : ce que le rapport de restitution donnera au client. */
function FindingForm({
  board,
  criterionId,
  sampleId,
  failing,
  need,
  hasOne,
}: {
  board: BoardView;
  criterionId: string;
  sampleId: string;
  failing: string[];
  need: () => { origin: 'human'; name: string } | null;
  hasOne: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [impact, setImpact] = useState('');
  const [recommendation, setRecommendation] = useState('');
  const [severity, setSeverity] = useState<'' | 'blocking' | 'major' | 'minor'>('');
  const [pages, setPages] = useState<string[]>([]);
  useEffect(() => setPages([...new Set([sampleId, ...failing])]), [sampleId, failing.join()]);

  if (!open) {
    return (
      <button type="button" className="btn small" onClick={() => setOpen(true)} style={{ justifySelf: 'start' }}>
        {hasOne ? 'Documenter une autre non-conformité' : 'Documenter la non-conformité'}
      </button>
    );
  }
  return (
    <form
      className="card finding-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const by = need();
        if (!by) return;
        const ok = await attempt(
          () => api.addFinding(board.audit.id, { title, description, impact, recommendation, severity: severity || undefined, criterionIds: [criterionId], sampleIds: pages, author: by }),
          'Non-conformité documentée',
        );
        if (ok) {
          setOpen(false);
          setTitle('');
          setDescription('');
          setImpact('');
          setRecommendation('');
        }
      }}
    >
      <div className="who">Non-conformité</div>
      <label className="field">
        <span>Titre</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Les liens sociaux n’ont pas d’intitulé" />
      </label>
      <label className="field">
        <span>Constat</span>
        <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="field">
        <span>Impact pour les personnes</span>
        <textarea rows={2} value={impact} onChange={(e) => setImpact(e.target.value)} placeholder="Un lecteur d’écran annonce « lien » sans dire où il mène." />
      </label>
      <label className="field">
        <span>Recommandation</span>
        <textarea rows={2} value={recommendation} onChange={(e) => setRecommendation(e.target.value)} required placeholder="Ajouter un texte masqué « Facebook de la mairie » dans le lien." />
      </label>
      <label className="field">
        <span>Gravité</span>
        <select value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)}>
          <option value="">Non précisée</option>
          <option value="blocking">Bloquante</option>
          <option value="major">Majeure</option>
          <option value="minor">Mineure</option>
        </select>
      </label>
      <fieldset className="pages-pick">
        <legend>Pages concernées</legend>
        {board.audit.sample.map((s) => (
          <label key={s.id}>
            <input type="checkbox" checked={pages.includes(s.id)} onChange={(e) => setPages((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)))} />
            {s.name}
          </label>
        ))}
      </fieldset>
      <div className="row">
        <button type="submit" className="btn small primary" disabled={!title.trim() || !recommendation.trim() || !pages.length}>
          Enregistrer
        </button>
        <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>
          Annuler
        </button>
      </div>
    </form>
  );
}

const BLOCKER_LABEL: Record<NonNullable<Handoff['blocker']>, string> = {
  'side-effect': 'effet réel hors de la page',
  access: 'accès manquant',
  scope: 'autres pages à examiner',
  'assistive-tech': 'restitution propre à un lecteur d’écran',
  instrument: 'instrument manquant',
};

function HandoffCard({ handoff, onTake }: { handoff: Handoff; onTake: () => void }) {
  return (
    <div className="card handoff">
      <div className="who">
        À vérifier par un humain
        <span className="muted">
          {handoff.author.name} · {handoff.coverage === 'partial' ? 'testé en partie' : 'non testable par l’agent'}
          {handoff.blocker && ` · ${BLOCKER_LABEL[handoff.blocker]}`}
        </span>
      </div>
      <p>
        <b>Pourquoi : </b>
        {handoff.reason}
      </p>
      <p>
        <b>À vérifier : </b>
        {handoff.humanCheck}
      </p>
      {handoff.tried.length > 0 && (
        <details>
          <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
            Ce que l’agent a essayé ({handoff.tried.length})
          </summary>
          <ul style={{ margin: '4px 0 0', paddingLeft: 16, fontSize: 12 }}>
            {handoff.tried.map((t, i) => (
              <li key={i}>
                <code>{t.instrument}</code> : {t.outcome}
              </li>
            ))}
          </ul>
        </details>
      )}
      {handoff.missingTool && (
        <p className="muted">
          Outil qui lui manque : <b>{handoff.missingTool.name}</b>, {handoff.missingTool.description}
        </p>
      )}
      <div className="row">
        <button type="button" className="btn small" onClick={onTake}>
          Je m’en charge
        </button>
      </div>
    </div>
  );
}
