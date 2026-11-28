import { useEffect, useState } from 'react';
import { api, type MissingTool } from '../api.ts';
import { Shell } from '../components/common.tsx';

/** Ce que les agents disent leur manquer, tous audits confondus : la feuille de route de l'automatisation. */
export function ToolsView() {
  const [tools, setTools] = useState<MissingTool[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.missingTools().then(setTools, (e: Error) => setError(e.message));
  }, []);
  return (
    <Shell crumb={<><a href="#/">Audits</a><span aria-hidden="true">/</span><b>Outils manquants</b></>}>
      <main className="home">
        <div className="home-inner" style={{ maxWidth: 820 }}>
          <header className="home-head">
            <div>
              <h1>Outils manquants</h1>
              <p>
                Quand l’agent laisse un critère à un humain, il dit quel outil lui aurait permis de le tester. Regroupés sur tous les audits, ces
                outils forment la feuille de route de l’automatisation.
              </p>
            </div>
          </header>
          {error && <p className="error">{error}</p>}
          {tools && !tools.length && (
            <div className="empty">
              <h2>Rien pour l’instant</h2>
              <p>Aucun agent n’a encore signalé d’outil manquant.</p>
            </div>
          )}
          <div className="tools">
            {tools?.map((t) => (
              <article key={t.name} className="tool">
                <h2>
                  {t.name}
                  <span className="tag">
                    {t.count} signalement{t.count > 1 ? 's' : ''}
                  </span>
                </h2>
                {[...new Set(t.descriptions)].slice(0, 3).map((d, i) => (
                  <p key={i}>{d}</p>
                ))}
                <div className="refs">
                  {t.criteria.map((c) => (
                    <span key={c}>{c}</span>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </div>
      </main>
    </Shell>
  );
}
