import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type BoardCriterion, type BoardView, type Capture, type Evidence, type PageType } from '../api.ts';
import { AuditChrome, ScanButton } from '../components/AuditChrome.tsx';
import { Inspector } from '../components/Inspector.tsx';
import { Dot, Mini, attempt } from '../components/common.tsx';
import { Console } from './Console.tsx';
import { Review } from './Review.tsx';
import { DeliverablesView } from './Deliverables.tsx';
import { CaptureImage, type Mark } from '../components/CaptureImage.tsx';
import { plain } from '../components/Md.tsx';
import { latestCapture, pendingResults, relativeTime, setParams, useBoard, useRoute } from '../lib.ts';
import { ScreenStrip, ScreenView, serviceOf } from './Screens.tsx';
import { QuestionsView } from './Questions.tsx';

type Filter = 'all' | 'pending' | 'fail' | 'untested';

export type Mode = 'planche' | 'grille' | 'revue' | 'livrables' | 'questions';

export function BoardScreen({ auditId, mode }: { auditId: string; mode: Mode }) {
  const { board, error } = useBoard(auditId);
  if (error) return <div className="loading">{error}</div>;
  if (!board) return <div className="loading">Chargement…</div>;
  return <Loaded board={board} mode={mode} />;
}

function Loaded({ board, mode }: { board: BoardView; mode: Mode }) {
  const { params } = useRoute();
  const sampleId = board.audit.sample.find((s) => s.id === params.get('p'))?.id ?? board.audit.sample[0]?.id;
  const criterionId =
    board.criteria.find((c) => c.id === params.get('c'))?.id ??
    board.criteria.find((c) => sampleId && c.pendingBySample[sampleId])?.id ??
    board.criteria[0]?.id;
  // RGESN : écran mesuré affiché (les critères restent ceux du service).
  const screens = serviceOf(board)?.screens ?? [];
  const screenId = screens.find((e) => e.id === params.get('e'))?.id ?? screens[0]?.id;

  return (
    <AuditChrome board={board} mode={mode}>
      {mode === 'planche' ? (
        <Planche board={board} sampleId={sampleId} criterionId={criterionId} screenId={screenId} />
      ) : mode === 'grille' ? (
        <Console board={board} sampleId={sampleId} criterionId={criterionId} />
      ) : mode === 'revue' ? (
        <Review board={board} />
      ) : mode === 'questions' ? (
        <QuestionsView board={board} />
      ) : (
        <DeliverablesView board={board} />
      )}
    </AuditChrome>
  );
}

function Planche({ board, sampleId, criterionId, screenId }: { board: BoardView; sampleId?: string; criterionId?: string; screenId?: string }) {
  const [focus, setFocus] = useState<Evidence | null>(null);
  const service = board.referential.defaultScope === 'service';
  useEffect(() => {
    setFocus(null);
  }, [sampleId, criterionId]);

  return (
    <div className="work">
      <Layers board={board} sampleId={sampleId} criterionId={criterionId} />
      <section className="canvas" aria-label={service ? 'Écrans mesurés' : 'Page'}>
        {service ? <ScreenStrip board={board} screenId={screenId} /> : <Strip board={board} sampleId={sampleId} />}
        <div className="stage">
          {service ? (
            <ScreenView board={board} screenId={screenId} criterionId={criterionId} focus={focus} />
          ) : sampleId ? (
            <PageView board={board} sampleId={sampleId} criterionId={criterionId} focus={focus} />
          ) : (
            <div className="no-capture">
              <h2>Pas encore d’échantillon</h2>
              <p>Ajoute les pages à auditer avec le bouton « + » ci-dessus.</p>
            </div>
          )}
        </div>
      </section>
      {sampleId && criterionId ? (
        <Inspector board={board} sampleId={sampleId} criterionId={criterionId} onFocusEvidence={setFocus} />
      ) : (
        <aside className="inspect muted">Choisis une page et un critère.</aside>
      )}
    </div>
  );
}

// ── Calques : les critères, groupés par thématique ─────────────────────────

function Layers({ board, sampleId, criterionId }: { board: BoardView; sampleId?: string; criterionId?: string }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const current = useRef<HTMLButtonElement>(null);

  const kindOn = (c: BoardCriterion) => (sampleId ? c.bySample[sampleId] : c.overall) ?? 'untested';
  const pendingOn = (c: BoardCriterion) => (sampleId ? c.pendingBySample[sampleId] ?? 0 : c.pending);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const keep = (c: BoardCriterion) => {
      if (needle && !`${c.number} ${plain(c.title)}`.toLowerCase().includes(needle)) return false;
      if (filter === 'pending') return pendingOn(c) > 0 || c.handoffs > 0;
      if (filter === 'fail') return kindOn(c) === 'fail';
      if (filter === 'untested') return kindOn(c) === 'untested';
      return true;
    };
    const themeOf = new Map(board.referential.themes.map((t) => [t.id, t]));
    const rootOf = (id: string) => {
      let t = themeOf.get(id);
      while (t?.parentId && themeOf.has(t.parentId)) t = themeOf.get(t.parentId);
      return t;
    };
    const out = new Map<string, { title: string; number: string; all: BoardCriterion[]; shown: BoardCriterion[] }>();
    for (const c of board.criteria) {
      const t = rootOf(c.themeId);
      const key = t?.id ?? '_';
      if (!out.has(key)) out.set(key, { title: t?.title ?? 'Autres', number: t?.number ?? '', all: [], shown: [] });
      const g = out.get(key)!;
      g.all.push(c);
      if (keep(c)) g.shown.push(c);
    }
    return [...out.values()].filter((g) => g.shown.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, sampleId, filter, q]);

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [criterionId]);

  const FILTERS: [Filter, string][] = [
    ['all', 'Tout'],
    ['pending', 'À revoir'],
    ['fail', 'Non conformes'],
    ['untested', 'Non testés'],
  ];

  return (
    <nav className="layers" aria-label="Critères">
      <div className="layers-head">
        <input type="search" placeholder="Chercher un critère" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher un critère" />
        <div className="chips" role="group" aria-label="Filtrer">
          {FILTERS.map(([k, l]) => (
            <button key={k} type="button" className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="layers-scroll">
        {groups.map((g) => {
          const done = g.all.filter((c) => kindOn(c) !== 'untested').length;
          return (
            <div key={g.title}>
              <div className="layer-group">
                <span>
                  {g.number && `${g.number}. `}
                  {g.title}
                </span>
                <small>
                  {done}/{g.all.length}
                </small>
              </div>
              {g.shown.map((c) => {
                const on = c.id === criterionId;
                const n = pendingOn(c);
                return (
                  <button
                    key={c.id}
                    ref={on ? current : undefined}
                    type="button"
                    className="layer"
                    aria-current={on}
                    onClick={() => setParams({ c: c.id })}
                    title={plain(c.title)}
                  >
                    <Dot kind={kindOn(c)} pending={n > 0} />
                    <b>{c.number}</b>
                    <span className="t">{plain(c.title)}</span>
                    {n > 0 ? <span className="badge-n">{n}</span> : c.handoffs > 0 ? <span className="badge-n" title="Laissé à un humain">◐</span> : <span />}
                  </button>
                );
              })}
            </div>
          );
        })}
        {!groups.length && <p className="muted" style={{ padding: 8 }}>Aucun critère ne correspond.</p>}
      </div>
    </nav>
  );
}

// ── Bandeau des pages de l'échantillon ─────────────────────────────────────

function Strip({ board, sampleId }: { board: BoardView; sampleId?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [pageType, setPageType] = useState<PageType | ''>('');
  const removeDialog = useRef<HTMLDialogElement>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [guide, setGuide] = useState<{ type: PageType; label: string }[]>([]);
  const service = board.referential.defaultScope === 'service';
  const guided = board.referential.id === 'rgaa';
  // Pages attendues ni présentes dans l'échantillon ni déclarées inexistantes.
  const present = new Set(board.audit.sample.map((s) => s.pageType).filter(Boolean));
  const gaps = guide.filter((g) => !present.has(g.type) && !board.audit.absentPageTypes.includes(g.type));
  const markAbsent = (type: PageType) =>
    attempt(() => api.setAbsentPageTypes(board.audit.id, [...board.audit.absentPageTypes, type]), 'Noté : cette page n’existe pas sur le site');
  useEffect(() => {
    if (guided) void api.sampleGuide().then((g) => setGuide(g.expected), () => undefined);
  }, [guided]);
  return (
    <div className="strip">
      <ul className="strip-list" aria-label="Échantillon">
      {board.audit.sample.map((s) => {
        const cap = latestCapture(board, s.id);
        const pending = pendingResults(board, { sampleId: s.id }).length;
        return (
          <li key={s.id} className="frame-item">
            {!service && (
              <button
                type="button"
                className="frame-remove"
                aria-label={`Retirer ${s.name} de l’échantillon`}
                title="Retirer de l’échantillon"
                onClick={() => {
                  setRemoving(s.id);
                  removeDialog.current?.showModal();
                }}
              >
                <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                  <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="frame"
              aria-current={s.id === sampleId}
              onClick={() => setParams({ p: s.id })}
              title={s.url ?? s.name}
            >
              <Mini auditId={board.audit.id} captureId={cap?.id} flag={pending} />
              <span>
                {s.name}
                {pending > 0 && <span className="sr-only">, {pending} proposition{pending > 1 ? 's' : ''} à revoir</span>}
              </span>
            </button>
          </li>
        );
      })}
      </ul>
      {!service && (
        <button type="button" className="frame add" onClick={() => dialog.current?.showModal()}>
          <div className="mini" aria-hidden="true">
            +
          </div>
          <span>Ajouter</span>
        </button>
      )}
      <dialog ref={removeDialog} aria-labelledby="remove-title" onClose={() => setRemoving(null)}>
        <div className="dialog-body">
          <h2 id="remove-title">Retirer de l’échantillon</h2>
          {removing && <RemovePage board={board} sampleId={removing} confirmed onDone={() => removeDialog.current?.close()} />}
        </div>
      </dialog>
      <dialog ref={dialog} aria-labelledby="add-title">
        <form
          className="dialog-body"
          onSubmit={async (e) => {
            e.preventDefault();
            const item = await attempt(() => api.addSample(board.audit.id, { name, url: url || undefined, pageType: pageType || undefined }), 'Page ajoutée');
            if (item) {
              dialog.current?.close();
              setName('');
              setUrl('');
              setPageType('');
              setParams({ p: item.id });
            }
          }}
        >
          <h2 id="add-title">Ajouter à l’échantillon</h2>
          {guided && gaps.length > 0 && (
            <div className="warning" role="note">
              <b>Pages attendues non renseignées.</b> Quand elles existent sur le site, la méthode RGAA demande de les inclure dans l’échantillon ; si elles n’existent pas,
              l’échantillon est complet sans elles.
              <ul className="gap-list">
                {gaps.map((g) => (
                  <li key={g.type}>
                    <button
                      type="button"
                      className="btn small"
                      aria-pressed={pageType === g.type}
                      onClick={() => {
                        setPageType(g.type);
                        if (!name.trim()) setName(g.label);
                      }}
                    >
                      Ajouter : {g.label}
                    </button>
                    <button type="button" className="btn ghost small" onClick={() => markAbsent(g.type)}>
                      n’existe pas
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <label className="field">
            <span>Nom</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Contact" required autoFocus />
          </label>
          <label className="field">
            <span>URL</span>
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://exemple.fr/contact" />
          </label>
          {guided && (
            <label className="field">
              <span>Rôle dans l’échantillon</span>
              <select value={pageType} onChange={(e) => setPageType(e.target.value as PageType | '')}>
                <option value="">Non précisé</option>
                {guide.map((g) => (
                  <option key={g.type} value={g.type}>
                    {g.label}
                  </option>
                ))}
                <option value="representative">Page représentative</option>
                <option value="process">Étape d’un processus</option>
                <option value="random">Page tirée au hasard</option>
              </select>
            </label>
          )}
          {board.referential.id === 'wcag' && (
            <label className="check">
              <input type="checkbox" checked={pageType === 'random'} onChange={(e) => setPageType(e.target.checked ? 'random' : '')} />
              <span>Page tirée au hasard (échantillon aléatoire de WCAG-EM)</span>
            </label>
          )}
          <div className="dialog-actions">
            <button className="btn ghost" type="button" onClick={() => dialog.current?.close()}>
              Annuler
            </button>
            <button className="btn primary" type="submit" disabled={!name.trim()}>
              Ajouter
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

// ── La page : capture, pastilles des propositions, preuves encadrées ──────

function PageView({ board, sampleId, criterionId, focus }: { board: BoardView; sampleId: string; criterionId?: string; focus: Evidence | null }) {
  const sample = board.audit.sample.find((s) => s.id === sampleId)!;
  const capture = latestCapture(board, sampleId);
  const focusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    focusRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focus]);

  // Une pastille par critère ayant des propositions situées sur cette capture.
  const pins = useMemo(() => {
    if (!capture) return [];
    const byCrit = new Map<string, { criterionId: string; number: string; box: Mark['box']; fail: boolean }>();
    for (const r of pendingResults(board, { sampleId })) {
      const e = r.evidence.find((x) => x.captureId === capture.id && x.box);
      if (!e || byCrit.has(r.criterionId)) continue;
      const c = board.criteria.find((x) => x.id === r.criterionId);
      const kind = board.referential.statuses.find((s) => s.code === r.status)?.kind;
      byCrit.set(r.criterionId, { criterionId: r.criterionId, number: c?.number ?? r.criterionId, box: e.box!, fail: kind === 'fail' });
    }
    return [...byCrit.values()];
  }, [board, sampleId, capture]);

  // Preuves du critère choisi, encadrées sur la capture.
  const marks = useMemo((): Mark[] => {
    if (!capture || !criterionId) return [];
    const items = [
      ...board.audit.results.filter((r) => r.criterionId === criterionId && r.sampleId === sampleId && r.review.state !== 'rejected' && r.review.state !== 'superseded'),
      ...board.audit.findings.filter((f) => f.criterionIds.includes(criterionId) && f.sampleIds.includes(sampleId)),
      ...board.audit.handoffs.filter((h) => h.criterionId === criterionId && !h.closed),
    ];
    const out: Mark[] = [];
    const seen = new Set<string>();
    for (const it of items)
      for (const e of it.evidence) {
        if (e.captureId !== capture.id || !e.box) continue;
        const k = `${e.box.x},${e.box.y},${e.box.width},${e.box.height}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ box: e.box, label: e.label ?? e.value });
      }
    return out;
  }, [board, sampleId, criterionId, capture]);

  if (!capture) {
    return (
      <div className="no-capture">
        <h2>{sample.name}</h2>
        {sample.url ? (
          <>
            <p>
              Pas encore de capture pour <a href={sample.url}>{sample.url}</a>. Le scan prend la page entière et lance les vérifications automatiques ;
              leurs propositions apparaîtront ici, en pastilles sur la page.
            </p>
            <ScanButton auditId={board.audit.id} sampleIds={[sampleId]} label="Scanner cette page" />
            <RemovePage board={board} sampleId={sampleId} />
          </>
        ) : (
          <p>Cet élément n’a pas d’URL : il s’évalue à la main, critère par critère, dans le panneau de droite.</p>
        )}
        {!sample.url && <RemovePage board={board} sampleId={sampleId} />}
      </div>
    );
  }

  return (
    <>
      <PageMeta board={board} capture={capture} sampleId={sampleId} />
      <CaptureImage auditId={board.audit.id} capture={capture}>
        {(pos) => (
          <>
            {marks.map((m, i) => (
              <div key={i} className="hl" style={pos(m.box)}>
                {i === 0 && <span className="hl-label">{m.label}</span>}
              </div>
            ))}
            {focus?.box && focus.captureId === capture.id && (
              <div ref={focusRef} className="hl" style={{ ...pos(focus.box), borderStyle: 'solid', borderWidth: 3 }}>
                <span className="hl-label">{focus.value}</span>
              </div>
            )}
            {pins.map((p) => {
              const at = pos(p.box);
              return (
                <button
                  key={p.criterionId}
                  type="button"
                  className={`pin ${p.fail ? 'fail' : ''} ${criterionId && criterionId !== p.criterionId ? 'dim' : ''}`}
                  style={{ left: at.left, top: at.top }}
                  onClick={() => setParams({ c: p.criterionId })}
                  aria-label={`Critère ${p.number} : proposition à revoir`}
                  title={`Critère ${p.number}`}
                >
                  {p.number.length > 4 ? '•' : p.number}
                </button>
              );
            })}
          </>
        )}
      </CaptureImage>
    </>
  );
}

/** Retirer une page de l'échantillon, avec confirmation sur place : c'est définitif. */
function RemovePage({ board, sampleId, confirmed, onDone }: { board: BoardView; sampleId: string; confirmed?: boolean; onDone?: () => void }) {
  const [confirm, setConfirm] = useState(!!confirmed);
  if (board.referential.defaultScope === 'service') return null;
  const sample = board.audit.sample.find((s) => s.id === sampleId);
  if (!sample) return null;
  const results = board.audit.results.filter((r) => r.sampleId === sampleId).length;
  const captures = board.audit.captures.filter((c) => c.sampleId === sampleId).length;
  if (!confirm) {
    return (
      <button type="button" className="btn ghost small" onClick={() => setConfirm(true)}>
        Retirer de l’échantillon
      </button>
    );
  }
  const parts = [results && `${results} résultat${results > 1 ? 's' : ''}`, captures && `${captures} capture${captures > 1 ? 's' : ''}`].filter(Boolean);
  return (
    <span className="remove-confirm" role="group" aria-label={`Retirer ${sample.name}`}>
      <span>
        Retirer « {sample.name} »{parts.length ? ` et ses ${parts.join(', ')}` : ''} ? C’est définitif.
      </span>
      <button
        type="button"
        className="btn small danger"
        autoFocus
        onClick={async () => {
          const ok = await attempt(async () => {
            await api.removeSample(board.audit.id, sampleId);
            return true;
          }, 'Page retirée de l’échantillon');
          if (ok) {
            onDone?.();
            setParams({ p: undefined });
          }
        }}
      >
        Retirer
      </button>
      <button type="button" className="btn ghost small" onClick={() => (onDone ? onDone() : setConfirm(false))}>
        Annuler
      </button>
    </span>
  );
}

function PageMeta({ board, capture, sampleId }: { board: BoardView; capture: Capture; sampleId: string }) {
  const toReview = capture.toReview.length;
  return (
    <div className="page-meta">
      <a href={capture.finalUrl ?? capture.url} target="_blank" rel="noreferrer">
        {capture.title || capture.finalUrl || capture.url}
      </a>
      <span>
        · {capture.tool.name} {capture.tool.version} · {relativeTime(capture.takenAt)}
      </span>
      {toReview > 0 && (
        <span className="tag plain" title={capture.toReview.map((t) => t.description).join('\n')}>
          {toReview} point{toReview > 1 ? 's' : ''} qu’axe n’a pas su trancher
        </span>
      )}
      {capture.hiddenOverlays.length > 0 && (
        <span className="tag plain" title={`${capture.hiddenOverlays.join(', ')} : masqué pour la capture seulement, toujours audité dans la page.`}>
          Bandeau cookies masqué sur la capture
        </span>
      )}
      <span className="spacer" />
      <RemovePage board={board} sampleId={sampleId} />
      <ScanButton auditId={board.audit.id} sampleIds={[sampleId]} label="Rescanner" />
    </div>
  );
}
