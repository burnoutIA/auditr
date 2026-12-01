import { mkdtemp, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditService, FileStore } from '@auditr/core';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PageSession, scanAudit, Scanner } from '../src/index.ts';

// Le titre visible n'existe qu'une fois le script exécuté : la relecture doit servir le script aussi.
const PAGE = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Figée</title>
<script src="/app.js" defer></script></head><body><main><h1 id="t">Avant script</h1>
<a href="/autre">Autre page</a></main></body></html>`;
const OTHER = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Autre</title></head><body><main><h1>Autre</h1></main></body></html>`;

let dir: string;
let url: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'auditr-replay-'));
  const server = createServer((req, res) => {
    if (req.url === '/app.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end("document.getElementById('t').textContent = 'Rendu par le script';");
    if (req.url === '/autre') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(OTHER);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  // Archives des deux pages, puis le site disparaît : tout doit venir des archives.
  const browser = await chromium.launch();
  for (const [name, target] of [['accueil.har', url], ['autre.har', `${url}autre`]]) {
    const context = await browser.newContext({ recordHar: { path: join(dir, 'audit-figee.assets', name) } });
    const page = await context.newPage();
    await page.goto(target, { waitUntil: 'load' });
    await context.close();
  }
  await browser.close();
  await new Promise((r) => server.close(r));
}, 60_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

describe('pages figées (archives HAR rejouées sans réseau)', () => {
  it('scanne et inspecte la page de l’archive, scripts compris, site éteint', async () => {
    const service = new AuditService(new FileStore(dir));
    const audit = await service.createAudit({ name: 'Figée', referential: 'rgaa', sample: [{ name: 'Accueil', url, archive: 'accueil.har' }, { name: 'Autre', url: `${url}autre`, archive: 'autre.har' }] });
    // Le service range les pièces sous l'identifiant qu'il génère : on y déplace les archives.
    await rename(join(dir, 'audit-figee.assets'), join(dir, `${audit.id}.assets`));

    const replay = await service.replayArchives(audit.id);
    expect(replay).toHaveLength(2);

    const scanner = new Scanner();
    try {
      const [report] = await scanAudit(service, audit.id, { scanner, sampleIds: [audit.sample[0].id] });
      expect(report.ok).toBe(true);
    } finally {
      await scanner.close();
    }

    const s = await PageSession.open(url, { replay });
    try {
      expect(await s.page.textContent('#t')).toBe('Rendu par le script');
      // Une autre page de l'échantillon reste dans les archives ; le reste échoue, hors ligne.
      expect((await s.goto(`${url}autre`)).title).toBe('Autre');
      await expect(s.goto(`${url}absente`)).rejects.toThrow();
    } finally {
      await s.close();
    }
  }, 90_000);

  it('signale une archive manquante', async () => {
    const service = new AuditService(new FileStore(dir));
    const audit = await service.createAudit({ name: 'Sans archive', referential: 'rgaa', sample: [{ name: 'Accueil', url, archive: 'absente.har' }] });
    await expect(service.replayArchives(audit.id)).rejects.toThrow(/introuvable/);
  });
});
