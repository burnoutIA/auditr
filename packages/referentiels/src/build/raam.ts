import { readSourceJson } from '../fetch.ts';
import type { Criterion, Referential } from '../schema.ts';
import { SCHEMA_VERSION } from '../schema.ts';
import { rewriteAll, rewriteLinks, richList } from '../text.ts';
import { ACCESSIBILITY_STATUSES, parseWcagRef, buildGlossary, sourceFiles } from './common.ts';

/**
 * RAAM (Luxembourg, SIP). Structure proche du RGAA, mais la méthodologie est
 * publiée au niveau du critère (avec des sections iOS / Android) et seule une
 * partie des critères a des tests détaillés.
 */
export async function buildRaam(): Promise<Referential> {
  const pkg = await readSourceJson('raam', 'package.json');
  const src = await readSourceJson('raam', 'criteres.json');
  const methodologies: Record<string, string> = await readSourceJson('raam', 'methodologies.json');
  const glossary: { glossary: { title: string; body: string }[] } = await readSourceJson('raam', 'glossaire.json');
  const version = String(pkg.version).replace(/\.0$/, '');

  const themes: Referential['themes'] = [];
  const criteria: Criterion[] = [];

  for (const topic of src.topics) {
    const themeId = String(topic.number);
    themes.push({ id: themeId, number: themeId, title: topic.topic });

    for (const { criterium: c } of topic.criteria) {
      const id = `${topic.number}.${c.number}`;
      const refs = new Set<string>();
      const title = rewriteLinks(c.title);
      title.glossaryRefs.forEach((g) => refs.add(g));

      const tests = Object.entries((c.tests ?? {}) as Record<string, string[]>).map(([n, lines]) => {
        const testRefs = new Set<string>();
        const [statement, ...conditions] = rewriteAll(lines, testRefs);
        testRefs.forEach((g) => refs.add(g));
        return { id: `${id}.${n}`, number: n, statement, conditions, glossaryRefs: [...testRefs] };
      });

      const methodology = methodologies[id] ? rewriteAll([methodologies[id].trim()], refs)[0] : undefined;

      criteria.push({
        id,
        number: id,
        themeId,
        title: title.text,
        level: c.level,
        scope: 'screen',
        tests,
        methodology,
        particularCases: rewriteAll(richList(c.particularCases), refs),
        technicalNotes: rewriteAll(richList(c.technicalNote), refs),
        references: {
          wcag: [...new Set(((c.references?.wcag ?? []) as string[]).map((r) => parseWcagRef(r).num))],
          en301549: (c.references?.norm ?? []) as string[],
          techniques: [],
        },
        glossaryRefs: [...refs],
        obsolete: false,
      });
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'raam',
    version,
    name: "Référentiel d'évaluation de l'accessibilité des applications mobiles",
    shortName: 'RAAM',
    publisher: 'Service information et presse (Luxembourg)',
    domain: 'accessibility',
    lang: 'fr',
    homepage: 'https://accessibilite.public.lu/fr/raam1/',
    license: { name: 'CC BY 3.0 LU', url: 'https://creativecommons.org/licenses/by/3.0/lu/' },
    sources: await sourceFiles('raam'),
    defaultScope: 'screen',
    statuses: [...ACCESSIBILITY_STATUSES],
    scoring: {
      method: 'raam',
      description:
        "Même logique que le RGAA, appliquée aux écrans de l'application : taux = critères conformes / (conformes + non conformes).",
    },
    themes,
    criteria,
    glossary: buildGlossary(glossary.glossary),
  };
}
