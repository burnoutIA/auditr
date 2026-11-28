import { useEffect, useState } from 'react';
import { api, type BoardView, type DeclarationInfo, type Deliverables } from '../api.ts';
import { Doc, plain } from '../components/Md.tsx';
import { attempt } from '../components/common.tsx';
import { href, percent, setParams, useRoute } from '../lib.ts';

type Tab = 'restitution' | 'declaration';

/** Livrables d'un audit finalisé : restitution (quick wins) et déclaration d'accessibilité. */
export function DeliverablesView({ board }: { board: BoardView }) {
  const { params } = useRoute();
  const tab: Tab = params.get('doc') === 'declaration' ? 'declaration' : 'restitution';
  const [d, setD] = useState<Deliverables | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!board.readiness.ready) return;
    void api.deliverables(board.audit.id).then(
      (x) => (setD(x), setError(null)),
      (e: Error) => setError(e.message),
    );
  }, [board.audit.id, board.audit.updatedAt, board.readiness.ready]);

  if (!board.readiness.ready) return <NotReady board={board} />;
  if (error) return <div className="loading">{error}</div>;
  if (!d) return <div className="loading">Préparation des livrables…</div>;

  return (
    <div className="deliver">
      <div className="deliver-bar no-print">
        <nav className="seg" aria-label="Livrable">
          <button type="button" aria-pressed={tab === 'restitution'} onClick={() => setParams({ doc: undefined })}>
            Restitution
          </button>
          <button type="button" aria-pressed={tab === 'declaration'} onClick={() => setParams({ doc: 'declaration' })}>
            Déclaration d’accessibilité
          </button>
        </nav>
        <span className="spacer" />
        <a className="btn" href={api.deliverableUrl(board.audit.id, tab === 'restitution' ? 'rapport' : 'declaration')} download>
          Télécharger (Markdown)
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          Imprimer ou PDF
        </button>
      </div>
      {tab === 'restitution' ? <Restitution board={board} d={d} /> : <Declaration board={board} d={d} />}
    </div>
  );
}

/** Ce qui manque pour finaliser, point par point, avec un lien vers chacun. */
function NotReady({ board }: { board: BoardView }) {
  const r = board.readiness;
  const byCriterion = new Map<string, string[]>();
  for (const m of r.missing) byCriterion.set(m.criterionId, [...(byCriterion.get(m.criterionId) ?? []), m.sampleId]);
  const sampleName = (id: string) => board.audit.sample.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="deliver">
      <div className="deliver-inner" style={{ maxWidth: 720, paddingTop: 24 }}>
        <div className="stat">
          <h2 style={{ fontSize: 20 }}>Encore {r.untested + r.pending} point{r.untested + r.pending > 1 ? 's' : ''} avant les livrables</h2>
          <p className="muted" style={{ margin: 0 }}>
            Le rapport de restitution et la déclaration d’accessibilité sont produits quand tout est évalué et revu : chaque critère a un statut validé sur chaque page, et aucune
            proposition n’attend de décision.
          </p>
        </div>
        {r.pending > 0 && (
          <div className="stat">
            <span className="section">À revoir</span>
            <p style={{ margin: 0 }}>
              {r.pending} proposition{r.pending > 1 ? 's' : ''} d’outil ou d’IA en attente.{' '}
              <a href={href(['a', board.audit.id, 'revue'])}>Ouvrir la revue</a>
            </p>
          </div>
        )}
        {r.untested > 0 && (
          <div className="stat">
            <span className="section">Non testés</span>
            <ul className="missing">
              {[...byCriterion].map(([cid, samples]) => {
                const crit = board.criteria.find((c) => c.id === cid);
                const handoff = board.audit.handoffs.find((h) => !h.closed && h.criterionId === cid);
                return (
                  <li key={cid}>
                    <div>
                      <b className="win-num">{crit?.number ?? cid}</b> {crit ? plain(crit.title) : ''}
                    </div>
                    <div className="missing-pages">
                      {samples.map((sid) => (
                        <a key={sid} className="chip" href={href(['a', board.audit.id], { p: sid, c: cid })}>
                          {sampleName(sid)}
                        </a>
                      ))}
                    </div>
                    {handoff && <p className="muted">Laissé à un humain : {handoff.humanCheck}</p>}
                  </li>
                );
              })}
            </ul>
            {r.untested > r.missing.length && <p className="muted">… et {r.untested - r.missing.length} autres points.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Restitution ───────────────────────────────────────────────────────────

function Restitution({ board, d }: { board: BoardView; d: Deliverables }) {
  const s = d.scores;
  const template = d.quickWins.filter((w) => w.kind === 'template');
  const onePage = d.quickWins.filter((w) => w.kind === 'one-page');
  const state = d.conformity === 'totale' ? 'Totalement conforme' : d.conformity === 'partielle' ? 'Partiellement conforme' : 'Non conforme';
  return (
    <div className="deliver-inner">
      <div className="tiles-row no-print">
        <Tile label="Taux de conformité" value={percent(s.global.rate, 1)} sub={`${s.global.counts.pass} C · ${s.global.counts.fail} NC · ${s.global.counts.inapplicable} NA`} />
        <Tile label="Taux moyen" value={percent(s.average, 1)} sub={`sur ${s.averagePages} pages`} />
        <Tile label="État de conformité" value={state} sub="100 % totale, 50 % et plus partielle" />
        <Tile label="Quick wins" value={String(d.quickWins.length)} sub={`sur ${d.nonConformities.length} non-conformités`} />
      </div>

      {d.quickWins.length > 0 && (
        <section className="no-print" aria-labelledby="qw-title">
          <h2 id="qw-title" className="deliver-h">
            Quick wins
          </h2>
          <p className="muted" style={{ margin: '0 0 12px' }}>
            Des critères qu’une correction ciblée rend conformes : chacun ajoute environ {d.quickWins[0]!.gain.global.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} point au
            taux global.
          </p>
          {template.length > 0 && (
            <WinGroup
              board={board}
              title="Corriger une fois, gagner partout"
              hint="Même non-conformité sur toutes les pages où le critère s’applique : très probablement un gabarit commun."
              wins={template}
            />
          )}
          {onePage.length > 0 && <WinGroup board={board} title="Une seule page en cause" hint="Le critère n’est non conforme que sur une page." wins={onePage} />}
        </section>
      )}

      <h2 className="deliver-h no-print">Rapport complet</h2>
      <div className="paper">
        <Doc text={d.report} />
      </div>
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="stat">
      <span className="section">{label}</span>
      <b>{value}</b>
      <small className="muted">{sub}</small>
    </div>
  );
}

/** Première phrase d'un commentaire, pour une carte (le rapport garde le texte entier). */
function firstSentence(text: string, max = 220): string {
  const cut = text.search(/[.;:](\s|$)/);
  const s = cut > 40 ? text.slice(0, cut + 1) : text;
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s;
}

function WinGroup({ board, title, hint, wins }: { board: BoardView; title: string; hint: string; wins: Deliverables['quickWins'] }) {
  return (
    <div className="win-group">
      <h3>
        {title} <span className="tag plain">{wins.length}</span>
      </h3>
      <p className="muted">{hint}</p>
      <div className="wins">
        {wins.map((w) => (
          <article key={w.criterionId} className="win">
            <div className="win-head">
              <b className="win-num">{w.number}</b>
              <span>{w.title}</span>
              <span className="tag">+{w.gain.average.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} pt</span>
            </div>
            <p className="muted">
              {w.kind === 'template' ? `${w.failingPages.length} pages : ` : 'Page : '}
              {w.failingPages.map((p) => p.name).join(', ')}
              {w.level && ` · niveau ${w.level}`}
            </p>
            {w.sameElement.length > 0 && (
              <p>
                Même élément partout : <code>{w.sameElement[0]}</code>
                {w.sameElement.length > 1 && ` et ${w.sameElement.length - 1} autre${w.sameElement.length > 2 ? 's' : ''}`}
              </p>
            )}
            {w.failingPages[0]?.comment && <p>{firstSentence(w.failingPages[0].comment)}</p>}
            <a href={href(['a', board.audit.id], { p: w.failingPages[0]?.sampleId, c: w.criterionId })}>Voir sur la planche</a>
          </article>
        ))}
      </div>
    </div>
  );
}

// ── Déclaration ───────────────────────────────────────────────────────────

const EMPTY: DeclarationInfo = { technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] };
type Field = { key: keyof DeclarationInfo; label: string; hint?: string; list?: boolean; type?: string };
const FIELDS: { title: string; fields: Field[] }[] = [
  {
    title: 'Engagement',
    fields: [
      { key: 'organisation', label: 'Organisme', hint: 'Ex. Mairie de La Lande-de-Fronsac' },
      { key: 'service', label: 'Service déclaré', hint: 'Par défaut, le nom de l’audit' },
      { key: 'url', label: 'Adresse du service', type: 'url' },
      { key: 'multiYearPlanUrl', label: 'Schéma pluriannuel (lien)', type: 'url' },
      { key: 'actionPlanUrl', label: 'Plan d’action de l’année (lien)', type: 'url' },
    ],
  },
  { title: 'Résultats', fields: [{ key: 'auditor', label: 'Auteur de l’audit', hint: 'Interne, ou nom du prestataire' }] },
  {
    title: 'Contenus non accessibles',
    fields: [
      { key: 'derogations', label: 'Dérogations pour charge disproportionnée', hint: 'Une par ligne', list: true },
      { key: 'exemptions', label: 'Contenus non soumis à l’obligation', hint: 'Une par ligne', list: true },
    ],
  },
  {
    title: 'Établissement',
    fields: [
      { key: 'establishedOn', label: 'Établie le', hint: 'Par défaut, date du dernier résultat', type: 'date' },
      { key: 'updatedOn', label: 'Mise à jour le', type: 'date' },
      { key: 'technologies', label: 'Technologies utilisées', hint: 'Une par ligne : HTML5, CSS, JavaScript…', list: true },
      { key: 'testEnvironment', label: 'Environnement de test', hint: 'Une combinaison par ligne : Firefox 128 et NVDA 2024.4…', list: true },
      { key: 'extraTools', label: 'Autres outils', hint: 'En plus de ceux que l’audit connaît déjà', list: true },
    ],
  },
  {
    title: 'Contact',
    fields: [
      { key: 'contactEmail', label: 'Adresse e-mail', type: 'email' },
      { key: 'contactFormUrl', label: 'Formulaire de contact (lien)', type: 'url' },
      { key: 'contactPageUrl', label: 'Page de coordonnées (lien)', type: 'url' },
    ],
  },
];

function Declaration({ board, d }: { board: BoardView; d: Deliverables }) {
  const [info, setInfo] = useState<DeclarationInfo>(board.audit.declaration ?? EMPTY);
  const [dirty, setDirty] = useState(false);
  const missing = (d.declaration.match(/\[[^\]]+\]/g) ?? []).length;

  const set = (key: keyof DeclarationInfo, value: string, list?: boolean) => {
    setInfo((prev) => ({ ...prev, [key]: list ? value.split('\n').map((x) => x.trim()).filter(Boolean) : value || undefined }));
    setDirty(true);
  };
  const save = async () => {
    const ok = await attempt(() => api.saveDeclaration(board.audit.id, info), 'Déclaration enregistrée');
    if (ok) setDirty(false);
  };

  return (
    <div className="declare">
      <form
        className="declare-form no-print"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="muted" style={{ margin: 0 }}>
          L’état de conformité, les taux, les non-conformités, les outils et les pages viennent de l’audit. Le reste est à compléter
          {missing ? ` : ${missing} champ${missing > 1 ? 's' : ''} entre crochets dans l’aperçu.` : '.'}
        </p>
        {FIELDS.map((g) => (
          <fieldset key={g.title}>
            <legend>{g.title}</legend>
            {g.fields.map((f) => {
              const v = info[f.key];
              return (
                <label key={f.key} className="field">
                  <span>{f.label}</span>
                  {f.list ? (
                    <textarea rows={3} value={(v as string[] | undefined)?.join('\n') ?? ''} onChange={(e) => set(f.key, e.target.value, true)} placeholder={f.hint} />
                  ) : (
                    <input type={f.type ?? 'text'} value={(v as string | undefined) ?? ''} onChange={(e) => set(f.key, e.target.value)} placeholder={f.hint} />
                  )}
                </label>
              );
            })}
          </fieldset>
        ))}
        <div className="declare-save">
          <button type="submit" className="btn primary" disabled={!dirty}>
            {dirty ? 'Enregistrer et mettre à jour l’aperçu' : 'Enregistré'}
          </button>
        </div>
      </form>
      <div className="paper">
        <Doc text={d.declaration} />
      </div>
    </div>
  );
}
