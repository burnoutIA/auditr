import { serve } from '@hono/node-server';
import { AuditService, FileStore } from '@auditr/core';
import { resolve } from 'node:path';
import { closeSharedBrowser } from '@auditr/scan';
import { createApp, createEventBus } from './app.ts';
import { InspectSessions } from './inspect.ts';

const port = Number(process.env.AUDITR_PORT ?? 4318);
// Par défaut, écoute uniquement en local : l'API n'a pas d'authentification.
const host = process.env.AUDITR_HOST ?? '127.0.0.1';
const dataDir = resolve(process.env.AUDITR_DATA ?? 'audits');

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

// Ferme proprement les navigateurs ouverts par les inspections.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    await inspect.closeAll().catch(() => undefined);
    await closeSharedBrowser().catch(() => undefined);
    process.exit(0);
  });
}
