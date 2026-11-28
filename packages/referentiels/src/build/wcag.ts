import { readSourceJson } from '../fetch.ts';
import type { Criterion, Referential } from '../schema.ts';
import { SCHEMA_VERSION } from '../schema.ts';
import { htmlToMarkdown } from '../text.ts';
import { sourceFiles } from './common.ts';

/**
 * WCAG 2.2 (W3C). Hiérarchie : principes → règles (guidelines) → critères de
 * succès. Les deux premiers niveaux deviennent des thèmes imbriqués.
 * Le W3C ne publie pas de tests : les techniques suffisantes / échecs sont
 * conservées en références.
 */
export const WCAG_VERSION = '2.2';

const TR = 'https://www.w3.org/TR/WCAG22/';

/** Les liens de définition du W3C deviennent des liens glossaire. */
function wcagMarkdown(html: string): string {
  return htmlToMarkdown(html)
    .replace(/\]\(https:\/\/www\.w3\.org\/TR\/WCAG22\/#(dfn-[^)\s"]+)(?:\s+"[^"]*")?\)/g, '](glossary:$1)')
    .replace(/\s+"[^"]*"\)/g, ')');
}

function collectTechniques(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) node.forEach((n) => collectTechniques(n, out));
  else if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.technology === 'string') out.add(o.id);
    Object.values(o).forEach((v) => collectTechniques(v, out));
  }
}

export async function buildWcag(): Promise<Referential> {
  const src = await readSourceJson('wcag', 'wcag.json');
  const themes: Referential['themes'] = [];
  const criteria: Criterion[] = [];

  for (const p of src.principles) {
    themes.push({ id: p.num, number: p.num, title: p.handle, description: p.title });
    for (const g of p.guidelines) {
      themes.push({ id: g.num, number: g.num, title: g.handle, description: g.title, parentId: p.num });
      for (const sc of g.successcriteria) {
        const description = wcagMarkdown(sc.content);
        const techniques = new Set<string>();
        collectTechniques(sc.techniques, techniques);
        criteria.push({
          id: sc.num,
          number: sc.num,
          themeId: g.num,
          title: sc.handle,
          description,
          // 4.1.1 (retiré en 2.2) n'a plus de niveau dans la source.
          level: sc.level || undefined,
          scope: 'page',
          tests: [],
          particularCases: [],
          technicalNotes: [],
          references: { wcag: [], en301549: [], techniques: [...techniques] },
          glossaryRefs: [...new Set([...description.matchAll(/\(glossary:([^)]+)\)/g)].map((m) => m[1]))],
          url: `${TR}#${sc.id}`,
          obsolete: !(sc.versions as string[]).includes(WCAG_VERSION),
        });
      }
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'wcag',
    version: WCAG_VERSION,
    name: 'Web Content Accessibility Guidelines',
    shortName: 'WCAG',
    publisher: 'W3C',
    domain: 'accessibility',
    lang: 'en',
    homepage: 'https://www.w3.org/TR/WCAG22/',
    license: {
      name: 'W3C Document License',
      url: 'https://www.w3.org/copyright/document-license/',
    },
    sources: await sourceFiles('wcag'),
    defaultScope: 'page',
    statuses: [
      { code: 'passed', label: 'Satisfait', kind: 'pass' },
      { code: 'failed', label: 'Non satisfait', kind: 'fail' },
      { code: 'cantTell', label: 'Indéterminé', kind: 'partial' },
      { code: 'inapplicable', label: 'Non applicable', kind: 'inapplicable' },
      { code: 'untested', label: 'Non testé', kind: 'untested' },
    ],
    scoring: {
      method: 'wcag-em',
      description:
        "WCAG-EM : pas de taux officiel. Conformité au niveau visé (A, AA) si tous les critères de succès de ce niveau sont satisfaits ou non applicables sur l'échantillon.",
    },
    themes,
    criteria,
    glossary: src.terms.map((t: { id: string; name: string; definition: string }) => ({
      id: t.id,
      term: t.name,
      definition: wcagMarkdown(t.definition),
    })),
  };
}
