import { serve } from '@hono/node-server';
import { AuditService, FileStore } from '@auditr/core';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeSharedBrowser } from '@auditr/scan';
import { createApp, createEventBus } from './app.ts';
import { InspectSessions } from './inspect.ts';

const port = Number(process.env.AUDITR_PORT ?? 4318);
// Par défaut, écoute uniquement en local : l'API n'a pas d'authentification.
const host = process.env.AUDITR_HOST ?? '127.0.0.1';
// Par défaut, `audits/` à la racine du dépôt (ignoré par git), quel que soit
// le dossier d'où l'API est lancée. AUDITR_DATA relatif part du dossier courant.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const dataDir = process.env.AUDITR_DATA ? resolve(process.env.AUDITR_DATA) : join(repoRoot, 'audits');

const events = createEventBus();
const service = new AuditService(new FileStore(dataDir), { onChange: events.publish });
const inspect = new InspectSessions();
const app = createApp({
  service,
  events,
  inspect,
  allowedHosts: host === '127.0.0.1' || host === 'localhost' ? ['127.0.0.1', 'localhost'] : [],
});

serve({ fetch: app.fetch, port, hostname: host }, () => {
  console.log(`auditr  API  http://${host}:${port}/api`);
  console.log(`        MCP  http://${host}:${port}/mcp`);
  console.log(`        données  ${dataDir}`);
});

// Une promesse rejetée sans gestionnaire ne doit pas arrêter le serveur. Playwright en
// laisse une quand il rejoue une archive HAR et qu'une navigation de cadre redirigée
// est interrompue (NavigationAbortedError, « maybe frame was detached? ») : la page,
// elle, est bien chargée. On la journalise et on continue.
process.on('unhandledRejection', (e) => {
  console.error('auditr : promesse rejetée sans gestionnaire (serveur maintenu)', e instanceof Error ? `${e.name}: ${e.message.split('\n')[0]}` : e);
});

// Ferme proprement les navigateurs ouverts par les inspections.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    await inspect.closeAll().catch(() => undefined);
    await closeSharedBrowser().catch(() => undefined);
    process.exit(0);
  });
}
