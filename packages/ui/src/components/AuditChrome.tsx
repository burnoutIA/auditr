import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type BoardView, type ScanJob } from '../api.ts';
import { href } from '../lib.ts';
import { Shell, attempt, headline, notify } from './common.tsx';

/** Barre d'un audit : fil d'Ariane, bascule Planche / Grille, scan, score. */
export function AuditChrome({ board, mode, children }: { board: BoardView; mode: 'planche' | 'grille' | 'revue' | 'livrables' | 'questions'; children: ReactNode }) {
  const { audit, referential, summary } = board;
  const h = headline(summary.scores);
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const keep = { p: params.get('p') ?? undefined, c: params.get('c') ?? undefined };
  return (
    <Shell
      crumb={
        <>
          <a href="#/">Audits</a>
          <span aria-hidden="true">/</span>
          <b>{audit.name}</b>
          <span>
            · {referential.shortName} {referential.version}
            {audit.targetLevel && ` · ${audit.targetLevel}`}
          </span>
        </>
      }
      actions={
        <>
          <span className="muted" title={h.sub} style={{ whiteSpace: 'nowrap' }}>
            <b style={{ color: 'var(--ink)', fontFamily: 'var(--ff-d)', fontSize: 15 }}>{h.value}</b> {h.sub}
          </span>
          {referential.defaultScope === 'page' && <ScanButton auditId={audit.id} disabled={!audit.sample.some((s) => s.url)} />}
          {referential.defaultScope === 'service' && (
            <ScanButton auditId={audit.id} disabled={!audit.sample.some((s) => s.screens.length)} label="Mesurer les écrans" disabledHint="Ajoute un écran au service pour le mesurer" />
          )}
          <nav className="seg" aria-label="Vue">
            <a href={href(['a', audit.id], keep)} aria-current={mode === 'planche' ? 'page' : undefined}>
              Planche
            </a>
            <a href={href(['a', audit.id, 'grille'], keep)} aria-current={mode === 'grille' ? 'page' : undefined}>
              Grille
            </a>
            <a href={href(['a', audit.id, 'revue'])} aria-current={mode === 'revue' ? 'page' : undefined}>
              Revue{summary.pending > 0 && <span className="seg-count">{summary.pending}</span>}
            </a>
            {(audit.questions.length > 0 || referential.id === 'rgesn') && (
              <a href={href(['a', audit.id, 'questions'])} aria-current={mode === 'questions' ? 'page' : undefined}>
                Questions
                {audit.questions.some((q) => !q.answer) && (
                  <span className="seg-count" aria-label={`${audit.questions.filter((q) => !q.answer).length} sans réponse`}>
                    {audit.questions.filter((q) => !q.answer).length}
                  </span>
                )}
              </a>
            )}
            <a
              href={href(['a', audit.id, 'livrables'])}
              aria-current={mode === 'livrables' ? 'page' : undefined}
              title={board.readiness.ready ? `Rapport de restitution et déclaration ${referential.id === 'rgesn' ? 'd’écoconception' : 'd’accessibilité'}` : `Disponibles quand l’audit est finalisé : ${board.readiness.blockers.join(', ')}`}
            >
              Livrables
              {!board.readiness.ready && (
                <span className="seg-count muted-count" aria-label={`${board.readiness.untested + board.readiness.pending} points à terminer`}>
                  {board.readiness.untested + board.readiness.pending}
                </span>
              )}
            </a>
          </nav>
        </>
      }
    >
      {children}
    </Shell>
  );
}

/** Lance un scan axe en tâche de fond et suit son avancement. */
export function ScanButton({
  auditId,
  sampleIds,
  screenIds,
  disabled,
  disabledHint = 'Ajoute une URL à l’échantillon pour scanner',
  label = 'Scanner',
}: {
  auditId: string;
  sampleIds?: string[];
  screenIds?: string[];
  disabled?: boolean;
  disabledHint?: string;
  label?: string;
}) {
  const [job, setJob] = useState<ScanJob | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const poll = (id?: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const list = await api.scans(auditId).catch(() => []);
      const j = id ? list.find((x) => x.id === id) : list.find((x) => x.state === 'running');
      setJob(j ?? null);
      if (j?.state === 'running') poll(j.id);
      else if (j?.state === 'failed') notify(`Le scan a échoué : ${j.error ?? 'erreur inconnue'}`, true);
      else if (j?.state === 'done') {
        const failed = j.items.filter((i) => !i.ok);
        if (failed.length) notify(`Scan terminé, ${failed.length} page${failed.length > 1 ? 's' : ''} en erreur : ${failed.map((i) => i.name).join(', ')}`, true);
        else notify('Scan terminé');
      }
    }, 1200);
  };

  // Un scan lancé ailleurs (l'agent, par MCP) apparaît aussi ici.
  useEffect(() => {
    void api.scans(auditId).then((list) => {
      const running = list.find((x) => x.state === 'running');
      if (running) {
        setJob(running);
        poll(running.id);
      }
    }, () => undefined);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditId]);

  const running = job?.state === 'running';
  return (
    <button
      type="button"
      className="btn"
      disabled={disabled || running}
      title={disabled ? disabledHint : 'Capture, mesures et vérifications automatiques (axe-core)'}
      onClick={async () => {
        const j = await attempt(() => api.startScan(auditId, { sampleIds, screenIds }), 'Scan lancé');
        if (j) {
          setJob(j);
          poll(j.id);
        }
      }}
    >
      {running ? `Scan ${job.done}/${job.total}…` : label}
    </button>
  );
}
