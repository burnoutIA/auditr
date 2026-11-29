import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeSharedBrowser, compactComparison, compareNavigation, PageSession, type ComparedPage } from '../src/index.ts';

const NAV = (extra = '', contact = 'Contact') =>
  `<nav aria-label="Menu principal"><ul><li><a href="/a">Actualités</a></li><li><a href="/b">Démarches</a></li><li><a href="/c">${contact}</a></li>${extra}</ul></nav>`;
const FOOT = '<footer><ul><li><a href="/mentions">Mentions légales</a></li><li><a href="/plan">Plan du site</a></li><li><a href="/aide">Aide</a></li></ul></footer>';
const page = (title: string, body: string) =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font:16px sans-serif} nav{height:60px} .bas nav{margin-top:300px}</style></head><body>${body}</body></html>`;

const PAGES: Record<string, string> = {
  // Référence : en-tête avec le menu, contenu, pied.
  '/a': page('A', `<header>${NAV()}</header><main><h1>A</h1><p>Texte</p></main>${FOOT}`),
  // Même menu et même ordre ; lien « Contact » renommé.
  '/b': page('B', `<header>${NAV('', 'Nous joindre')}</header><main><h1>B</h1></main>${FOOT}`),
  // Menu déplacé plus bas et placé après le pied dans le code, avec un lien en plus.
  '/c': page('C', `<div class="bas"><main><h1>C</h1></main>${FOOT}<header>${NAV('<li><a href="/agenda">Agenda</a></li>')}</header></div>`),
};

let server: Server;
let base: string;
const pages: ComparedPage[] = [];
beforeAll(async () => {
  server = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGES[req.url ?? ''] ?? PAGES['/a']));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const p of ['/a', '/b', '/c']) {
    const s = await PageSession.open(`${base}${p}`);
    pages.push({ sampleId: p, name: `Page ${p.slice(1).toUpperCase()}`, nav: await s.navigation() });
    await s.close();
  }
}, 60_000);
afterAll(async () => {
  await closeSharedBrowser();
  server.close();
});

describe('comparaison des pages d’un ensemble', () => {
  it('relève les régions de navigation et leurs liens', () => {
    const kinds = pages[0]!.nav.regions.map((r) => (r.nestedIn ? `  ${r.kind}` : r.kind));
    expect(kinds).toEqual(['banner', '  navigation', 'contentinfo']);
    expect(pages[0]!.nav.regions[1]!.links.map((l) => l.path)).toEqual(['/a', '/b', '/c']);
  });

  it('dit si la navigation est à la même place, avec les mêmes liens, dans le même ordre', () => {
    const cmp = compareNavigation(pages);
    const header = cmp.regions.find((r) => r.reference.kind === 'banner')!;
    const [b, c] = header.pages;
    expect(b).toMatchObject({ name: 'Page B', found: true, samePlace: true, missingLinks: [], extraLinks: [], reordered: false });
    expect(c).toMatchObject({ name: 'Page C', found: true, samePlace: false, extraLinks: ['Agenda'] });
    expect(c!.delta!.y).toBeGreaterThan(200);
    // Sur C, l'en-tête vient après le pied dans le code.
    expect(cmp.relativeOrder.map((o) => o.same)).toEqual([true, true, false]);
  });

  it('repère une même destination nommée différemment, et l’aide au même endroit', () => {
    const cmp = compareNavigation(pages);
    expect(cmp.inconsistentNames).toEqual([
      { path: '/c', names: [{ name: 'contact', pages: ['Page A', 'Page C'] }, { name: 'nous joindre', pages: ['Page B'] }] },
    ]);
    expect(cmp.help.map((h) => h.items)).toEqual([['/c', '/aide'], ['/aide'], ['/aide', '/c']]);
    expect(cmp.helpSameOrder).toBe(true);
  });
});

describe('inventaire des écouteurs d’événements', () => {
  it('relève qui écoute quoi, et signale les cas à vérifier', async () => {
    const LISTEN = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Écouteurs</title></head><body>
      <div id="carte" style="width:100px;height:40px">Ouvrir</div>
      <button id="ok">OK</button>
      <select id="tri"><option>A</option><option>B</option></select>
      <span id="bulle">Aide</span>
      <svg width="40" height="40"><a xlink:href="#q" id="svglien"><rect width="40" height="40"/></a></svg>
      <script>
        document.addEventListener('keydown', (e) => { if (e.key === 's') document.title = 'raccourci'; });
        document.getElementById('carte').addEventListener('click', () => {});
        document.getElementById('ok').addEventListener('click', () => {});
        document.getElementById('tri').addEventListener('change', () => { location.hash = 'tri'; });
        document.getElementById('bulle').addEventListener('mouseenter', () => {});
        document.getElementById('svglien').addEventListener('click', () => {});
      </script></body></html>`;
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(LISTEN));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const inv = await s.listeners();
      expect(inv.flags.pageKeyListeners).toEqual([expect.objectContaining({ on: 'document', type: 'keydown', line: expect.any(Number) })]);
      expect(inv.flags.clickNotFocusable.map((e) => e.selector)).toEqual(['#carte']);
      expect(inv.flags.changeOnControl.map((e) => e.selector)).toEqual(['#tri']);
      expect(inv.flags.hoverWithoutFocus.map((e) => e.selector)).toEqual(['#bulle']);
      expect(inv.elements.find((e) => e.selector === '#ok')!.types).toEqual(['click']);
      expect(inv.details).toEqual([]);
      const ok = await s.listeners({ selector: 'button' });
      expect(ok.details[0]!.listeners[0]).toMatchObject({ type: 'click', handler: expect.stringContaining('=>') });
    } finally {
      await s.close();
      srv.close();
    }
  }, 60_000);
});

describe('parcours clavier à travers un cadre d’une autre origine', () => {
  it('traverse le cadre sans conclure à un piège', async () => {
    // Deux serveurs : deux origines différentes (ports distincts).
    const inner = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><html lang="fr"><title>Cadre</title><a href="/1">Un</a> <a href="/2">Deux</a> <a href="/3">Trois</a></html>'));
    await new Promise<void>((r) => inner.listen(0, '127.0.0.1', r));
    const innerUrl = `http://localhost:${(inner.address() as AddressInfo).port}/`;
    const outer = createServer((_q, res) =>
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><html lang="fr"><title>Page</title><a href="/a">Avant</a><iframe title="Cadre" src="${innerUrl}"></iframe><a href="/b">Après</a></html>`),
    );
    await new Promise<void>((r) => outer.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(outer.address() as AddressInfo).port}/`);
    try {
      const { steps, ended } = await s.keyboard({ max: 10 });
      expect(ended).not.toBe('trap');
      expect(steps.map((x) => x.name)).toEqual(['Avant', 'Cadre', 'Après']);
      expect(steps.find((x) => x.tag === 'iframe')!.framePresses).toBeGreaterThanOrEqual(2);
    } finally {
      await s.close();
      inner.close();
      outer.close();
    }
  }, 60_000);
});

describe('validation du code HTML', () => {
  it('valide le code source et le code généré', async () => {
    const HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Valider</title></head><body>
<main><p id="a">Texte</p></span><div id="app"></div></main>
<script>document.getElementById('app').innerHTML = '<p id="a">Ajouté par script</p>';</script></body></html>`;
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HTML));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const v = await s.validate();
      expect(v.validator).toMatch(/^html-validate \d/);
      // La balise orpheline n'existe que dans le source ; l'identifiant en double, ajouté par script, que dans le code généré.
      expect(v.source.byRule.map((r) => r.rule)).toContain('close-order');
      expect(v.source.byRule.map((r) => r.rule)).not.toContain('no-dup-id');
      expect(v.generated.byRule.map((r) => r.rule)).toContain('no-dup-id');
      expect(v.generated.byRule.map((r) => r.rule)).not.toContain('close-order');
      expect(v.generated.problems.find((p) => p.rule === 'no-dup-id')).toMatchObject({ line: expect.any(Number), excerpt: expect.stringContaining('id="a"') });
    } finally {
      await s.close();
      srv.close();
    }
  }, 60_000);
});

describe('validation : écarts avec la norme HTML', () => {
  it("n'exige pas de title sur une iframe (règle d'accessibilité, pas de validité)", async () => {
    const { validateHtml } = await import('../src/index.ts');
    const v = await validateHtml('<!doctype html><html lang="fr"><head><title>t</title></head><body><iframe src="https://example.org/"></iframe></body></html>');
    expect(v.errors).toBe(0);
  });
});

describe('parcours clavier : éléments hors champ', () => {
  it("ne compte pas comme visible le focus d'un lien poussé hors de l'écran", async () => {
    const HTML = `<!doctype html><html lang="fr"><title>Hors champ</title><style>a:focus{outline:3px solid blue}</style>
<nav style="position:absolute;left:-500px;width:300px"><a href="/1">Caché 1</a> <a href="/2">Caché 2</a></nav><main><a href="/v">Visible</a></main></html>`;
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HTML));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const { steps } = await s.keyboard({ max: 5 });
      expect(steps.map((x) => [x.name, x.focusVisible, !!x.offscreen])).toEqual([
        ['Caché 1', false, true],
        ['Caché 2', false, true],
        ['Visible', true, false],
      ]);
    } finally {
      await s.close();
      srv.close();
    }
  }, 60_000);
});

describe('parcours clavier : champ de date', () => {
  it('traverse les sous-champs d’un champ de date sans conclure à un piège', async () => {
    const HTML = `<!doctype html><html lang="fr"><title>Date</title><label for="d">Date</label><input id="d" type="date"><a href="/apres">Après</a></html>`;
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HTML));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const { steps, ended } = await s.keyboard({ max: 6 });
      expect(ended).not.toBe('trap');
      expect(steps.map((x) => x.name)).toEqual(expect.arrayContaining(['Date', 'Après']));
    } finally {
      await s.close();
      srv.close();
    }
  }, 60_000);
});

describe('dépendance au CSS (RGAA 10.3)', () => {
  it('relève ordre inversé, texte généré et image de fond sans texte', async () => {
    const HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>CSS</title><style>
      .col{display:flex;flex-direction:column-reverse;width:400px}
      .req::after{content:" (obligatoire)"} .ico::before{content:"\\e900";font-family:x}
      .logo{display:inline-block;width:40px;height:40px;background-image:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)}
    </style></head><body><div class="col"><p>Deuxième étape</p><p>Première étape</p></div>
      <label class="req" for="n">Nom</label><input id="n"><span class="ico"></span>
      <a href="/" class="logo" aria-label="Accueil"><span></span></a></body></html>`;
    const srv = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HTML));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const s = await PageSession.open(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`);
    try {
      const d = ((await s.variant('no-css')).report as any).cssDependence;
      expect(d.reordered[0]).toMatchObject({ first: { text: 'Deuxième étape' }, shownAbove: { text: 'Première étape' } });
      expect(d.reorderingRules[0].rules).toContain('flex-direction: column-reverse');
      expect(d.generatedText).toEqual(expect.arrayContaining([expect.objectContaining({ text: ' (obligatoire)', icon: false }), expect.objectContaining({ icon: true })]));
      expect(d.backgroundImages[0]).toMatchObject({ inControl: true, controlName: 'Accueil' });
    } finally {
      await s.close();
      srv.close();
    }
  }, 60_000);
});

describe('comparaison compacte', () => {
  it('ne détaille que les pages qui s’écartent de la référence', () => {
    const full = compareNavigation(pages, 0);
    const c = compactComparison(full);
    const total = c.regions.reduce((n, r) => n + r.consistentOn + r.differs.length, 0);
    expect(total).toBe(full.regions.reduce((n, r) => n + r.pages.length, 0));
    expect(c.regions.some((r) => r.differs.some((p) => p.name === 'Page C'))).toBe(true);
    expect(c.relativeOrder.every((o) => !o.same)).toBe(true);
  });
});
