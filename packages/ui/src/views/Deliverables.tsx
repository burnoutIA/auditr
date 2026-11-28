import { useEffect, useState } from 'react';
import { api, type BoardView, type DeclarationInfo, type Deliverables, type RgesnDeliverables, type WcagDeliverables } from '../api.ts';
import { Doc, plain } from '../components/Md.tsx';
import { attempt } from '../components/common.tsx';
import { href, percent, setParams, useRoute } from '../lib.ts';

type Tab = 'restitution' | 'declaration';

/** Livrables d'un audit finalisé : restitution (quick wins) et déclaration d'accessibilité. */
export function DeliverablesView({ board }: { board: BoardView }) {
  const { params } = useRoute();
  const tab: Tab = params.get('doc') === 'declaration' ? 'declaration' : 'restitution';
  const [d, setD] = useState<Deliverables | RgesnDeliverables | WcagDeliverables | null>(null);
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
  if (d.scores.method === 'rgesn') return <RgesnView board={board} d={d as RgesnDeliverables} tab={tab} />;
  if (d.scores.method === 'wcag-em') return <WcagView board={board} d={d as WcagDeliverables} tab={tab} />;
  const dc = d as Deliverables;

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
        <button
          type="button"
          className="btn"
          title="Nouvel audit sur le même échantillon, pour mesurer les corrections"
          onClick={async () => {
            const a = await attempt(() => api.counterAudit(board.audit.id), 'Contre-audit créé');
            if (a) location.hash = href(['a', a.id]);
          }}
        >
          Contre-audit
        </button>
        {board.referential.id === 'rgaa' && board.referential.version === '4.1.2' && (
          <a className="btn" href={`/api/audits/${board.audit.id}/deliverables/grille.ods`} download title="Modèle officiel de la DINUM, rempli avec les résultats">
            Grille d’audit officielle (ODS)
          </a>
        )}
        <a className="btn" href={api.deliverableUrl(board.audit.id, tab === 'restitution' ? 'rapport' : 'declaration')} download>
          Télécharger (Markdown)
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          Imprimer ou PDF
        </button>
      </div>
      {tab === 'restitution' ? <Restitution board={board} d={dc} /> : <Declaration board={board} text={dc.declaration} fields={FIELDS} />}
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
            Le rapport de restitution et la déclaration {board.referential.id === 'rgesn' ? 'd’écoconception' : 'd’accessibilité'} sont produits quand tout est évalué et revu : chaque critère a un statut validé sur chaque page, et aucune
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

/** Contre-audit : ce qui a changé depuis l'audit d'origine. */
function EvolutionView({ d }: { d: Deliverables }) {
  const e = d.evolution!;
  const date = new Date(e.previous.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  const list = (items: { number: string; title: string }[]) =>
    items.length ? (
      <ul className="evo-list">
        {items.map((x) => (
          <li key={x.number}>
            <b className="win-num">{x.number}</b> {x.title}
          </li>
        ))}
      </ul>
    ) : (
      <p className="muted">Aucun.</p>
    );
  return (
    <section className="no-print" aria-labelledby="evo-title">
      <h2 id="evo-title" className="deliver-h">
        Évolution depuis l’audit du {date}
      </h2>
      <div className="tiles-row">
        <Tile label="Taux global" value={`${percent(e.previous.rate, 1)} → ${percent(d.scores.global.rate, 1)}`} sub={e.previous.name} />
        <Tile label="Taux moyen" value={`${percent(e.previous.average, 1)} → ${percent(d.scores.average, 1)}`} sub="moyenne par page" />
        <Tile label="Corrigées" value={String(e.fixed.length)} sub="non-conformités levées" />
        <Tile label="Nouvelles" value={String(e.regressed.length)} sub="non-conformités apparues" />
      </div>
      <div className="evo-cols">
        <div>
          <h3>Corrigées</h3>
          {list(e.fixed)}
        </div>
        <div>
          <h3>Nouvelles</h3>
          {list(e.regressed)}
        </div>
        <div>
          <h3>Toujours présentes</h3>
          {list(e.remaining)}
        </div>
      </div>
    </section>
  );
}

/** Échantillon incomplet, non-conformités sans recommandation : à régler avant d'envoyer. */
function Warnings({ board, d }: { board: BoardView; d: Deliverables }) {
  const markAbsent = (type: string) =>
    attempt(() => api.setAbsentPageTypes(board.audit.id, [...board.audit.absentPageTypes, type as never]), 'Noté : cette page n’existe pas sur le site');
  const assign = (sampleId: string, type: string) =>
    attempt(() => api.updateSample(board.audit.id, sampleId, { pageType: type as never }), 'Rôle de la page enregistré');
  const untyped = board.audit.sample.filter((s) => !s.pageType);
  if (!d.sampleGaps.length && !d.withoutRecommendation.length) return null;
  return (
    <div className="warnings no-print">
      {d.sampleGaps.length > 0 && (
        <div className="warning" role="note">
          <b>Pages attendues non renseignées.</b> Quand ces pages existent sur le site, la méthode RGAA demande de les inclure dans l’échantillon ; si elles n’existent pas, l’échantillon est complet sans elles. Pour chacune, indique laquelle des pages auditées c’est, ou qu’elle n’existe pas :
          <ul>
            {d.sampleGaps.map((g) => (
              <li key={g.type}>
                <b>{g.label}</b>{' '}
                {untyped.length > 0 && (
                  <select
                    aria-label={`Page de l’échantillon qui est : ${g.label}`}
                    value=""
                    onChange={(e) => e.target.value && assign(e.target.value, g.type)}
                  >
                    <option value="">c’est la page…</option>
                    {untyped.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}{' '}
                <button type="button" className="btn ghost small" onClick={() => markAbsent(g.type)}>
                  n’existe pas sur ce site
                </button>
              </li>
            ))}
          </ul>
          <span className="muted">
            Une page qui existe mais n’a pas été auditée rend l’échantillon incomplet : ajoute-la depuis la planche (« + Ajouter », avec son rôle). Ce n’est pas une non-conformité
            du site ; seule l’absence de déclaration d’accessibilité est un manquement, à la loi plutôt qu’au RGAA.
          </span>
        </div>
      )}
      {d.withoutRecommendation.length > 0 && (
        <div className="warning" role="note">
          <b>{d.withoutRecommendation.length} non-conformité{d.withoutRecommendation.length > 1 ? 's' : ''} sans recommandation</b> (
          {d.withoutRecommendation.slice(0, 12).join(', ')}
          {d.withoutRecommendation.length > 12 ? '…' : ''}) : le rapport ne reprend pour elles que le constat brut. Documente-les depuis la planche (« Documenter la non-conformité »), ou
          demande à l’agent de le faire.
        </div>
      )}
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
      <Warnings board={board} d={d} />
      {d.evolution && <EvolutionView d={d} />}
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

function Declaration({ board, text, fields, intro }: { board: BoardView; text: string; fields: typeof FIELDS; intro?: string }) {
  const [info, setInfo] = useState<DeclarationInfo>(board.audit.declaration ?? EMPTY);
  const [dirty, setDirty] = useState(false);
  const missing = (text.match(/\[[^\]]+\]/g) ?? []).length;

  const set = (key: keyof DeclarationInfo, value: string, list?: boolean, percent?: boolean) => {
    const v = list ? value.split('\n').map((x) => x.trim()).filter(Boolean) : percent ? (value === '' ? undefined : Number(value) / 100) : value || undefined;
    setInfo((prev) => ({ ...prev, [key]: v }));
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
          {intro ?? 'L’état de conformité, les taux, les non-conformités, les outils et les pages viennent de l’audit.'} Le reste est à compléter
          {missing ? ` : ${missing} champ${missing > 1 ? 's' : ''} entre crochets dans l’aperçu.` : '.'}
        </p>
        {fields.map((g) => (
          <fieldset key={g.title}>
            <legend>{g.title}</legend>
            {g.fields.map((f) => {
              const v = info[f.key];
              return (
                <label key={f.key} className="field">
                  <span>{f.label}</span>
                  {f.list ? (
                    <textarea rows={3} value={(v as string[] | undefined)?.join('\n') ?? ''} onChange={(e) => set(f.key, e.target.value, true)} placeholder={f.hint} />
                  ) : f.type === 'percent' ? (
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={v == null ? '' : Math.round((v as number) * 100)}
                      onChange={(e) => set(f.key, e.target.value, false, true)}
                      placeholder={f.hint}
                    />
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
        <Doc text={text} />
      </div>
    </div>
  );
}

// ── RGESN : restitution et déclaration d'écoconception (modèle Arcep) ─────

const RGESN_FIELDS: typeof FIELDS = [
  {
    title: 'Service',
    fields: [
      { key: 'service', label: 'Nom du service évalué', hint: 'Par défaut, le nom de l’audit' },
      { key: 'organisation', label: 'Organisme', hint: 'Ex. Mairie de La Lande-de-Fronsac' },
    ],
  },
  {
    title: 'Évaluation',
    fields: [
      { key: 'auditor', label: 'Entité qui procède à l’évaluation', hint: 'Interne, ou nom du prestataire' },
      { key: 'evaluationLead', label: 'Nom du responsable de cette évaluation' },
      { key: 'establishedOn', label: 'Date de l’évaluation', hint: 'Par défaut, date du dernier résultat', type: 'date' },
    ],
  },
  {
    title: 'Objectifs',
    fields: [
      { key: 'targetScore', label: 'Score d’avancement visé (%)', type: 'percent' },
      { key: 'targetDate', label: 'À atteindre le', hint: 'Le modèle propose deux ans', type: 'date' },
      { key: 'reviewEvery', label: 'Revues et audits réalisés tous les', hint: 'Ex. 12 mois' },
    ],
  },
];

function RgesnView({ board, d, tab }: { board: BoardView; d: RgesnDeliverables; tab: Tab }) {
  const s = d.scores;
  const n = (k: string) => d.lines.filter((l) => l.kind === k).length;
  return (
    <div className="deliver">
      <div className="deliver-bar no-print">
        <nav className="seg" aria-label="Livrable">
          <button type="button" aria-pressed={tab === 'restitution'} onClick={() => setParams({ doc: undefined })}>
            Restitution
          </button>
          <button type="button" aria-pressed={tab === 'declaration'} onClick={() => setParams({ doc: 'declaration' })}>
            Déclaration d’écoconception
          </button>
        </nav>
        <span className="spacer" />
        {board.referential.version === '2024' && (
          <a
            className="btn"
            href={`/api/audits/${board.audit.id}/deliverables/declaration-ecoconception.xlsx`}
            download
            title="Tableur officiel de l’Arcep, rempli : le PDF à publier s’exporte depuis ce tableur"
          >
            Tableur officiel Arcep (xlsx)
          </a>
        )}
        <a className="btn" href={api.deliverableUrl(board.audit.id, tab === 'restitution' ? 'rapport' : 'declaration')} download>
          Télécharger (Markdown)
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          Imprimer ou PDF
        </button>
      </div>
      {tab === 'restitution' ? (
        <div className="deliver-inner">
          <div className="tiles-row no-print">
            <Tile label="Score d’avancement" value={percent(s.score, 1)} sub={`${s.numerator.toLocaleString('fr-FR')} sur ${s.denominator.toLocaleString('fr-FR')} points pondérés`} />
            <Tile label="Critères" value={`${n('pass')} validés`} sub={`${n('partial')} en cours · ${n('fail')} non validés · ${n('inapplicable')} NA`} />
            <Tile label="Actions" value={String(d.actions.length)} sub="non-conformités documentées" />
          </div>
          <section className="no-print" aria-labelledby="themes-title">
            <h2 id="themes-title" className="deliver-h">
              Score par thématique
            </h2>
            <ul className="theme-bars">
              {s.byTheme.map((t) => (
                <li key={t.themeId}>
                  <span>
                    {t.themeId}. {t.title}
                  </span>
                  <span className="theme-bar" aria-hidden="true">
                    <i style={{ width: `${Math.round((t.score ?? 0) * 100)}%` }} />
                  </span>
                  <b>{t.score == null ? 'NA' : percent(t.score)}</b>
                </li>
              ))}
            </ul>
          </section>
          <h2 className="deliver-h no-print">Rapport complet</h2>
          <div className="paper">
            <Doc text={d.report} />
          </div>
        </div>
      ) : (
        <Declaration
          board={board}
          text={d.declaration}
          fields={RGESN_FIELDS}
          intro="Le score, les statuts et textes des critères, les écrans mesurés et le plan d’avancement viennent de l’audit."
        />
      )}
    </div>
  );
}

// ── WCAG : méthode WCAG-EM et outil officiel du W3C ───────────────────────

const WCAG_FIELDS: typeof FIELDS = [
  {
    title: '1. Périmètre',
    fields: [
      { key: 'service', label: 'Nom du site', hint: 'Par défaut, le nom de l’audit' },
      { key: 'url', label: 'Adresse du site', type: 'url' },
      { key: 'scopeDescription', label: 'Périmètre évalué', hint: 'Ce qui est inclus ou exclu (sous-domaines, espace connecté…)' },
      { key: 'testEnvironment', label: 'Base de compatibilité avec les technologies d’assistance', hint: 'Une combinaison par ligne : Firefox 128 et NVDA 2024.4…', list: true },
    ],
  },
  {
    title: '2. Exploration',
    fields: [
      { key: 'essentialFunctionality', label: 'Fonctionnalités essentielles', hint: 'Ex. prendre rendez-vous, payer la cantine' },
      { key: 'pageTypeVariety', label: 'Variété des types de pages', hint: 'Ex. accueil, listes, fiches, formulaires' },
      { key: 'technologies', label: 'Technologies sur lesquelles repose le site', hint: 'Une par ligne : HTML, CSS, JavaScript…', list: true },
    ],
  },
  {
    title: '5. Rapport',
    fields: [
      { key: 'organisation', label: 'Commanditaire' },
      { key: 'auditor', label: 'Évaluateur', hint: 'Interne, ou nom du prestataire' },
      { key: 'establishedOn', label: 'Date de l’évaluation', hint: 'Par défaut, date du dernier résultat', type: 'date' },
      { key: 'summary', label: 'Synthèse', hint: 'Quelques phrases pour le commanditaire' },
      { key: 'extraTools', label: 'Autres outils', hint: 'En plus de ceux que l’audit connaît déjà', list: true },
    ],
  },
];

function WcagView({ board, d, tab }: { board: BoardView; d: WcagDeliverables; tab: Tab }) {
  const s = d.scores;
  const c = s.counts;
  const n = (o: string) => d.lines.filter((l) => l.outcome === o).length;
  return (
    <div className="deliver">
      <div className="deliver-bar no-print">
        <nav className="seg" aria-label="Livrable">
          <button type="button" aria-pressed={tab === 'restitution'} onClick={() => setParams({ doc: undefined })}>
            Rapport
          </button>
          <button type="button" aria-pressed={tab === 'declaration'} onClick={() => setParams({ doc: 'declaration' })}>
            Informations WCAG-EM
          </button>
        </nav>
        <span className="spacer" />
        <a
          className="btn"
          href={api.wcagEmUrl(board.audit.id)}
          download
          title="À ouvrir dans le WCAG-EM Report Tool du W3C (« Ouvrir une évaluation ») pour relire, compléter et publier le rapport"
        >
          Évaluation pour l’outil du W3C (JSON)
        </a>
        <a className="btn" href={api.deliverableUrl(board.audit.id, 'rapport')} download>
          Télécharger (Markdown)
        </a>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          Imprimer ou PDF
        </button>
      </div>
      {tab === 'restitution' ? (
        <div className="deliver-inner">
          <WcagWarnings board={board} d={d} />
          <div className="tiles-row no-print">
            <Tile
              label={`Conformité ${s.targetLevel}`}
              value={s.conformant ? 'Conforme' : 'Non conforme'}
              sub={s.conformant ? 'sur l’échantillon évalué' : `${s.failing.length} critère${s.failing.length > 1 ? 's' : ''} en défaut`}
            />
            <Tile label="Critères de succès" value={`${n('passed')} satisfaits`} sub={`${c.fail} non satisfaits · ${c.partial} indéterminés · ${c.inapplicable} NA`} />
            <Tile label="Échantillon" value={`${d.structuredSample.length + d.randomSample.length} pages`} sub={`${d.structuredSample.length} structurées · ${d.randomSample.length} au hasard`} />
          </div>
          <p className="muted no-print" style={{ margin: '0 0 16px' }}>
            Le fichier JSON s’ouvre dans le{' '}
            <a className="u" href="https://www.w3.org/WAI/eval/report-tool/" target="_blank" rel="noreferrer">
              WCAG-EM Report Tool du W3C
            </a>{' '}
            (« Ouvrir une évaluation ») : périmètre, échantillon et résultats par page y sont repris pour relecture et publication.
          </p>
          <h2 className="deliver-h no-print">Rapport complet</h2>
          <div className="paper">
            <Doc text={d.report} />
          </div>
        </div>
      ) : (
        <Declaration
          board={board}
          text={d.report}
          fields={WCAG_FIELDS}
          intro="Les résultats, l’échantillon et les outils viennent de l’audit ; WCAG-EM demande aussi le périmètre, l’exploration du site et qui a commandé et mené l’évaluation."
        />
      )}
    </div>
  );
}

/** WCAG-EM demande un échantillon aléatoire (étape 3.e) : proposer d'en désigner un parmi les pages. */
function WcagWarnings({ board, d }: { board: BoardView; d: WcagDeliverables }) {
  if (d.randomSample.length || board.audit.sample.length < 2) return null;
  const mark = (sampleId: string) => attempt(() => api.updateSample(board.audit.id, sampleId, { pageType: 'random' }), 'Page rangée dans l’échantillon aléatoire');
  return (
    <div className="warnings no-print">
      <div className="warning" role="note">
        <b>Aucune page tirée au hasard.</b> WCAG-EM demande un échantillon aléatoire, à comparer à l’échantillon structuré. Si une des pages auditées a été tirée au hasard,
        indique-la :{' '}
        <select aria-label="Page de l’échantillon tirée au hasard" value="" onChange={(e) => e.target.value && mark(e.target.value)}>
          <option value="">c’est la page…</option>
          {board.audit.sample.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
