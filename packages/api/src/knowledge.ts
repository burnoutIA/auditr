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
