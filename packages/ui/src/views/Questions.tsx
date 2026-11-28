import { useState } from 'react';
import { api, type BoardView, type Question } from '../api.ts';
import { attempt, notify } from '../components/common.tsx';
import { ORIGIN_LABEL, href, relativeTime, useReviewer } from '../lib.ts';

/**
 * Questions au commanditaire : ce que ni la page ni une source publique ne
 * disent. L'agent les pose ; l'auditeur y répond, ou envoie le questionnaire
 * au commanditaire et reporte ses réponses ici.
 */
export function QuestionsView({ board }: { board: BoardView }) {
  const qs = board.audit.questions;
  const open = qs.filter((q) => !q.answer);
  const done = qs.filter((q) => q.answer);
  const [asking, setAsking] = useState(false);

  return (
    <main className="questions-view">
      <header className="questions-head">
        <div>
          <h1>Questions au commanditaire</h1>
          <p className="muted">
            Ce que la page ne montre pas : stratégie, contrats, hébergement, données. Réponds ici, ou envoie le questionnaire au commanditaire et reporte ses réponses ;
            l’agent proposera ensuite un résultat en les citant.
          </p>
        </div>
        <div className="row">
          <a className="btn" href={api.questionnaireUrl(board.audit.id)} download>
            Télécharger le questionnaire ({open.length})
          </a>
          <button type="button" className="btn ghost" onClick={() => setAsking((v) => !v)} aria-expanded={asking}>
            Poser une question
          </button>
        </div>
      </header>

      {asking && <AskForm board={board} onDone={() => setAsking(false)} />}

      {!qs.length && !asking && (
        <div className="no-capture">
          <h2>Aucune question pour l’instant</h2>
          <p>Quand l’agent rencontre une exigence que seules l’équipe ou ses contrats peuvent attester, il pose ici une question en langage simple.</p>
        </div>
      )}

      {open.length > 0 && (
        <section aria-labelledby="q-open">
          <h2 id="q-open" className="section">
            {open.length} sans réponse
          </h2>
          <div className="q-list">
            {open.map((q) => (
              <QuestionCard key={q.id} board={board} question={q} />
            ))}
          </div>
        </section>
      )}
      {done.length > 0 && (
        <section aria-labelledby="q-done">
          <h2 id="q-done" className="section">
            {done.length} avec réponse
          </h2>
          <div className="q-list">
            {done.map((q) => (
              <QuestionCard key={q.id} board={board} question={q} />
            ))}
          </div>
        </section>
      )}
    </main>
  );
}

/** Une question, sa réponse, et le formulaire pour répondre ou corriger la réponse. */
export function QuestionCard({ board, question: q, compact }: { board: BoardView; question: Question; compact?: boolean }) {
  const [name] = useReviewer();
  const [editing, setEditing] = useState(!q.answer && !compact);
  const [text, setText] = useState(q.answer?.text ?? '');
  const [sources, setSources] = useState(q.answer?.sources.join('\n') ?? '');
  const [respondent, setRespondent] = useState(q.answer?.respondent ?? '');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const titleOf = (cid: string) => board.criteria.find((c) => c.id === cid)?.title ?? '';
  const fid = `q-${q.id}`;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name) return notify('Indique d’abord ton nom (en haut à droite) : il signe la réponse.', true);
    const ok = await attempt(
      () =>
        api.answerQuestion(board.audit.id, q.id, {
          text: text.trim(),
          sources: sources.split('\n').map((s) => s.trim()).filter(Boolean),
          respondent: respondent.trim() || undefined,
          by: { origin: 'human', name },
        }),
      'Réponse enregistrée',
    );
    if (ok) setEditing(false);
  };

  return (
    <article className={`card q-card ${q.answer ? 'answered' : ''}`} aria-labelledby={`${fid}-t`}>
      <div className="who">
        <span className="crit-refs" style={{ justifyContent: 'flex-start' }}>
          {q.criterionIds.map((cid) => (
            <a key={cid} className="chip" href={href(['a', board.audit.id], { c: cid })} title={titleOf(cid)}>
              {cid}
            </a>
          ))}
        </span>
        <span className="muted">
          {ORIGIN_LABEL[q.author.origin]} · {q.author.name} · {relativeTime(q.createdAt)}
        </span>
      </div>
      <strong id={`${fid}-t`}>{q.question}</strong>
      {q.expected && <p className="muted">Preuve attendue : {q.expected}</p>}
      {q.context && !compact && <p className="muted">Déjà trouvé : {q.context}</p>}

      {q.answer && !editing && (
        <div className="q-answer">
          <p>{q.answer.text}</p>
          {q.answer.sources.length > 0 && (
            <ul className="sob-list">
              {q.answer.sources.map((s) => (
                <li key={s}>
                  {/^https?:\/\//.test(s) ? (
                    <a className="u" href={s} target="_blank" rel="noreferrer">
                      {s}
                    </a>
                  ) : (
                    <span className="u">{s}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="muted">
            {q.answer.respondent ? `${q.answer.respondent}, saisi par ` : 'Saisi par '}
            {q.answer.by.name} · {relativeTime(q.answer.at)}
          </p>
          <div className="row">
            <button type="button" className="btn small ghost" onClick={() => setEditing(true)}>
              Corriger la réponse
            </button>
          </div>
        </div>
      )}

      {!q.answer && compact && !editing && (
        <div className="row">
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            Répondre
          </button>
        </div>
      )}

      {editing && (
        <form className="q-form" onSubmit={save}>
          <label className="field">
            <span>Réponse</span>
            <textarea id={`${fid}-a`} rows={3} value={text} onChange={(e) => setText(e.target.value)} required />
          </label>
          <label className="field">
            <span>Documents ou liens, un par ligne</span>
            <textarea rows={2} value={sources} onChange={(e) => setSources(e.target.value)} placeholder="https://… ou « Contrat d’hébergement, annexe 3 »" />
          </label>
          <label className="field">
            <span>Qui a répondu (facultatif)</span>
            <input value={respondent} onChange={(e) => setRespondent(e.target.value)} placeholder="Direction du numérique" />
          </label>
          <div className="row">
            <button type="submit" className="btn small primary" disabled={!text.trim()}>
              Enregistrer
            </button>
            {(q.answer || compact) && (
              <button type="button" className="btn small ghost" onClick={() => setEditing(false)}>
                Annuler
              </button>
            )}
            <span className="spacer" />
            {!compact &&
              (confirmRemove ? (
                <span className="remove-confirm" role="group" aria-label="Retirer la question">
                  <span>Retirer la question ?</span>
                  <button
                    type="button"
                    className="btn small danger"
                    onClick={() => attempt(async () => (await api.removeQuestion(board.audit.id, q.id), true), 'Question retirée')}
                  >
                    Retirer
                  </button>
                  <button type="button" className="btn small ghost" onClick={() => setConfirmRemove(false)}>
                    Annuler
                  </button>
                </span>
              ) : (
                <button type="button" className="btn small ghost" onClick={() => setConfirmRemove(true)}>
                  Retirer
                </button>
              ))}
          </div>
        </form>
      )}
    </article>
  );
}

function AskForm({ board, onDone }: { board: BoardView; onDone: () => void }) {
  const [name] = useReviewer();
  const [question, setQuestion] = useState('');
  const [crits, setCrits] = useState('');
  const [expected, setExpected] = useState('');
  return (
    <form
      className="card q-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name) return notify('Indique d’abord ton nom (en haut à droite).', true);
        const criterionIds = crits.split(/[\s,;]+/).filter(Boolean);
        const ok = await attempt(
          () => api.askQuestion(board.audit.id, { criterionIds, question: question.trim(), expected: expected.trim() || undefined, author: { origin: 'human', name } }),
          'Question ajoutée',
        );
        if (ok) onDone();
      }}
    >
      <label className="field">
        <span>Question, en langage simple</span>
        <textarea rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} required autoFocus />
      </label>
      <label className="field">
        <span>Critères concernés</span>
        <input value={crits} onChange={(e) => setCrits(e.target.value)} placeholder="8.1, 8.3" required />
      </label>
      <label className="field">
        <span>Preuve attendue (facultatif)</span>
        <input value={expected} onChange={(e) => setExpected(e.target.value)} placeholder="Contrat, page de l’hébergeur, chiffre" />
      </label>
      <div className="row">
        <button type="submit" className="btn small primary" disabled={!question.trim() || !crits.trim()}>
          Ajouter
        </button>
        <button type="button" className="btn small ghost" onClick={onDone}>
          Annuler
        </button>
      </div>
    </form>
  );
}
