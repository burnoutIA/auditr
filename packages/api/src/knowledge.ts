import {
  getCriterion,
  getReferential,
  linksFrom,
  listReferentials,
  type Criterion,
  type ReferentialId,
} from '@auditr/referentiels';

/**
 * Vues « connaissance » sur les référentiels : ce dont une IA ou un humain a
 * besoin pour évaluer un critère, sans avoir à recouper plusieurs fichiers.
 */

const REF_IDS = ['rgaa', 'wcag', 'raam', 'rgesn'] as const;
export const isReferentialId = (id: string): id is ReferentialId => (REF_IDS as readonly string[]).includes(id);

export function referentialOverview(id: ReferentialId) {
  const ref = getReferential(id);
  const { criteria, glossary, ...meta } = ref;
  return {
    ...meta,
    criteria: criteria.map((c) => ({
      id: c.id,
      themeId: c.themeId,
      title: c.title,
      level: c.level,
      priority: c.priority,
      tests: c.tests.length,
      obsolete: c.obsolete,
    })),
    glossarySize: glossary.length,
  };
}

export interface CriterionDetail {
  referential: { id: string; version: string; shortName: string };
  theme: { id: string; title: string } | undefined;
  criterion: Criterion;
  statuses: { code: string; label: string; kind: string }[];
  glossary: { id: string; term: string; definition: string }[];
  wcag: { id: string; title: string; level?: string }[];
  automation: { tool: string; rule: string; origin: string; via?: string }[];
}

export function criterionDetail(id: ReferentialId, criterionId: string): CriterionDetail | undefined {
  const ref = getReferential(id);
  const criterion = getCriterion(id, criterionId);
  if (!criterion) return undefined;
  const refs = new Set([...criterion.glossaryRefs, ...criterion.tests.flatMap((t) => t.glossaryRefs)]);
  const key = `${id}:${criterionId}`;
  const wcag = id === 'wcag' ? [] : linksFrom(key, 'implements').filter((e) => e.to.startsWith('wcag:'));
  const theme = ref.themes.find((t) => t.id === criterion.themeId);
  return {
    referential: { id: ref.id, version: ref.version, shortName: ref.shortName },
    theme: theme && { id: theme.id, title: theme.title },
    criterion,
    statuses: ref.statuses,
    glossary: ref.glossary.filter((g) => refs.has(g.id)),
    wcag: wcag.map((e) => {
      const sc = getCriterion('wcag', e.to.slice(5));
      return { id: e.to.slice(5), title: sc?.title ?? '', level: sc?.level };
    }),
    automation: linksFrom(key, 'automatable-by').map((e) => {
      const [tool, rule] = e.to.split(':');
      return { tool, rule, origin: e.origin, via: e.via };
    }),
  };
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    // « en-tête » doit répondre à « entete » comme à « en tête ».
    .replace(/[-‐‑]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ');

/** Recherche plein texte simple (titres, descriptions, tests), insensible aux accents. */
export function searchCriteria(id: ReferentialId | undefined, query: string, limit = 20) {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const ids = id ? [id] : listReferentials().map((r) => r.id);
  const hits: { referential: string; id: string; title: string; score: number }[] = [];
  for (const rid of ids) {
    for (const c of getReferential(rid).criteria) {
      if (c.obsolete) continue;
      const title = fold(c.title);
      const body = fold([c.description, c.verification, ...c.tests.map((t) => t.statement)].filter(Boolean).join(' '));
      let score = 0;
      for (const t of terms) {
        if (title.includes(t)) score += 3;
        else if (body.includes(t)) score += 1;
        else {
          score = 0;
          break;
        }
      }
      if (score) hits.push({ referential: rid, id: c.id, title: c.title, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function glossaryEntry(id: ReferentialId, termId: string) {
  return getReferential(id).glossary.find((g) => g.id === termId);
}

/**
 * Méthode officielle de plusieurs critères, pour next_to_evaluate : l'agent l'a sous les yeux
 * sans appel de plus. Textes des tests (conditions, méthodologie), cas particuliers, notes
 * techniques, méthode de vérification (RGESN), texte normatif et résumé du document Understanding
 * avec ses échecs documentés (WCAG), et les définitions du
 * glossaire qu'ils citent, une fois chacune. Au-delà du plafond (taille de réponse admise par
 * les clients MCP), les critères restants sont listés dans `omitted` : get_criterion les donne.
 */
export function criterionMethods(id: ReferentialId, criterionIds: string[], budget = 40_000) {
  const ref = getReferential(id);
  const terms = new Map(ref.glossary.map((g) => [g.id, g]));
  const methods: Record<string, unknown> = {};
  const glossary: Record<string, { term: string; definition: string }> = {};
  const omitted: string[] = [];
  let used = 0;
  for (const cid of [...new Set(criterionIds)]) {
    const c = getCriterion(id, cid);
    if (!c) continue;
    const method = {
      title: c.title,
      ...(c.description ? { description: c.description } : {}),
      ...(c.tests.length
        ? { tests: c.tests.map((t) => ({ id: t.id, statement: t.statement, conditions: t.conditions, methodology: t.methodology })) }
        : {}),
      ...(c.methodology ? { methodology: c.methodology } : {}),
      ...(c.particularCases.length ? { particularCases: c.particularCases } : {}),
      ...(c.technicalNotes.length ? { technicalNotes: c.technicalNotes } : {}),
      ...(c.applicability ? { applicability: c.applicability } : {}),
      ...(c.verification ? { verification: c.verification } : {}),
      // WCAG : l'essentiel du document Understanding (le reste, intention et techniques, par get_criterion).
      ...(c.understanding
        ? { understanding: { brief: c.understanding.brief, failures: c.understanding.failures, url: c.understanding.url } }
        : {}),
    };
    const refs = [...new Set([...c.glossaryRefs, ...c.tests.flatMap((t) => t.glossaryRefs)])].filter((k) => !glossary[k] && terms.has(k));
    const size = JSON.stringify(method).length + refs.reduce((n, k) => n + terms.get(k)!.definition.length, 0);
    if (used && used + size > budget) {
      omitted.push(cid);
      continue;
    }
    used += size;
    methods[cid] = method;
    for (const k of refs) glossary[k] = { term: terms.get(k)!.term, definition: terms.get(k)!.definition };
  }
  return { methods, glossary, omitted };
}
