import { AuditsView } from './views/Audits.tsx';
import { BoardScreen } from './views/Board.tsx';
import { ToolsView } from './views/Tools.tsx';
import { useRoute } from './lib.ts';

export function App() {
  const { path } = useRoute();
  if (path[0] === 'a' && path[1]) return <BoardScreen key={path[1]} auditId={path[1]} mode={path[2] === 'grille' || path[2] === 'revue' || path[2] === 'livrables' || path[2] === 'questions' ? path[2] : 'planche'} />;
  if (path[0] === 'outils') return <ToolsView />;
  return <AuditsView />;
}
