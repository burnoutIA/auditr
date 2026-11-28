import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuditService, MemoryStore } from '@auditr/core';
import { getReferential } from '@auditr/referentiels';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertWebUrl, mappingsFor, RGAA_4_1_2, scanAudit, Scanner, toScanInput, type PageScan } from '../src/index.ts';

// Page volontairement fautive : chaque défaut est attendu dans les propositions.
const BAD = `<!doctype html><html><head><meta charset="utf-8"><title>Mairie de test</title></head><body>
<header><a href="/"><img src="/logo.png" width="160" height="40" id="logo"></a></header>
<main><h1>Bienvenue</h1>
<p style="color:#aaa;background:#fff">Texte peu contrasté.</p>
<form><input type="text" id="nom"></form>
<iframe src="about:blank"></iframe>
</main></body></html>`;
const GOOD = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Corrigé</title></head><body>
<header><a href="/"><img src="/logo.png" width="160" height="40" alt="Mairie de test, accueil"></a></header>
<main><h1>Bienvenue</h1><p>Texte lisible.</p><form><label for="nom">Nom</label><input type="text" id="nom"></form></main></body></html>`;
// Bandeau de consentement fixe, avec un bouton sans intitulé : axe doit le voir, la capture le masquer.
const COOKIES = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Cookies</title></head><body>
<main><h1>Accueil</h1><p>Contenu.</p></main>
<div id="cookie-notice" style="position:fixed;bottom:0;left:0;right:0;height:120px;background:#222;color:#fff">
Nous utilisons des cookies. <button id="ok"></button></div></body></html>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let server: Server;
let base: string;
let fixed = false;
const scanner = new Scanner();
let scan: PageScan;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/logo.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (req.url === '/cookies') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(COOKIES);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fixed ? GOOD : BAD);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  scan = await scanner.scan(`${base}/`);
}, 60_000);

afterAll(async () => {
  await scanner.close();
  server.close();
});

describe('correspondances', () => {
  it('ne vise que des critères et tests RGAA 4.1.2 existants', () => {
    const ref = getReferential('rgaa');
    for (const [rule, maps] of Object.entries(RGAA_4_1_2)) {
      for (const m of maps) {
        const c = ref.criteria.find((x) => x.id === m.criterionId);
        expect(c, `${rule} → ${m.criterionId}`).toBeDefined();
        if (m.testId) expect(c!.tests.some((t) => t.id === m.testId), `${rule} → ${m.testId}`).toBe(true);
        expect(m.confidence).toBeGreaterThan(0);
        expect(m.confidence).toBeLessThan(1);
      }
    }
  });

  it('utilise les tags officiels pour le WCAG et rien pour le RGESN', () => {
    expect(mappingsFor(getReferential('wcag'), 'image-alt').map((m) => m.criterionId)).toContain('1.1.1');
    expect(mappingsFor(getReferential('rgesn'), 'image-alt')).toEqual([]);
  });

  it('refuse ce qui n’est pas une page web', () => {
    expect(() => assertWebUrl('file:///etc/passwd')).toThrow(/http/);
    expect(() => assertWebUrl('pas une url')).toThrow(/invalide/);
  });
});

describe('scan d’une page', () => {
  it('masque le bandeau cookies pour la capture, mais l’audite', async () => {
    const page = await scanner.scan(`${base}/cookies`);
    expect(page.hiddenOverlays).toEqual(['Bandeau de consentement aux cookies (#cookie-notice)']);
    // Le bouton sans intitulé du bandeau est bien relevé par axe.
    expect(page.axe.violations.some((v) => v.rule === 'button-name')).toBe(true);
    // Messages d'axe en français.
    expect(page.axe.violations.find((v) => v.rule === 'button-name')!.help).toMatch(/bouton|intitulé|texte/i);
  });

  it('capture la page et situe les nœuds fautifs', () => {
    expect(scan.title).toBe('Mairie de test');
    expect(Buffer.from(scan.screenshot.subarray(1, 4)).toString()).toBe('PNG');
    expect(scan.metrics.requests).toBeGreaterThanOrEqual(2);
    const img = scan.axe.violations.find((v) => v.rule === 'image-alt')!;
    expect(img.nodes[0].box).toMatchObject({ width: 160, height: 40 });
  });

  it('propose des non-conformités RGAA au bon test, avec preuves sur la capture', () => {
    const { input } = toScanInput(scan, getReferential('rgaa'), { sampleId: 's_1' });
    const got = input.results!.map((r) => `${r.criterionId}/${r.testId ?? '-'}`).sort();
    expect(got).toEqual(expect.arrayContaining(['1.1/1.1.1', '11.1/11.1.1', '2.1/2.1.1', '3.2/-', '8.3/8.3.1']));
    const r11 = input.results!.find((r) => r.criterionId === '1.1')!;
    expect(r11.status).toBe('NC');
    expect(r11.author).toMatchObject({ origin: 'tool', name: 'axe-core' });
    expect(r11.comment).toMatch(/décorative/);
    expect(r11.evidence!.find((e) => e.kind === 'selector')).toMatchObject({ captureId: '$capture' });
  });

  it('propose des échecs WCAG via les tags officiels', () => {
    const { input } = toScanInput(scan, getReferential('wcag'), { sampleId: 's_1' });
    expect(input.results!.find((r) => r.criterionId === '1.1.1')?.status).toBe('failed');
  });

  it('ne propose que les critères audités', () => {
    const { input } = toScanInput(scan, getReferential('rgaa'), { sampleId: 's_1', criteria: new Set(['1.1']) });
    expect(input.results!.map((r) => r.criterionId)).toEqual(['1.1']);
  });
});

describe('scan d’un audit', () => {
  it('enregistre captures et propositions, puis un nouveau scan remplace ce qui a été corrigé', async () => {
    const service = new AuditService(new MemoryStore());
    const audit = await service.createAudit({
      name: 'Mairie',
      referential: 'rgaa',
      sample: [{ name: 'Accueil', url: `${base}/` }, { name: 'Sans URL' }],
    });
    const first = await scanAudit(service, audit.id, { scanner });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ ok: true });
    expect(first[0].proposed).toBeGreaterThanOrEqual(5);
    const img = await service.getCaptureImage(audit.id, first[0].captureId!);
    expect(img.length).toBeGreaterThan(100);

    fixed = true;
    const second = await scanAudit(service, audit.id, { scanner });
    fixed = false;
    expect(second[0].superseded).toBe(first[0].proposed);
    expect(second[0].proposed).toBe(0);
    expect((await service.getSummary(audit.id)).pending).toBe(0);
  }, 60_000);

  it('signale une page injoignable sans arrêter le reste', async () => {
    const service = new AuditService(new MemoryStore());
    const audit = await service.createAudit({
      name: 'Mixte',
      referential: 'wcag',
      sample: [{ name: 'Cassée', url: 'http://127.0.0.1:1/' }, { name: 'Accueil', url: `${base}/` }],
    });
    const reports = await scanAudit(service, audit.id, { scanner, timeoutMs: 5_000 });
    expect(reports.map((r) => r.ok)).toEqual([false, true]);
    expect(reports[0].error).toBeTruthy();
  }, 60_000);

  it('refuse le RAAM et un audit sans URL', async () => {
    const service = new AuditService(new MemoryStore());
    const raam = await service.createAudit({ name: 'Appli', referential: 'raam', sample: [{ name: 'Accueil' }] });
    await expect(scanAudit(service, raam.id, { scanner })).rejects.toThrow(/natives/);
    const rgaa = await service.createAudit({ name: 'Vide', referential: 'rgaa', sample: [{ name: 'Accueil' }] });
    await expect(scanAudit(service, rgaa.id, { scanner })).rejects.toThrow(/URL/);
  });
});
