import { readSourceJson } from '../fetch.ts';
import type { Criterion, Referential } from '../schema.ts';
import { SCHEMA_VERSION } from '../schema.ts';
import { rewriteAll, rewriteLinks, richList } from '../text.ts';
import { ACCESSIBILITY_STATUSES, maxLevel, parseWcagRef, buildGlossary, sourceFiles } from './common.ts';

/**
 * RGAA (DINUM). Structure source : topics → criteria → tests.
 * Le critère RGAA est l'unité d'évaluation ; ses tests (258 en 4.1.2) sont les
 * points de contrôle, chacun avec sa méthodologie officielle.
 */
export const RGAA_VERSION = '4.1.2';

export async function buildRgaa(): Promise<Referential> {
  const src = await readSourceJson('rgaa', 'criteres.json');
  const methodologies: Record<string, string> = await readSourceJson('rgaa', 'methodologies.json');
  const glossary: { glossary: { title: string; body: string }[] } = await readSourceJson('rgaa', 'glossaire.json');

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

      const tests = Object.entries(c.tests as Record<string, string[]>).map(([n, lines]) => {
        const testId = `${id}.${n}`;
        const testRefs = new Set<string>();
        const [statement, ...conditions] = rewriteAll(lines, testRefs);
        const methodology = methodologies[testId] ? rewriteAll([methodologies[testId].trim()], testRefs)[0] : undefined;
        testRefs.forEach((g) => refs.add(g));
        return { id: testId, number: n, statement, conditions, methodology, glossaryRefs: [...testRefs] };
      });

      const references = (c.references ?? []) as { wcag?: string[]; techniques?: string[] }[];
      const wcag = references.flatMap((r) => r.wcag ?? []).map(parseWcagRef);
      const techniques = references.flatMap((r) => r.techniques ?? []);

      criteria.push({
        id,
        number: id,
        themeId,
        title: title.text,
        // Le RGAA ne publie pas de niveau par critère : on retient le niveau le
        // plus exigeant parmi les critères de succès WCAG qu'il implémente.
        level: maxLevel(wcag.map((w) => w.level)),
        scope: 'page',
        tests,
        particularCases: rewriteAll(richList(c.particularCases), refs),
        technicalNotes: rewriteAll(richList(c.technicalNote), refs),
        references: { wcag: [...new Set(wcag.map((w) => w.num))], en301549: [], techniques },
        glossaryRefs: [...refs],
        url: `https://accessibilite.numerique.gouv.fr/methode/criteres-et-tests/#${id}`,
        obsolete: false,
      });
    }
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'rgaa',
    version: RGAA_VERSION,
    name: "Référentiel général d'amélioration de l'accessibilité",
    shortName: 'RGAA',
    publisher: 'DINUM',
    domain: 'accessibility',
    lang: 'fr',
    homepage: 'https://accessibilite.numerique.gouv.fr/',
    license: { name: 'Licence Ouverte 2.0', url: 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/' },
    sources: await sourceFiles('rgaa'),
    defaultScope: 'page',
    statuses: [...ACCESSIBILITY_STATUSES],
    scoring: {
      method: 'rgaa',
      description:
        "Taux global : un critère est conforme s'il est C ou NA sur toutes les pages de l'échantillon (et C sur au moins une), non conforme s'il est NC sur au moins une page ; taux = C / (C + NC). Taux moyen : moyenne des taux par page.",
    },
    themes,
    criteria,
    glossary: buildGlossary(glossary.glossary),
  };
}
