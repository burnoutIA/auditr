import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeSharedBrowser, compareNavigation, PageSession, type ComparedPage } from '../src/index.ts';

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
