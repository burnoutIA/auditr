import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type BoardView, type Capture, type Evidence, type Screen, type Sobriety } from '../api.ts';
import { ScanButton } from '../components/AuditChrome.tsx';
import { CaptureImage, type Mark } from '../components/CaptureImage.tsx';
import { Mini, attempt } from '../components/common.tsx';
import { bytes, latestCapture, relativeTime, setParams } from '../lib.ts';

/**
 * RGESN : les critères se jugent sur le service entier. Les écrans mesurés ne
 * portent pas de résultat ; ils fournissent captures et mesures, que les
 * résultats du service citent en preuve.
 */

export function serviceOf(board: BoardView) {
  return board.audit.sample.find((s) => s.kind === 'service');
}

/** Types de ressources du navigateur, dans l'ordre où on les montre. */
const RESOURCE_TYPES: [string, string][] = [
  ['document', 'HTML'],
  ['script', 'JavaScript'],
  ['stylesheet', 'CSS'],
  ['image', 'Images'],
  ['font', 'Polices'],
  ['media', 'Audio, vidéo'],
  ['fetch', 'Requêtes fetch'],
  ['xhr', 'Requêtes XHR'],
  ['other', 'Autres'],
];

// ── Bandeau des écrans mesurés ─────────────────────────────────────────────

export function ScreenStrip({ board, screenId }: { board: BoardView; screenId?: string }) {
  const service = serviceOf(board);
  const addDialog = useRef<HTMLDialogElement>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  const [removing, setRemoving] = useState<Screen | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  if (!service) return null;

  return (
    <div className="strip">
      <ul className="strip-list" aria-label="Écrans mesurés">
        {service.screens.map((e) => {
          const cap = latestCapture(board, service.id, e.id);
          return (
            <li key={e.id} className="frame-item">
              <button
                type="button"
                className="frame-remove"
                aria-label={`Retirer l’écran ${e.name}`}
                title="Retirer l’écran"
                onClick={() => {
                  setRemoving(e);
                  removeDialog.current?.showModal();
                }}
              >
                <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                  <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
              <button type="button" className="frame" aria-current={e.id === screenId} onClick={() => setParams({ e: e.id })} title={e.url}>
                <Mini auditId={board.audit.id} captureId={cap?.id} />
                <span>{e.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="frame add" onClick={() => addDialog.current?.showModal()}>
        <div className="mini" aria-hidden="true">
          +
        </div>
        <span>Ajouter un écran</span>
      </button>

      <dialog ref={removeDialog} aria-labelledby="remove-screen-title" onClose={() => setRemoving(null)}>
        <div className="dialog-body">
          <h2 id="remove-screen-title">Retirer l’écran</h2>
          {removing && (
            <>
              <p>
                Retirer « {removing.name} » et ses mesures ? Les captures déjà citées en preuve sont gardées. C’est définitif.
              </p>
              <div className="dialog-actions">
                <button className="btn ghost" type="button" onClick={() => removeDialog.current?.close()}>
                  Annuler
                </button>
                <button
                  className="btn danger"
                  type="button"
                  autoFocus
                  onClick={async () => {
                    const id = removing.id;
                    const ok = await attempt(async () => (await api.removeScreen(board.audit.id, id), true), 'Écran retiré');
                    if (ok) {
                      removeDialog.current?.close();
                      if (id === screenId) setParams({ e: undefined });
                    }
                  }}
                >
                  Retirer
                </button>
              </div>
            </>
          )}
        </div>
      </dialog>

      <dialog ref={addDialog} aria-labelledby="add-screen-title">
        <form
          className="dialog-body"
          onSubmit={async (ev) => {
            ev.preventDefault();
            const screen = await attempt(
              () => api.addScreen(board.audit.id, { name: name.trim(), url: url.trim(), description: description.trim() || undefined }),
              'Écran ajouté',
            );
            if (screen) {
              addDialog.current?.close();
              setName('');
              setUrl('');
              setDescription('');
              setParams({ e: screen.id });
            }
          }}
        >
          <h2 id="add-screen-title">Ajouter un écran à mesurer</h2>
          <p className="muted" style={{ margin: 0 }}>
            Le RGESN n’impose pas d’échantillon : choisis les écrans représentatifs des fonctionnalités principales (accueil, liste, fiche, formulaire…). Ils seront
            listés dans la déclaration.
          </p>
          <label className="field">
            <span>Nom</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Liste des actualités" required autoFocus />
          </label>
          <label className="field">
            <span>URL</span>
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://exemple.fr/actualites" required />
          </label>
          <label className="field">
            <span>Pourquoi cet écran (facultatif)</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Écran le plus consulté" />
          </label>
          <div className="dialog-actions">
            <button className="btn ghost" type="button" onClick={() => addDialog.current?.close()}>
              Annuler
            </button>
            <button className="btn primary" type="submit" disabled={!name.trim() || !url.trim()}>
              Ajouter
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

// ── Un écran : mesures, comparaison, capture ───────────────────────────────

export function ScreenView({ board, screenId, criterionId, focus }: { board: BoardView; screenId?: string; criterionId?: string; focus: Evidence | null }) {
  const service = serviceOf(board);
  const screen = service?.screens.find((e) => e.id === screenId);
  const capture = service && screen ? latestCapture(board, service.id, screen.id) : undefined;
  const focusRef = useRef<HTMLDivElement>(null);
  // Élément de l'inventaire montré sur la capture (image trop définie, média…).
  const [spot, setSpot] = useState<{ box: NonNullable<Evidence['box']>; label: string } | null>(null);
  const spotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    focusRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focus]);
  useEffect(() => {
    spotRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [spot]);
  useEffect(() => setSpot(null), [screenId]);

  // Preuves du critère choisi qui visent cette capture.
  const marks = useMemo((): Mark[] => {
    if (!capture || !criterionId || !service) return [];
    const items = [
      ...board.audit.results.filter((r) => r.criterionId === criterionId && r.sampleId === service.id && r.review.state !== 'rejected' && r.review.state !== 'superseded'),
      ...board.audit.findings.filter((f) => f.criterionIds.includes(criterionId)),
      ...board.audit.handoffs.filter((h) => h.criterionId === criterionId && !h.closed),
    ];
    const out: Mark[] = [];
    for (const it of items) for (const e of it.evidence) if (e.captureId === capture.id && e.box) out.push({ box: e.box, label: e.label ?? e.value });
    return out;
  }, [board, service, criterionId, capture]);

  if (!service) return null;

  if (!service.screens.length) {
    return (
      <div className="no-capture">
        <h2>{service.name}</h2>
        <p>
          Le RGESN se juge sur le service entier : les critères s’évaluent dans le panneau de droite. Pour les critères mesurables (poids et requêtes par écran, polices,
          images, cache…), ajoute les écrans représentatifs du service avec le bouton « + » ci-dessus. Leurs mesures serviront de preuves.
        </p>
      </div>
    );
  }

  if (!screen) return null;

  if (!capture) {
    return (
      <div className="no-capture">
        <h2>{screen.name}</h2>
        <p>
          Pas encore de mesure pour <a href={screen.url}>{screen.url}</a>. La mesure charge l’écran dans Chromium, relève le poids et les requêtes par type de
          ressource, et prend une capture.
        </p>
        <ScanButton auditId={board.audit.id} screenIds={[screen.id]} label="Mesurer cet écran" />
      </div>
    );
  }

  return (
    <>
      <div className="page-meta">
        <a href={capture.finalUrl ?? capture.url} target="_blank" rel="noreferrer">
          {capture.title || capture.finalUrl || capture.url}
        </a>
        <span>· mesuré {relativeTime(capture.takenAt)}</span>
        {capture.hiddenOverlays.length > 0 && (
          <span className="tag plain" title={`${capture.hiddenOverlays.join(', ')} : masqué pour la capture seulement, toujours mesuré.`}>
            Bandeau cookies masqué sur la capture
          </span>
        )}
        <span className="spacer" />
        <ScanButton auditId={board.audit.id} screenIds={[screen.id]} label="Mesurer à nouveau" />
      </div>
      <Measures capture={capture} />
      {capture.sobriety && <SobrietyPanel inv={capture.sobriety} onSpot={setSpot} />}
      <Comparison board={board} serviceId={service.id} screens={service.screens} current={screen.id} />
      <CaptureImage auditId={board.audit.id} capture={capture}>
        {(pos) => (
          <>
            {marks.map((m, i) => (
              <div key={i} className="hl" style={pos(m.box)}>
                {i === 0 && <span className="hl-label">{m.label}</span>}
              </div>
            ))}
            {spot && (
              <div ref={spotRef} className="hl" style={{ ...pos(spot.box), borderStyle: 'solid', borderWidth: 3 }}>
                <span className="hl-label">{spot.label}</span>
              </div>
            )}
            {focus?.box && focus.captureId === capture.id && (
              <div ref={focusRef} className="hl" style={{ ...pos(focus.box), borderStyle: 'solid', borderWidth: 3 }}>
                <span className="hl-label">{focus.value}</span>
              </div>
            )}
          </>
        )}
      </CaptureImage>
    </>
  );
}

/** Mesures brutes de l'écran : chiffres clés, puis le détail par type de ressource. */
function Measures({ capture }: { capture: Capture }) {
  const m = capture.metrics;
  const rows = RESOURCE_TYPES.filter(([k]) => m[`requests.${k}`]).map(([k, label]) => ({ label, requests: m[`requests.${k}`]!, size: m[`bytes.${k}`] }));
  const known = new Set(RESOURCE_TYPES.map(([k]) => k));
  for (const key of Object.keys(m)) {
    const k = key.startsWith('requests.') ? key.slice(9) : null;
    if (k && !known.has(k)) rows.push({ label: k, requests: m[key]!, size: m[`bytes.${k}`] });
  }
  const seconds = (ms?: number) => (ms == null ? '—' : `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`);

  return (
    <section className="measures" aria-label="Mesures de l’écran">
      <dl className="measure-keys">
        <div>
          <dt>Poids transféré</dt>
          <dd>{bytes(m.transferBytes)}</dd>
        </div>
        <div>
          <dt>Requêtes</dt>
          <dd>{m.requests ?? '—'}</dd>
        </div>
        <div>
          <dt>Éléments du DOM</dt>
          <dd>{m.domNodes?.toLocaleString('fr-FR') ?? '—'}</dd>
        </div>
        <div>
          <dt>Chargement</dt>
          <dd>{seconds(m.loadMs)}</dd>
        </div>
      </dl>
      {rows.length > 0 && (
        <table className="measure-table">
          <caption className="sr-only">Requêtes et poids par type de ressource</caption>
          <thead>
            <tr>
              <th scope="col">Ressource</th>
              <th scope="col">Requêtes</th>
              <th scope="col">Poids</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                <td>{r.requests}</td>
                <td>{bytes(r.size)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Les écrans côte à côte : le critère 6.1 se juge sur l'écran le plus lourd. */
function Comparison({ board, serviceId, screens, current }: { board: BoardView; serviceId: string; screens: Screen[]; current: string }) {
  const measured = screens.map((e) => ({ e, m: latestCapture(board, serviceId, e.id)?.metrics })).filter((x) => x.m);
  if (measured.length < 2) return null;
  const heaviest = Math.max(...measured.map((x) => x.m!.transferBytes ?? 0));
  const most = Math.max(...measured.map((x) => x.m!.requests ?? 0));
  return (
    <div className="measure-compare">
      <table className="measure-table">
        <caption>Tous les écrans mesurés</caption>
        <thead>
          <tr>
            <th scope="col">Écran</th>
            <th scope="col">Poids</th>
            <th scope="col">Requêtes</th>
            <th scope="col">Polices</th>
            <th scope="col">DOM</th>
          </tr>
        </thead>
        <tbody>
          {measured.map(({ e, m }) => (
            <tr key={e.id} aria-current={e.id === current ? 'true' : undefined}>
              <th scope="row">
                <button type="button" className="linkish" onClick={() => setParams({ e: e.id })}>
                  {e.name}
                </button>
              </th>
              <td className={m!.transferBytes === heaviest ? 'max' : undefined}>{bytes(m!.transferBytes)}</td>
              <td className={m!.requests === most ? 'max' : undefined}>{m!.requests ?? '—'}</td>
              <td>{m!['requests.font'] ? `${m!['requests.font']} · ${bytes(m!['bytes.font'])}` : '0'}</td>
              <td>{m!.domNodes?.toLocaleString('fr-FR') ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">En gras : la valeur la plus haute, celle qui compte pour une limite « par écran » (6.1).</p>
    </div>
  );
}

// ── Inventaire de sobriété ──────────────────────────────────────────────────

/** Chemin lisible d'une URL (le domaine seulement s'il diffère de la page). */
function short(url: string, site?: string): string {
  try {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname + u.search);
    const p = path.length > 60 ? `…${path.slice(-58)}` : path;
    return site && !u.hostname.endsWith(site) ? `${u.hostname}${p}` : p;
  } catch {
    return url;
  }
}

const pct = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)} %` : '—');

/** Numéros de critères qu'un fait aide à juger : un repère d'auditr pour naviguer, pas une évaluation. */
function Crit({ ids }: { ids: string[] }) {
  return (
    <span className="crit-refs">
      {ids.map((id) => (
        <button key={id} type="button" className="chip" onClick={() => setParams({ c: id })} title={`Aller au critère ${id}`}>
          {id}
        </button>
      ))}
    </span>
  );
}

function Card({ title, crit, verdict, children }: { title: string; crit: string[]; verdict?: { text: string; tone: 'ok' | 'warn' | 'plain' }; children?: React.ReactNode }) {
  return (
    <section className="sob-card">
      <header>
        <h3>{title}</h3>
        <Crit ids={crit} />
      </header>
      {verdict && <p className={`sob-fact ${verdict.tone}`}>{verdict.text}</p>}
      {children}
    </section>
  );
}

function List<T>({ items, render, label }: { items: T[]; render: (t: T) => React.ReactNode; label: string }) {
  if (!items.length) return null;
  const head = items.slice(0, 3);
  const rest = items.slice(3);
  return (
    <>
      <ul className="sob-list">{head.map((t, i) => <li key={i}>{render(t)}</li>)}</ul>
      {rest.length > 0 && (
        <details className="sob-more">
          <summary>
            {rest.length} {label} de plus
          </summary>
          <ul className="sob-list">{rest.map((t, i) => <li key={i}>{render(t)}</li>)}</ul>
        </details>
      )}
    </>
  );
}

function SobrietyPanel({ inv, onSpot }: { inv: Sobriety; onSpot: (s: { box: NonNullable<Evidence['box']>; label: string } | null) => void }) {
  const third = inv.hosts.filter((h) => h.party === 'third');
  const cacheTotal = Object.values(inv.cache).reduce((a, b) => a + b, 0);
  const autoplay = inv.media.filter((m) => m.autoplay || m.paused === false);
  const grew = inv.scroll.heights.at(-1)! - inv.scroll.heights[0]!;
  const scrollReq = inv.scroll.steps.reduce((n, s) => n + s.requests, 0);
  const scrollBytes = inv.scroll.steps.reduce((n, s) => n + s.bytes, 0);

  return (
    <section className="sobriety" aria-labelledby="sob-title">
      <div className="sob-head">
        <h2 id="sob-title">Inventaire de sobriété</h2>
        <p className="muted">Faits relevés par la mesure. Les numéros renvoient aux critères qu’ils aident à juger : ce sont des repères d’auditr, pas une évaluation.</p>
      </div>
      <div className="sob-grid">
        <Card
          title="Services tiers"
          crit={['2.10', '4.4', '6.7']}
          verdict={
            third.length
              ? { text: `${third.length} domaine${third.length > 1 ? 's' : ''} tiers, ${bytes(third.reduce((n, h) => n + h.bytes, 0))}`, tone: 'warn' }
              : { text: 'Aucun domaine tiers contacté', tone: 'ok' }
          }
        >
          <List
            items={third}
            label="domaines"
            render={(h) => (
              <>
                <span className="u">{h.host}</span>
                <span className="n">
                  {h.requests} req. · {bytes(h.bytes)}
                </span>
              </>
            )}
          />
          {inv.staticHosts.length > 1 && <p className="sob-note">Ressources statiques du site servies par {inv.staticHosts.length} domaines : {inv.staticHosts.join(', ')}.</p>}
        </Card>

        <Card
          title="Cache"
          crit={['6.2']}
          verdict={
            cacheTotal
              ? { text: `${pct(inv.cache.long, cacheTotal)} des ressources statiques en cache durable (${inv.cache.long} sur ${cacheTotal})`, tone: inv.cache.long === cacheTotal ? 'ok' : 'warn' }
              : { text: 'Aucune ressource statique', tone: 'plain' }
          }
        >
          {cacheTotal > 0 && (
            <p className="sob-note">
              Moins d’un jour : {inv.cache.short} · revalidation à chaque visite : {inv.cache.revalidate} · aucun cache : {inv.cache.none}
            </p>
          )}
          <List
            items={inv.notCached}
            label="ressources"
            render={(r) => (
              <>
                <span className="u" title={r.url}>
                  {short(r.url, inv.site)}
                </span>
                <span className="n" title={r.cacheControl ? `Cache-Control : ${r.cacheControl}` : 'Pas d’en-tête Cache-Control'}>
                  {bytes(r.bytes)} · {CACHE_LABEL[r.cache]}
                </span>
              </>
            )}
          />
        </Card>

        <Card
          title="Compression"
          crit={['6.3']}
          verdict={
            inv.uncompressed.length
              ? { text: `${inv.uncompressed.length} ressource${inv.uncompressed.length > 1 ? 's' : ''} texte sans compression HTTP`, tone: 'warn' }
              : { text: 'Ressources texte toutes compressées', tone: 'ok' }
          }
        >
          <List
            items={inv.uncompressed}
            label="ressources"
            render={(r) => (
              <>
                <span className="u" title={r.url}>
                  {short(r.url, inv.site)}
                </span>
                <span className="n">{bytes(r.bytes)}</span>
              </>
            )}
          />
        </Card>

        <Card
          title="Code chargé sans servir"
          crit={['6.5']}
          verdict={{
            text: `JavaScript inutilisé : ${pct(inv.coverage.js.unused, inv.coverage.js.total)} · CSS : ${pct(inv.coverage.css.unused, inv.coverage.css.total)}`,
            tone: 'plain',
          }}
        >
          <List
            items={inv.coverage.files.filter((f) => f.unused > 2000)}
            label="fichiers"
            render={(f) => (
              <>
                <span className="u" title={f.url}>
                  {f.kind.toUpperCase()} {short(f.url, inv.site)}
                </span>
                <span className="n">{pct(f.unused, f.total)} inutilisé</span>
              </>
            )}
          />
          <p className="sob-note">Au chargement, sans interaction : un menu ou un formulaire peut utiliser une partie du reste.</p>
        </Card>

        <Card
          title="Images"
          crit={['5.1', '5.2', '6.4']}
          verdict={
            inv.images.oversized.length
              ? { text: `${inv.images.oversized.length} image${inv.images.oversized.length > 1 ? 's' : ''} bien plus définie${inv.images.oversized.length > 1 ? 's' : ''} que leur affichage`, tone: 'warn' }
              : { text: 'Aucune image nettement plus définie que son affichage', tone: 'ok' }
          }
        >
          <p className="sob-note">
            {inv.images.total} image{inv.images.total > 1 ? 's' : ''} · {inv.images.vector} vectorielle{inv.images.vector > 1 ? 's' : ''} · {inv.images.responsive} avec plusieurs
            définitions · formats : {Object.entries(inv.images.formats).map(([f, n]) => `${f} (${n})`).join(', ') || '—'}
          </p>
          <List
            items={inv.images.oversized}
            label="images"
            render={(i) => (
              <>
                <button
                  type="button"
                  className="linkish u"
                  title={i.src}
                  disabled={!i.box}
                  onClick={() => i.box && onSpot({ box: i.box, label: `${i.natural[0]} × ${i.natural[1]} affichée en ${i.rendered[0]} × ${i.rendered[1]}` })}
                >
                  {short(i.src, inv.site)}
                </button>
                <span className="n">
                  {i.natural[0]}×{i.natural[1]} → {i.rendered[0]}×{i.rendered[1]}
                  {i.bytes ? ` · ${bytes(i.bytes)}` : ''}
                </span>
              </>
            )}
          />
        </Card>

        <Card
          title="Polices"
          crit={['4.8']}
          verdict={{
            text: inv.fonts.files
              ? `${inv.fonts.families.length} famille${inv.fonts.families.length > 1 ? 's' : ''}, ${inv.fonts.variants} variante${inv.fonts.variants > 1 ? 's' : ''}, ${inv.fonts.files} fichier${inv.fonts.files > 1 ? 's' : ''} · ${bytes(inv.fonts.bytes)}`
              : 'Aucune police téléchargée',
            tone: 'plain',
          }}
        >
          {inv.fonts.families.length > 0 && <p className="sob-note">{inv.fonts.families.join(', ')}</p>}
        </Card>

        <Card
          title="Médias et animations"
          crit={['4.1', '4.6']}
          verdict={
            autoplay.length
              ? { text: `${autoplay.length} média${autoplay.length > 1 ? 's' : ''} en lecture sans action`, tone: 'warn' }
              : { text: inv.media.length ? `${inv.media.length} média${inv.media.length > 1 ? 's' : ''}, aucun en lecture automatique` : 'Aucun média audio ou vidéo', tone: 'ok' }
          }
        >
          <List
            items={autoplay}
            label="médias"
            render={(m) => (
              <>
                <button type="button" className="linkish u" disabled={!m.box} onClick={() => m.box && onSpot({ box: m.box, label: `${m.tag} en lecture` })} title={m.src}>
                  {m.tag} {m.src ? short(m.src, inv.site) : m.selector}
                </button>
                <span className="n">{[m.muted && 'muet', m.loop && 'en boucle'].filter(Boolean).join(' · ')}</span>
              </>
            )}
          />
          {inv.runningAnimations ? <p className="sob-note">{inv.runningAnimations} animation{inv.runningAnimations > 1 ? 's' : ''} CSS ou JS en cours après le chargement.</p> : null}
        </Card>

        <Card
          title="Défilement"
          crit={['4.2']}
          verdict={
            inv.scroll.keepsGrowing
              ? { text: 'La page s’allonge à chaque défilement : défilement infini probable', tone: 'warn' }
              : { text: grew > 50 ? 'La page s’est allongée, puis s’est arrêtée' : 'Pas de chargement au défilement', tone: 'ok' }
          }
        >
          <p className="sob-note">
            {inv.scroll.steps.length} défilements jusqu’en bas : hauteur {inv.scroll.heights.map((h) => h.toLocaleString('fr-FR')).join(' → ')} px · {scrollReq} requête
            {scrollReq > 1 ? 's' : ''}, {bytes(scrollBytes)}
          </p>
        </Card>

        <Card
          title="Capteurs et permissions"
          crit={['4.13', '6.6']}
          verdict={
            inv.sensors.length
              ? { text: `${inv.sensors.length} appel${inv.sensors.length > 1 ? 's' : ''} sans action de l’utilisateur`, tone: 'warn' }
              : { text: 'Aucun appel pendant la mesure', tone: 'ok' }
          }
        >
          <List
            items={inv.sensors}
            label="appels"
            render={(c) => (
              <>
                <span className="u">
                  {c.api}
                  {c.detail ? ` (${c.detail})` : ''}
                </span>
                <span className="n">à {(c.atMs / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s</span>
              </>
            )}
          />
          {inv.serviceWorker && <p className="sob-note">Un service worker contrôle la page (fonctionnement hors connexion possible, 2.3).</p>}
        </Card>
      </div>
    </section>
  );
}

const CACHE_LABEL: Record<Sobriety['notCached'][number]['cache'], string> = {
  long: 'cache durable',
  short: 'moins d’un jour',
  revalidate: 'revalidation',
  none: 'aucun cache',
};
