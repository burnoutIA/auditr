import { useEffect, useMemo, useRef } from 'react';
import { api, type BoardCriterion, type BoardView } from '../api.ts';
import { Inspector } from '../components/Inspector.tsx';
import { attempt, notify } from '../components/common.tsx';
import { plain } from '../components/Md.tsx';
import { KIND_LABEL, codeFor, shortCodeOf, statusOf, statusText, href, pendingResults, setParams, useReviewer } from '../lib.ts';

/** Vue dense : matrice critères × pages, pilotable au clavier. */
export function Console({ board, sampleId, criterionId }: { board: BoardView; sampleId?: string; criterionId?: string }) {
  const [name] = useReviewer();
  const sample = board.audit.sample;
  const table = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const themeOf = new Map(board.referential.themes.map((t) => [t.id, t]));
    const rootOf = (id: string) => {
      let t = themeOf.get(id);
      while (t?.parentId && themeOf.has(t.parentId)) t = themeOf.get(t.parentId);
      return t;
    };
    const out: ({ theme: string; count: number } | BoardCriterion)[] = [];
    let last: string | undefined;
    for (const c of board.criteria) {
      const t = rootOf(c.themeId);
      if (t?.id !== last) {
        last = t?.id;
        out.push({ theme: t ? `${t.number} · ${t.title}` : 'Autres', count: board.criteria.filter((x) => rootOf(x.themeId)?.id === t?.id).length });
      }
      out.push(c);
    }
    return out;
  }, [board]);

  // Clavier : flèches pour se déplacer, chiffres pour poser un statut, V / X pour revoir.
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest('input, textarea, select, dialog[open]')) return;
      const ci = board.criteria.findIndex((c) => c.id === criterionId);
      const si = sample.findIndex((s) => s.id === sampleId);
      const move = (dc: number, ds: number) => {
        e.preventDefault();
        const c = board.criteria[Math.max(0, Math.min(board.criteria.length - 1, ci + dc))];
        const s = sample[Math.max(0, Math.min(sample.length - 1, si + ds))];
        setParams({ c: c?.id, p: s?.id });
      };
      const by = () => {
        if (!name) notify('Indique d’abord ton nom (en haut à droite) : il signe la validation.', true);
        return name ? { origin: 'human' as const, name } : null;
      };
      if (e.key === 'ArrowDown' || e.key === 'j') return move(1, 0);
      if (e.key === 'ArrowUp' || e.key === 'k') return move(-1, 0);
      if (e.key === 'ArrowRight' || e.key === 'l') return move(0, 1);
      if (e.key === 'ArrowLeft' || e.key === 'h') return move(0, -1);
      if (!criterionId || !sampleId) return;
      if (e.key === 'Enter') {
        location.hash = href(['a', board.audit.id], { p: sampleId, c: criterionId });
        return;
      }
      const n = Number(e.key);
      const status = Number.isInteger(n) && n >= 1 ? board.referential.statuses[n - 1] : undefined;
      if (status) {
        e.preventDefault();
        const author = by();
        if (author) await attempt(() => api.record(board.audit.id, { criterionId, sampleId, status: status.code, author }), `${status.label}`);
        return;
      }
      if (e.key === 'v' || e.key === 'x') {
        const pend = pendingResults(board, { sampleId, criterionId });
        if (!pend.length) return notify('Rien à revoir sur cette case');
        const author = by();
        if (!author) return;
        const decision = e.key === 'v' ? 'validated' : 'rejected';
        for (const p of pend) await attempt(() => api.review(board.audit.id, p.id, decision, author));
        notify(`${pend.length} proposition${pend.length > 1 ? 's' : ''} ${decision === 'validated' ? 'validée' : 'rejetée'}${pend.length > 1 ? 's' : ''}`);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [board, criterionId, sampleId, sample, name]);

  // Garde la case courante visible.
  useEffect(() => {
    table.current?.querySelector('.cell.cur')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [criterionId, sampleId]);

  /** Proposition en attente la plus récente : son code court et le genre de son statut (pour la couleur). */
  const proposedOf = (c: BoardCriterion, sid: string) => {
    const code = pendingResults(board, { sampleId: sid, criterionId: c.id })[0]?.status;
    return code === undefined ? undefined : { code: shortCodeOf(board, code), kind: statusOf(board, code)?.kind };
  };

  return (
    <div className="console">
      <div className="console-main">
        <div className="matrix-scroll" ref={table}>
          <table className="matrix">
            <thead>
              <tr>
                <th scope="col">Critère</th>
                {sample.map((s) => (
                  <th key={s.id} scope="col" title={s.url ?? s.name}>
                    {s.name}
                  </th>
                ))}
                <th scope="col" className="agg">
                  Échantillon
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) =>
                'theme' in r ? (
                  <tr key={`t-${r.theme}`} className="theme">
                    <td colSpan={sample.length + 2}>
                      {r.theme} · {r.count} critère{r.count > 1 ? 's' : ''}
                    </td>
                  </tr>
                ) : (
                  <tr key={r.id} className={r.id === criterionId ? 'cur' : undefined}>
                    <td className="t" title={plain(r.title)} onClick={() => setParams({ c: r.id })}>
                      <b>{r.number}</b>
                      {plain(r.title)}
                    </td>
                    {sample.map((s) => {
                      const kind = r.bySample[s.id] ?? 'untested';
                      const pend = r.pendingBySample[s.id] ?? 0;
                      const proposal = pend && kind === 'untested' ? proposedOf(r, s.id) : undefined;
                      const proposed = proposal?.code;
                      const cur = r.id === criterionId && s.id === sampleId;
                      const shown = proposed ?? (kind === 'untested' ? '–' : codeFor(board, kind));
                      // L'intitulé commence par le texte visible (commande vocale, WCAG 2.5.3).
                      const label = `${shown === '–' ? '' : `${shown}, `}${r.number} × ${s.name} : ${KIND_LABEL[kind]}${pend ? `, ${pend} à revoir` : ''}`;
                      return (
                        <td key={s.id}>
                          <button
                            type="button"
                            className={`cell ${kind} ${pend ? 'pending' : ''} ${proposal?.kind ? `proposed-${proposal.kind}` : ''} ${cur ? 'cur' : ''}`}
                            onClick={() => setParams({ c: r.id, p: s.id })}
                            aria-label={label}
                          >
                            {shown}
                          </button>
                        </td>
                      );
                    })}
                    <td className="agg">
                      <span className={`cell ${r.overall}`} aria-label={`Échantillon : ${KIND_LABEL[r.overall]}`}>
                        {r.overall === 'untested' ? '–' : codeFor(board, r.overall)}
                      </span>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
        <footer className="keys">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            <kbd>←</kbd>
            <kbd>→</kbd> se déplacer
          </span>
          {board.referential.statuses.map((s, i) => (
            <span key={s.code}>
              <kbd>{i + 1}</kbd>
              {statusText(s)}
            </span>
          ))}
          <span>
            <kbd>V</kbd> valider
          </span>
          <span>
            <kbd>X</kbd> rejeter
          </span>
          <span>
            <kbd>↵</kbd> voir sur la planche
          </span>
          <span className="spacer" />
          <span>
            {board.summary.scores.progress.evaluated}/{board.summary.scores.progress.total} évalués · {board.summary.pending} à revoir
          </span>
        </footer>
      </div>
      {sampleId && criterionId ? (
        <Inspector board={board} sampleId={sampleId} criterionId={criterionId} />
      ) : (
        <aside className="inspect muted">Choisis une case.</aside>
      )}
    </div>
  );
}
