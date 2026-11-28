import { useEffect, useRef, useState } from 'react';
import { api, subscribe, type AuditSummary, type PageType, type ReferentialInfo } from '../api.ts';
import { Mini, Progress, Shell, attempt, headline } from '../components/common.tsx';
import { href, relativeTime } from '../lib.ts';

export function AuditsView() {
  const [audits, setAudits] = useState<AuditSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const load = () =>
      api.audits().then(
        (a) => {
          setAudits(a);
          setError(null);
        },
        (e: Error) => setError(e.message),
      );
    void load();
    return subscribe(() => void load());
  }, []);

  const pending = audits?.reduce((n, a) => n + a.pending, 0) ?? 0;
  const handoffs = audits?.reduce((n, a) => n + a.handoffs, 0) ?? 0;

  return (
    <Shell
      actions={
        <a className="btn ghost" href="#/outils">
          Outils manquants
        </a>
      }
    >
      <main className="home">
        <div className="home-inner">
          <header className="home-head">
            <div>
              <h1>Audits</h1>
              {audits && (
                <p>
                  {audits.length} audit{audits.length > 1 ? 's' : ''} · {pending} proposition{pending > 1 ? 's' : ''} à revoir
                  {handoffs ? ` · ${handoffs} vérification${handoffs > 1 ? 's' : ''} laissée${handoffs > 1 ? 's' : ''} à un humain` : ''}
                </p>
              )}
            </div>
            <span className="spacer" />
            <button className="btn primary" type="button" onClick={() => dialog.current?.showModal()}>
              Nouvel audit
            </button>
          </header>

          {error && (
            <div className="empty">
              <h2>L’API ne répond pas</h2>
              <p>{error}</p>
              <p>
                Lance <code>npm run dev</code> à la racine du dépôt : il démarre l’API et l’interface ensemble.
              </p>
            </div>
          )}

          {audits && (
            <div className="tiles">
              {audits.map((a) => (
                <AuditTile key={a.id} audit={a} />
              ))}
              <button type="button" className="tile new" onClick={() => dialog.current?.showModal()}>
                + Nouvel audit
              </button>
            </div>
          )}
          {!audits && !error && <div className="loading">Chargement…</div>}
        </div>
      </main>
      <NewAuditDialog ref={dialog} />
    </Shell>
  );
}

function AuditTile({ audit }: { audit: AuditSummary }) {
  const h = headline(audit.scores);
  const { evaluated, total } = audit.scores.progress;
  const thumbs = audit.previews;
  const slots = audit.referential.id === 'rgesn' ? 1 : 3;
  return (
    <a className="tile" href={href(['a', audit.id])}>
      <div className={`thumbs ${slots === 1 ? 'one' : ''}`}>
        {Array.from({ length: slots }, (_, i) => (
          <Mini key={i} auditId={audit.id} captureId={thumbs[i]?.captureId} />
        ))}
      </div>
      <div className="tile-body">
        <span className="ref">
          <span>
            {audit.referential.id.toUpperCase()} {audit.referential.version}
          </span>
          <span>{relativeTime(audit.updatedAt)}</span>
        </span>
        <h2>{audit.name}</h2>
        <div className="score">
          <b>{h.value}</b>
          <small>{h.sub}</small>
        </div>
        <Progress value={evaluated} total={total} />
        <div className="score">
          <small>
            {audit.sample} élément{audit.sample > 1 ? 's' : ''} · {total ? Math.round((evaluated / total) * 100) : 0} % évalué
          </small>
          {audit.pending ? <span className="tag">{audit.pending} à revoir</span> : <span className="tag ok">À jour</span>}
        </div>
      </div>
    </a>
  );
}

function NewAuditDialog({ ref }: { ref: React.RefObject<HTMLDialogElement | null> }) {
  const [refs, setRefs] = useState<ReferentialInfo[]>([]);
  const [guide, setGuide] = useState<{ type: PageType; label: string }[]>([]);
  const [name, setName] = useState('');
  const [referential, setReferential] = useState('rgaa');
  const [level, setLevel] = useState('AA');
  /** Par type de page attendu : son URL, ou « n'existe pas sur ce site ». */
  const [expected, setExpected] = useState<Record<string, { url: string; absent: boolean }>>({});
  const [pages, setPages] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.referentials().then(setRefs, () => undefined);
    void api.sampleGuide().then((g) => setGuide(g.expected), () => undefined);
  }, []);

  const chosen = refs.find((r) => r.id === referential);
  const scope = chosen?.defaultScope ?? 'page';
  const hasLevel = referential !== 'rgesn';
  const guided = referential === 'rgaa';
  const row = (t: PageType) => expected[t] ?? { url: '', absent: false };
  const setRow = (t: PageType, patch: Partial<{ url: string; absent: boolean }>) => setExpected((e) => ({ ...e, [t]: { ...row(t), ...patch } }));
  const missing = guided ? guide.filter((g) => !row(g.type).url.trim() && !row(g.type).absent) : [];

  /** Une ligne par page : « Nom | URL », ou juste l'URL. */
  function parsePages(pageType?: PageType) {
    return pages
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const [a, b] = line.split('|').map((x) => x.trim());
        const item = b ? { name: a!, url: b } : /^https?:\/\//.test(a!) ? { name: new URL(a!).pathname.replace(/\/$/, '') || 'Accueil', url: a } : { name: a! };
        return { ...item, pageType };
      });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const guidedPages = guided
      ? guide.filter((g) => row(g.type).url.trim()).map((g) => ({ name: g.label, url: row(g.type).url.trim(), pageType: g.type }))
      : [];
    const audit = await attempt(() =>
      api.createAudit({
        name,
        referential: referential as never,
        targetLevel: hasLevel ? (level as never) : undefined,
        sample: scope === 'service' ? parsePages().filter((p) => p.url) : [...guidedPages, ...parsePages(guided ? 'representative' : undefined)],
        absentPageTypes: guided ? guide.filter((g) => row(g.type).absent).map((g) => g.type) : undefined,
      }),
    );
    setBusy(false);
    if (audit) {
      ref.current?.close();
      location.hash = href(['a', audit.id]);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby="new-title" className="wide">
      <form className="dialog-body" onSubmit={submit}>
        <h2 id="new-title">Nouvel audit</h2>
        <label className="field">
          <span>Nom</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Site de la mairie" required autoFocus />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: hasLevel ? '1fr 110px' : '1fr', gap: 10 }}>
          <label className="field">
            <span>Référentiel</span>
            <select value={referential} onChange={(e) => setReferential(e.target.value)}>
              {(refs.length ? refs : [{ id: 'rgaa', name: 'RGAA', version: '', shortName: 'RGAA' } as ReferentialInfo]).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.shortName} {r.version}
                </option>
              ))}
            </select>
          </label>
          {hasLevel && (
            <label className="field">
              <span>Niveau visé</span>
              <select value={level} onChange={(e) => setLevel(e.target.value)}>
                <option>A</option>
                <option>AA</option>
                <option>AAA</option>
              </select>
            </label>
          )}
        </div>
        {scope === 'service' ? (
          <label className="field">
            <span>Écrans à mesurer, un par ligne</span>
            <small className="muted" style={{ fontWeight: 400 }}>
              Le {chosen?.shortName} se juge sur le service entier. Les écrans représentatifs des fonctionnalités principales servent aux mesures « par écran » (poids,
              requêtes, polices…). Tu pourras en ajouter plus tard.
            </small>
            <textarea
              rows={4}
              value={pages}
              onChange={(e) => setPages(e.target.value)}
              placeholder={'Accueil | https://exemple.fr/\nListe des actualités | https://exemple.fr/actualites\nhttps://exemple.fr/contact'}
            />
          </label>
        ) : (
          <>
            {guided && guide.length > 0 && (
              <fieldset className="sample-guide">
                <legend>Pages attendues par la méthode RGAA</legend>
                <p className="muted">Quand elles existent sur le site, elles font partie de l’échantillon. Indique leur adresse, ou qu’elles n’existent pas.</p>
                {guide.map((g) => (
                  <div key={g.type} className="guide-row">
                    <label htmlFor={`g-${g.type}`}>{g.label}</label>
                    <input
                      id={`g-${g.type}`}
                      type="url"
                      value={row(g.type).url}
                      disabled={row(g.type).absent}
                      onChange={(e) => setRow(g.type, { url: e.target.value })}
                      placeholder="https://…"
                    />
                    <label className="absent">
                      <input type="checkbox" checked={row(g.type).absent} onChange={(e) => setRow(g.type, { absent: e.target.checked, url: '' })} />
                      n’existe pas
                    </label>
                  </div>
                ))}
              </fieldset>
            )}
            <label className="field">
              <span>{guided ? 'Autres pages, une par ligne' : scope === 'screen' ? 'Écrans de l’échantillon, un par ligne' : 'Pages de l’échantillon, une par ligne'}</span>
              {guided && (
                <small className="muted" style={{ fontWeight: 400 }}>
                  Selon la grille officielle : une page par type de service (rubriques principales, recherche), toutes les pages d’un processus (formulaire en plusieurs
                  étapes), des pages d’aspect ou de contenu différent (tableaux, médias, formulaires), au moins un document téléchargeable par service, et des pages tirées au
                  hasard pour au moins 10 % de l’échantillon.
                </small>
              )}
              <textarea
                rows={4}
                value={pages}
                onChange={(e) => setPages(e.target.value)}
                placeholder={'École | https://exemple.fr/ecole\nDemande d’acte, étape 1 | https://exemple.fr/demarche/1\nhttps://exemple.fr/actualites'}
              />
            </label>
            {missing.length > 0 && (
              <p className="muted" role="status" style={{ margin: 0 }}>
                Sans réponse : {missing.map((m) => m.label).join(', ')}. Tu pourras les ajouter plus tard, mais les livrables le signaleront.
              </p>
            )}
          </>
        )}
        <div className="dialog-actions">
          <button className="btn ghost" type="button" onClick={() => ref.current?.close()}>
            Annuler
          </button>
          <button className="btn primary" type="submit" disabled={busy || !name.trim()}>
            Créer
          </button>
        </div>
      </form>
    </dialog>
  );
}
