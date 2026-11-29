import { describe, expect, it } from 'vitest';
import {
  Crosswalk,
  getCriterion,
  getCrosswalk,
  getReferential,
  linksFrom,
  linksTo,
  listReferentials,
  Referential,
  type ReferentialId,
} from '../src/index.ts';

const IDS: ReferentialId[] = ['rgaa', 'wcag', 'raam', 'rgesn'];

/** Comptes de référence, issus des publications officielles. */
const EXPECTED = {
  rgaa: { version: '4.1.2', themes: 13, criteria: 106, tests: 258 },
  wcag: { version: '2.2', themes: 17, criteria: 86, tests: 0 },
  raam: { version: '1.1', themes: 15, criteria: 108, tests: 73 },
  rgesn: { version: '2024', themes: 9, criteria: 78, tests: 0 },
} as const;

/** Défauts connus des sources officielles (liens vers des entrées absentes du glossaire). */
const KNOWN_DANGLING_GLOSSARY: Record<string, string[]> = {
  rgaa: ['table-descriptions-techniques'],
};

describe.each(IDS)('%s', (id) => {
  const ref = getReferential(id);
  const exp = EXPECTED[id];

  it('respecte le schéma commun', () => {
    expect(() => Referential.parse(ref)).not.toThrow();
  });

  it('a les comptes officiels', () => {
    expect(ref.version).toBe(exp.version);
    expect(ref.themes).toHaveLength(exp.themes);
    expect(ref.criteria.filter((c) => !c.obsolete)).toHaveLength(exp.criteria);
    expect(ref.criteria.reduce((n, c) => n + c.tests.length, 0)).toBe(exp.tests);
  });

  it('a des identifiants uniques et des thèmes valides', () => {
    const ids = ref.criteria.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const themeIds = new Set(ref.themes.map((t) => t.id));
    for (const c of ref.criteria) expect(themeIds.has(c.themeId), c.id).toBe(true);
    for (const t of ref.themes) if (t.parentId) expect(themeIds.has(t.parentId)).toBe(true);
  });

  it('résout les renvois vers le glossaire', () => {
    const glossary = new Set(ref.glossary.map((g) => g.id));
    const refs = ref.criteria.flatMap((c) => [...c.glossaryRefs, ...c.tests.flatMap((t) => t.glossaryRefs)]);
    const dangling = [...new Set(refs.filter((g) => !glossary.has(g)))].sort();
    expect(dangling).toEqual(KNOWN_DANGLING_GLOSSARY[id] ?? []);
  });

  it('trace ses sources officielles', () => {
    expect(ref.sources.length).toBeGreaterThan(0);
    for (const s of ref.sources) expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a un statut de chaque nature indispensable', () => {
    const kinds = new Set(ref.statuses.map((s) => s.kind));
    for (const k of ['pass', 'fail', 'inapplicable', 'untested'] as const) expect(kinds.has(k)).toBe(true);
  });
});

describe('RGAA', () => {
  it('modélise le critère comme unité, les tests comme points de contrôle', () => {
    const c = getCriterion('rgaa', '1.1')!;
    expect(c.tests).toHaveLength(8);
    expect(c.tests[0].id).toBe('1.1.1');
    expect(c.tests[0].methodology).toMatch(/le test est validé/);
    expect(c.tests[4].conditions).toHaveLength(2);
  });

  it('chaque test a une méthodologie', () => {
    const missing = getReferential('rgaa').criteria.flatMap((c) => c.tests).filter((t) => !t.methodology);
    expect(missing.map((t) => t.id)).toEqual([]);
  });

  it('ne retient que des niveaux A et AA', () => {
    const levels = new Set(getReferential('rgaa').criteria.map((c) => c.level));
    expect([...levels].sort()).toEqual(['A', 'AA']);
  });
});

describe('WCAG', () => {
  it('conserve 4.1.1 comme obsolète pour les correspondances', () => {
    const c = getCriterion('wcag', '4.1.1')!;
    expect(c.obsolete).toBe(true);
    expect(c.level).toBeUndefined();
  });

  it('joint le document Understanding du W3C à chaque critère de succès', () => {
    const all = getReferential('wcag').criteria;
    expect(all.every((c) => c.understanding?.intent)).toBe(true);
    const u = getCriterion('wcag', '1.4.3')!.understanding!;
    expect(u.url).toBe('https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html');
    expect(u.brief).toMatch(/Goal/);
    expect(u.techniques).toMatch(/\[G18: [^\]]+\]\(https:\/\/www\.w3\.org\/WAI\/WCAG22\/Techniques\/general\/G18\)/);
    expect(u.failures).toMatch(/F24/);
    expect(u.testRules.map((r) => r.title)).toContain('Text has minimum contrast');
    // Ni images ni liens relatifs : le Markdown se lit hors du site du W3C.
    expect(JSON.stringify(all.map((c) => c.understanding))).not.toMatch(/!\[|\]\((?!https?:|glossary:|#)/);
  });

  it('imbrique règles et principes', () => {
    const t = getReferential('wcag').themes.find((t) => t.id === '1.4')!;
    expect(t.parentId).toBe('1');
  });
});

describe('RAAM', () => {
  it('porte la méthodologie au niveau du critère', () => {
    const ref = getReferential('raam');
    expect(ref.criteria.every((c) => c.methodology)).toBe(true);
    expect(ref.defaultScope).toBe('screen');
  });
});

describe('RGESN', () => {
  it("pondère comme le tableur officiel de l'Arcep (dénominateur 100,25)", () => {
    const total = getReferential('rgesn').criteria.reduce((s, c) => s + c.priority!.weight, 0);
    expect(total).toBe(100.25);
  });

  it("s'évalue à l'échelle du service", () => {
    expect(getReferential('rgesn').criteria.every((c) => c.scope === 'service')).toBe(true);
  });
});

describe('correspondances', () => {
  it('respecte le schéma', () => {
    expect(() => Crosswalk.parse(getCrosswalk())).not.toThrow();
  });

  it('relie RGAA 1.1 à WCAG 1.1.1 (officiel) et à axe image-alt (dérivé)', () => {
    expect(linksFrom('rgaa:1.1', 'implements').map((e) => e.to)).toContain('wcag:1.1.1');
    const axe = linksFrom('rgaa:1.1', 'automatable-by').find((e) => e.to === 'axe:image-alt');
    expect(axe).toMatchObject({ origin: 'derived', via: 'wcag:1.1.1' });
  });

  it('ne pointe que vers des critères WCAG existants', () => {
    const wcag = new Set(getReferential('wcag').criteria.map((c) => `wcag:${c.id}`));
    const targets = getCrosswalk().edges.filter((e) => e.to.startsWith('wcag:')).map((e) => e.to);
    expect(targets.filter((t) => !wcag.has(t))).toEqual([]);
  });

  it('retrouve les critères RAAM qui implémentent un critère WCAG', () => {
    expect(linksTo('wcag:1.1.1', 'implements').some((e) => e.from.startsWith('raam:'))).toBe(true);
  });
});

it("l'index liste les quatre référentiels", () => {
  expect(listReferentials().map((r) => r.id)).toEqual(IDS);
});
