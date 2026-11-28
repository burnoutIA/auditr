import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, deflateSync } from 'node:zlib';
import { AuditService, MemoryStore } from '@auditr/core';
import { getReferential } from '@auditr/referentiels';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertWebUrl, cachePolicy, hostingFacts, mappingsFor, RGAA_4_1_2, scanAudit, Scanner, siteOf, toScanInput, type PageScan } from '../src/index.ts';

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

/** PNG uni de w × h pixels, pour une image bien plus définie que son affichage. */
function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x80);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BIG_PNG = png(400, 400);
const BIG_CSS = Array.from({ length: 200 }, (_, i) => `.inutile-${i} { color: #${(i * 4321).toString(16).padStart(6, '0').slice(0, 6)}; margin: ${i}px; }`).join('\n') + '\nh1 { color: #222; }';
const UNUSED_JS = Array.from({ length: 80 }, (_, i) => `function jamais${i}(a) { return a * ${i} + Math.sqrt(a + ${i}); }`).join('\n') + '\nwindow.sert = 1;';
// Page sobre en apparence : image redimensionnée, CSS sans compression ni cache, code inutilisé,
// script tiers, géolocalisation demandée au chargement, et défilement infini.
const ECO = (port: number) => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Fil</title>
<link rel="stylesheet" href="/big.css"><script src="/unused.js"></script><script src="http://localhost:${port}/tiers.js"></script></head>
<body><main><h1>Fil d’actualité</h1><img src="/big.png" width="40" height="40" alt="Vignette"><div id="feed" style="height:1500px"></div></main>
<script>
navigator.geolocation.getCurrentPosition(() => {}, () => {});
let n = 0;
addEventListener('scroll', () => {
  if (innerHeight + scrollY < document.documentElement.scrollHeight - 20 || n >= 10) return;
  n++;
  fetch('/more?' + n).then((r) => r.text()).then((t) => {
    const d = document.createElement('div');
    d.style.height = '1200px';
    d.textContent = t;
    document.querySelector('main').append(d);
  });
});
</script></body></html>`;

let server: Server;
let base: string;
let fixed = false;
const scanner = new Scanner();
let scan: PageScan;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/logo.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (req.url === '/hosted') return res.writeHead(200, { 'content-type': 'text/html', server: 'nginx', 'x-cache': 'HIT', 'alt-svc': 'h3=":443"; ma=86400', 'x-secret': 'non' }).end('ok');
    if (req.url === '/eco') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(ECO((server.address() as AddressInfo).port));
    if (req.url === '/big.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(BIG_PNG);
    if (req.url === '/big.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(BIG_CSS);
    if (req.url === '/unused.js') return res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=600' }).end(UNUSED_JS);
    if (req.url === '/tiers.js') return res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000' }).end('window.tiers = 1;');
    if (req.url?.startsWith('/more')) return res.writeHead(200, { 'content-type': 'text/plain' }).end('Encore des articles.');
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

describe('sobriété', () => {
  it('lit les en-têtes de cache et estime le domaine enregistrable', () => {
    expect(cachePolicy({ cacheControl: 'public, max-age=31536000' })).toBe('long');
    expect(cachePolicy({ cacheControl: 'max-age=600' })).toBe('short');
    expect(cachePolicy({ cacheControl: 'no-cache', etag: true })).toBe('revalidate');
    expect(cachePolicy({ etag: true })).toBe('revalidate');
    expect(cachePolicy({ cacheControl: 'no-store', etag: true })).toBe('none');
    expect(cachePolicy({ expires: 'Thu, 01 Jan 2099 00:00:00 GMT' })).toBe('long');
    expect(cachePolicy({})).toBe('none');
    expect(siteOf('www.service-public.gouv.fr')).toBe('service-public.gouv.fr');
    expect(siteOf('cdn.example.co.uk')).toBe('example.co.uk');
    expect(siteOf('static.lalandedefronsac.fr')).toBe('lalandedefronsac.fr');
  });

  it('relève réseau, cache, compression, code inutilisé, images, capteurs et défilement', async () => {
    const eco = await scanner.scan(`${base}/eco`, { sobriety: true });
    const s = eco.sobriety!;
    expect(s.hosts.find((h) => h.host === 'localhost')).toMatchObject({ party: 'third', requests: 1, protocols: ['http/1.1'] });
    expect(s.uncompressed.map((u) => u.url)).toContain(`${base}/big.css`);
    expect(s.notCached.find((u) => u.url === `${base}/big.css`)).toMatchObject({ cache: 'none' });
    expect(s.notCached.find((u) => u.url === `${base}/unused.js`)).toMatchObject({ cache: 'short' });
    expect(s.cache.long).toBe(1); // le script tiers
    const css = s.coverage.files.find((f) => f.url === `${base}/big.css`)!;
    expect(css.unused / css.total).toBeGreaterThan(0.9);
    const js = s.coverage.files.find((f) => f.url === `${base}/unused.js`)!;
    expect(js.unused / js.total).toBeGreaterThan(0.8);
    expect(s.images.oversized).toMatchObject([{ src: `${base}/big.png`, natural: [400, 400], rendered: [40, 40] }]);
    expect(s.images.oversized[0]!.bytes).toBeGreaterThan(100);
    expect(s.images.formats).toEqual({ png: 1 });
    expect(s.sensors.map((c) => c.api)).toContain('geolocation.getCurrentPosition');
    expect(s.scroll.keepsGrowing).toBe(true);
    expect(eco.metrics['scroll.requests']).toBeGreaterThanOrEqual(2);
    // Les mesures du chargement ne comptent pas ce que le défilement a chargé.
    expect(eco.metrics.requests).toBe(5);
  }, 60_000);

  it('relève les faits publics sur l’hébergement', async () => {
    const f = await hostingFacts(`${base}/hosted`);
    expect(f.status).toBe(200);
    expect(f.headers).toEqual({ server: 'nginx', 'x-cache': 'HIT', 'alt-svc': 'h3=":443"; ma=86400' });
    expect(f.http3).toBe(true);
    await expect(hostingFacts('file:///etc/passwd')).rejects.toThrow(/http/);
  });

  it('ne relève rien de plus sans le mode sobriété', () => {
    expect(scan.sobriety).toBeUndefined();
    expect(scan.metrics.requests).toBeGreaterThan(0);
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

  it('mesure chaque écran du service RGESN, sans proposition', async () => {
    const service = new AuditService(new MemoryStore());
    const audit = await service.createAudit({
      name: 'Service',
      referential: 'rgesn',
      sample: [{ name: 'Accueil', url: `${base}/` }, { name: 'Cookies', url: `${base}/cookies` }],
    });
    const [home, cookies] = audit.sample[0].screens;
    const reports = await scanAudit(service, audit.id, { scanner });
    expect(reports.map((r) => [r.screenId, r.ok, r.proposed])).toEqual([
      [home.id, true, 0],
      [cookies.id, true, 0],
    ]);
    const only = await scanAudit(service, audit.id, { scanner, screenIds: [cookies.id] });
    expect(only.map((r) => r.screenId)).toEqual([cookies.id]);
    const a = await service.getAudit(audit.id);
    expect(a.captures.map((c) => c.screenId)).toEqual([home.id, cookies.id]);
    expect(a.captures[0].metrics.transferBytes).toBeGreaterThan(0);
    expect(a.results).toEqual([]);
  }, 60_000);

  it('refuse le RAAM et un audit sans URL', async () => {
    const service = new AuditService(new MemoryStore());
    const raam = await service.createAudit({ name: 'Appli', referential: 'raam', sample: [{ name: 'Accueil' }] });
    await expect(scanAudit(service, raam.id, { scanner })).rejects.toThrow(/natives/);
    const rgaa = await service.createAudit({ name: 'Vide', referential: 'rgaa', sample: [{ name: 'Accueil' }] });
    await expect(scanAudit(service, rgaa.id, { scanner })).rejects.toThrow(/URL/);
    const rgesn = await service.createAudit({ name: 'Service', referential: 'rgesn' });
    await expect(scanAudit(service, rgesn.id, { scanner })).rejects.toThrow(/Aucun écran/);
  });
});
