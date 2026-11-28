import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeSharedBrowser, PageSession } from '../src/index.ts';

// Page « application » : tout le contenu est rendu par JavaScript après chargement.
const SPA = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Appli</title>
<style>
  a:focus { outline: 3px solid blue; }
  .nofocus:focus { outline: none; }
  .wide { width: 900px; }
  .clip { height: 1.3em; overflow: hidden; width: 170px; }
</style></head><body><div id="app"></div>
<script>
setTimeout(() => {
  document.getElementById('app').innerHTML = \`
    <header><nav aria-label="Menu principal"><a href="/a">Accueil</a> <a class="nofocus" href="/b">Contact</a></nav></header>
    <main>
      <h1>Démarches</h1>
      <p style="font-size:28px;font-weight:700">Faux titre</p>
      <img src="/x.png" alt="" width="40" height="40">
      <img src="/y.png" width="80" height="40">
      <p>Lire l'article : <a href="/1">lire la suite</a> · <a href="/2">lire la suite</a></p>
      <form><label for="n">Nom</label><input id="n" required><input id="p" placeholder="Prénom"><button></button></form>
      <div class="wide">Bloc trop large</div>
      <div class="clip">Texte qui sera coupé</div>
      <p lang="en">Hello world</p>
    </main>\`;
}, 150);
</script></body></html>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let server: Server;
let s: PageSession;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.endsWith('.png')) return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(SPA);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s = await PageSession.open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
}, 60_000);
afterAll(async () => {
  await s?.close();
  await closeSharedBrowser();
  server.close();
});

describe('inspection d’une page rendue par JavaScript', () => {
  it('inventorie les images avec ce que reçoit le lecteur d’écran', async () => {
    const imgs = (await s.collect('images')) as any[];
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toMatchObject({ alt: '', ax: { ignored: true } });
    expect(imgs[1].alt).toBeNull();
    expect(imgs[1].box).toMatchObject({ width: 80, height: 40 });
  });

  it('repère les liens ambigus et les faux titres', async () => {
    const links = (await s.collect('links')) as any[];
    expect(links.filter((l) => l.ax?.name === 'lire la suite')).toHaveLength(2);
    const { headings, lookLikeHeadings } = (await s.collect('headings')) as any;
    expect(headings.map((h: any) => h.text)).toEqual(['Démarches']);
    expect(lookLikeHeadings.map((h: any) => h.text)).toContain('Faux titre');
  });

  it('décrit les champs et leurs étiquettes calculées', async () => {
    const { fields, buttons } = (await s.collect('forms')) as any;
    expect(fields.find((f: any) => f.id === 'n').ax.name).toBe('Nom');
    expect(fields.find((f: any) => f.id === 'p')).toMatchObject({ labels: [], placeholder: 'Prénom' });
    expect(buttons[0].ax.name ?? '').toBe('');
  });

  it("expose l'arbre d'accessibilité calculé : rôles, noms, états", async () => {
    const { nodes } = await s.accessibilityTree();
    const find = (role: string, name?: string) => nodes.find((n) => n.role === role && (name === undefined || n.name === name));
    expect(find('navigation', 'Menu principal')).toBeDefined();
    expect(find('heading', 'Démarches')?.props).toMatchObject({ level: 1 });
    expect(find('textbox', 'Nom')?.props).toMatchObject({ required: true });
    expect(find('textbox', 'Prénom')).toBeDefined(); // nom calculé depuis le placeholder
    expect(nodes.some((n) => n.role === 'button' && !n.name)).toBe(true);
    // L'image décorative (alt="") n'est pas exposée ; l'autre l'est, sans nom.
    expect(nodes.filter((n) => n.role === 'image')).toHaveLength(1);
    expect(find('link', 'Accueil')?.box).toBeDefined();
  });

  it('parcourt la page au clavier et détecte un focus invisible', async () => {
    const { steps } = await s.keyboard({ max: 10 });
    expect(steps[0]).toMatchObject({ name: 'Accueil', focusVisible: true });
    expect(steps[1]).toMatchObject({ name: 'Contact', focusVisible: false });
  });

  it('teste la page à 320 px et avec les espacements de texte', async () => {
    const reflow = (await s.variant('reflow-320')).report as any;
    expect(reflow.horizontalScroll).toBe(true);
    expect(reflow.offenders.some((o: any) => o.text === 'Bloc trop large')).toBe(true);
    const spacing = (await s.variant('text-spacing')).report as any;
    expect(spacing.newlyClipped.some((c: any) => /coupé/.test(c.text))).toBe(true);
    const noCss = await s.variant('no-css');
    expect((noCss.report as any).linearText).toContain('Démarches');
    // La page est remise en état.
    expect(await s.evaluate('return document.styleSheets[0].disabled')).toBe(false);
  });

  it('exécute du code et agit sur la page', async () => {
    expect(await s.evaluate('return document.querySelectorAll("a").length')).toBe(4);
    const [lang] = (await s.query('[lang="en"]')) as any[];
    expect(lang.text).toBe('Hello world');
    const r = await s.act({ action: 'focus', selector: '#n' });
    expect((r.focused as any).name).toBe('Nom');
  });
});

describe('réseau et sobriété dans une session', () => {
  it('donne les requêtes déclenchées depuis un repère', async () => {
    const first = await s.networkSince();
    expect(first.entries.map((e) => e.type)).toEqual(expect.arrayContaining(['document', 'image']));
    await s.page.evaluate(() => fetch('/x.png?suggestion=a').then((r) => r.arrayBuffer()));
    await expect.poll(async () => (await s.networkSince(first.mark)).entries.length).toBe(1);
    const next = await s.networkSince(first.mark);
    expect(next.entries.map((e) => e.url)).toEqual([expect.stringContaining('/x.png?suggestion=a')]);
    expect(next.entries[0]).toMatchObject({ type: 'fetch', party: 'first', cache: 'none' });
  });

  it("relève l'inventaire de sobriété de la page dans son état", async () => {
    const inv = await s.sobriety();
    expect(inv.images.total).toBeGreaterThanOrEqual(2);
    expect(inv.coverage.js.total).toBeGreaterThan(0);
    expect(inv.scroll.keepsGrowing).toBe(false);
    expect(inv.sensors).toEqual([]);
  }, 30_000);
});
