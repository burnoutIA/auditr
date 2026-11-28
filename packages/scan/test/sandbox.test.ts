import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeSharedBrowser, PageSession } from '../src/index.ts';

const FORMS = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Formulaires</title></head><body><main>
<h1>Contact</h1>
<form id="natif" action="/send" method="post">
  <label for="e">Courriel</label><input id="e" type="email" name="email" required>
  <button id="b1">Envoyer</button>
</form>
<form id="js" novalidate>
  <label for="m">Message</label><input id="m" name="message" aria-describedby="m-err">
  <span id="m-err"></span>
  <button id="b2" type="submit">Envoyer le message</button>
  <div role="status" id="st"></div>
</form>
</main>
<script>
document.getElementById('js').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const m = document.getElementById('m');
  if (!m.value) { m.setAttribute('aria-invalid', 'true'); document.getElementById('m-err').textContent = 'Le message est obligatoire.'; m.focus(); return; }
  const b = document.getElementById('b2'); b.disabled = true; b.textContent = 'Envoi en cours…';
  try {
    const r = await fetch('/api/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: m.value }) });
    document.getElementById('st').textContent = r.ok ? 'Message envoyé.' : 'Échec de l’envoi, réessayez.';
  } catch { document.getElementById('st').textContent = 'Connexion perdue.'; }
  b.disabled = false; b.textContent = 'Envoyer le message';
});
</script></body></html>`;

const ORIENT = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Orientation</title>
<style>.tourne { display: none } @media (orientation: landscape) { main { display: none } .tourne { display: block } }</style></head>
<body><main><h1>Contenu principal</h1><p>Visible en portrait seulement.</p></main><p class="tourne">Tournez votre appareil</p>
<script>let x = 0; for (let i = 0; i < 8e7; i++) x += i; window.__x = x;</script></body></html>`;

let server: Server;
let base: string;
const posts: string[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method !== 'GET') {
      posts.push(`${req.method} ${req.url}`);
      return res.writeHead(200).end('reçu');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url?.startsWith('/orientation') ? ORIENT : FORMS);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30_000);
afterAll(async () => {
  await closeSharedBrowser();
  server.close();
});

describe('bac à sable des formulaires', () => {
  let s: PageSession;
  beforeAll(async () => {
    s = await PageSession.open(`${base}/`);
  }, 60_000);
  afterAll(() => s?.close());

  it('montre le contrôle natif du navigateur, sans rien envoyer', async () => {
    const { report } = (await s.submit({ selector: '#b1', holdMs: 0 })) as any;
    expect(report.stoppedInPage).toBe(true);
    expect(report.after.invalidFields).toEqual([expect.objectContaining({ name: 'email', valid: false, validationMessage: expect.any(String) })]);
  });

  it('relève le message d’erreur du script, sa liaison au champ et le focus', async () => {
    const { report } = (await s.submit({ selector: '#js', holdMs: 0 })) as any;
    expect(report.sent).toBe(false);
    expect(report.after.invalidFields[0]).toMatchObject({ name: 'message', ariaInvalid: 'true', describedBy: 'Le message est obligatoire.' });
    expect(report.after.appeared.map((t: any) => t.text)).toContain('Le message est obligatoire.');
    expect(report.after.focused.selector).toBe('#m');
  });

  it("retient l'envoi pour montrer l'attente, puis simule la réponse", async () => {
    await s.act({ action: 'fill', selector: '#m', value: 'Bonjour' });
    const { report, screenshots } = (await s.submit({ selector: '#b2', holdMs: 800 })) as any;
    expect(report.requests).toEqual([expect.objectContaining({ method: 'POST', fields: ['message'], answered: 'success', navigation: false })]);
    expect(report.pending.appeared.map((t: any) => t.text)).toContain('Envoi en cours…');
    expect(report.pending.busy.some((b: any) => b.why === 'désactivé')).toBe(true);
    expect(report.after.appeared).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Message envoyé.', live: true })]));
    expect(screenshots).toHaveLength(2);
  });

  it('simule une erreur du serveur', async () => {
    const { report } = (await s.submit({ selector: '#b2', respond: 'failure', holdMs: 0 })) as any;
    expect(report.after.liveRegions[0].text).toBe('Échec de l’envoi, réessayez.');
  });

  it('intercepte un envoi classique et le remplace par une page simulée', async () => {
    await s.act({ action: 'fill', selector: '#e', value: 'test@example.org' });
    const { report } = (await s.submit({ selector: '#b1', holdMs: 0 })) as any;
    expect(report.requests[0]).toMatchObject({ method: 'POST', navigation: true, fields: ['email'] });
    expect(report.after.navigated).toBe(true);
    expect(await s.page.title()).toBe('Envoi simulé');
  });

  it("n'a rien laissé partir vers le serveur", () => {
    expect(posts).toEqual([]);
  });
});

describe('inspect_act ne soumet jamais pour de vrai', () => {
  it('active le bac à sable avant un clic sur un bouton d’envoi', async () => {
    const s = await PageSession.open(`${base}/`);
    try {
      expect(s.sandbox.enabled).toBe(false);
      await s.act({ action: 'fill', selector: '#e', value: 'test@example.org' });
      const r = await s.act({ action: 'click', selector: '#b1' });
      expect(s.sandbox.enabled).toBe(true);
      expect((r as any).sandbox.intercepted).toBe(1);
      expect(posts).toEqual([]);
    } finally {
      await s.close();
    }
  }, 60_000);
});

describe('variantes orientation et appareil lent', () => {
  let s: PageSession;
  beforeAll(async () => {
    s = await PageSession.open(`${base}/orientation`);
  }, 60_000);
  afterAll(() => s?.close());

  it('compare portrait et paysage', async () => {
    const { report, screenshots } = (await s.variant('orientation')) as any;
    expect(report.portrait.matchesPortrait).toBe(true);
    expect(report.paysage.matchesPortrait).toBe(false);
    expect(report.onlyInPortrait.map((t: any) => t.text)).toContain('Contenu principal');
    expect(report.onlyInLandscape.map((t: any) => t.text)).toContain('Tournez votre appareil');
    expect(report.orientationRules).toEqual(expect.arrayContaining([expect.objectContaining({ selector: 'main', hides: true })]));
    expect(screenshots).toHaveLength(2);
    // Largeur lue dans l'en-tête PNG : les captures sont bien en mobile, pas en rendu bureau.
    const width = (png: Uint8Array) => Buffer.from(png).readUInt32BE(16);
    expect(screenshots.map(width)).toEqual([390, 844]);
    expect(s.page.viewportSize()).toEqual({ width: 1280, height: 800 });
  });

  it('recharge la page avec un processeur ralenti et compare', async () => {
    const { report, screenshots } = (await s.variant('slow-device', { cpuRate: 4, network: 'none' })) as any;
    expect(report.conditions.cpuRate).toBe(4);
    expect(report.slow.longTasks.count).toBeGreaterThanOrEqual(1);
    expect(report.slow.longTasks.longestMs).toBeGreaterThan(report.normal.longTasks.longestMs);
    expect(report.normal.fcpMs).toBeGreaterThan(0);
    expect(screenshots).toHaveLength(2);
  }, 90_000);
});
