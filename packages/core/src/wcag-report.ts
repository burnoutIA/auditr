import type { Referential, StatusKind } from '@auditr/referentiels';
import type { Evaluation } from './evaluate.ts';
import { latestResults, resultKey } from './evaluate.ts';
import type { Audit, DeclarationInfo, Finding, Result, SampleItem } from './model.ts';
import type { WcagScores } from './scoring.ts';
import type { Readiness } from './deliverables.ts';

/**
 * Livrables WCAG d'un audit finalisé, selon la méthode WCAG-EM du W3C :
 * - l'évaluation au format de l'outil officiel WCAG-EM Report Tool du W3C
 *   (JSON-LD, résultats EARL), que l'auditeur ouvre dans cet outil
 *   (« Open evaluation ») pour relire, compléter et publier le rapport ;
 * - un rapport en Markdown qui suit l'étape 5 de WCAG-EM.
 *
 * Le format JSON-LD reprend le contexte d'export de l'outil du W3C
 * (`src/data/jsonld/appContext.js` du dépôt w3c/wai-wcag-em-report-tool).
 * Les critères y sont identifiés par leur ancre dans la recommandation WCAG
 * (`WCAG22:non-text-content`), tirée de l'URL que donne le wcag.json officiel.
 */

export const WCAG_EM_FILE = 'evaluation-wcag-em.json';

/** Un critère de succès : son résultat pour le site et pour chaque page. */
export interface WcagEmLine {
  id: string;
  title: string;
  level: string;
  /** Ancre dans la recommandation (`non-text-content`). */
  anchor: string;
  outcome: EarlOutcome;
  pages: { sampleId: string; name: string; outcome: EarlOutcome; comment?: string }[];
  findings: Pick<Finding, 'title' | 'description' | 'impact' | 'recommendation' | 'severity'>[];
}

export type EarlOutcome = 'passed' | 'failed' | 'cantTell' | 'inapplicable' | 'untested';

export interface WcagDeliverables {
  method: 'wcag-em';
  readiness: Readiness;
  scores: WcagScores;
  wcagVersion: string;
  lines: WcagEmLine[];
  structuredSample: { name: string; url?: string }[];
  randomSample: { name: string; url?: string }[];
  /** Champs WCAG-EM non renseignés, signalés dans le rapport. */
  missing: string[];
  report: string;
  /** Évaluation au format de l'outil WCAG-EM Report Tool (JSON-LD). */
  evaluation: Record<string, unknown>;
}

const OUTCOME: Record<StatusKind, EarlOutcome> = { pass: 'passed', fail: 'failed', partial: 'cantTell', inapplicable: 'inapplicable', untested: 'untested' };
const EARL_TYPE: Record<EarlOutcome, string> = { passed: 'Pass', failed: 'Fail', cantTell: 'CannotTell', inapplicable: 'NotApplicable', untested: 'NotTested' };
const LABEL: Record<EarlOutcome, string> = { passed: 'Satisfait', failed: 'Non satisfait', cantTell: 'Indéterminé', inapplicable: 'Non applicable', untested: 'Non testé' };

/** Contexte d'export de l'outil WCAG-EM Report Tool du W3C (appContext.js, version 4). */
const EXPORT_CONTEXT = {
  reporter: 'http://github.com/w3c/wai-wcag-em-report-tool/',
  wcagem: 'http://www.w3.org/TR/WCAG-EM/#',
  Evaluation: 'wcagem:procedure',
  defineScope: 'wcagem:step1',
  scope: 'wcagem:step1a',
  step1b: { '@id': 'wcagem:step1b', '@type': '@id' },
  conformanceTarget: 'step1b',
  accessibilitySupportBaseline: 'wcagem:step1c',
  additionalEvaluationRequirements: 'wcagem:step1d',
  exploreTarget: 'wcagem:step2',
  essentialFunctionality: 'wcagem:step2b',
  pageTypeVariety: 'wcagem:step2c',
  technologiesReliedUpon: 'wcagem:step2d',
  selectSample: 'wcagem:step3',
  structuredSample: 'wcagem:step3a',
  randomSample: 'wcagem:step3b',
  Website: 'wcagem:website',
  Webpage: 'wcagem:webpage',
  auditSample: 'wcagem:step4',
  reportFindings: 'wcagem:step5',
  documentSteps: 'wcagem:step5a',
  commissioner: 'wcagem:commissioner',
  evaluator: 'wcagem:evaluator',
  evaluationSpecifics: 'wcagem:step5b',
  WCAG: 'http://www.w3.org/TR/WCAG/#',
  WCAG20: 'http://www.w3.org/TR/WCAG20/#',
  WCAG21: 'http://www.w3.org/TR/WCAG21/#',
  WAI: 'http://www.w3.org/WAI/',
  A: 'WAI:WCAG2A-Conformance',
  AA: 'WAI:WCAG2AA-Conformance',
  AAA: 'WAI:WCAG2AAA-Conformance',
  wcagVersion: 'WAI:standards-guidelines/wcag/#versions',
  reportToolVersion: 'wcagem:reportToolVersion',
  earl: 'http://www.w3.org/ns/earl#',
  Assertion: 'earl:Assertion',
  TestMode: 'earl:TestMode',
  TestCriterion: 'earl:TestCriterion',
  TestCase: 'earl:TestCase',
  TestRequirement: 'earl:TestRequirement',
  TestSubject: 'earl:TestSubject',
  TestResult: 'earl:TestResult',
  OutcomeValue: 'earl:OutcomeValue',
  Pass: 'earl:Pass',
  Fail: 'earl:Fail',
  CannotTell: 'earl:CannotTell',
  NotApplicable: 'earl:NotApplicable',
  NotTested: 'earl:NotTested',
  assertedBy: 'earl:assertedBy',
  mode: 'earl:mode',
  result: 'earl:result',
  subject: 'earl:subject',
  test: 'earl:test',
  outcome: 'earl:outcome',
  dcterms: 'http://purl.org/dc/terms/',
  title: 'dcterms:title',
  description: 'dcterms:description',
  summary: 'dcterms:summary',
  date: 'dcterms:date',
  hasPart: 'dcterms:hasPart',
  isPartOf: 'dcterms:isPartOf',
  id: '@id',
  type: '@type',
  language: '@language',
};

const frDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const blank = (v: string | undefined, label: string) => (v && v.trim() ? v.trim() : `[${label}]`);
const one = (s: string) => s.replace(/\s+/g, ' ').trim();

function infoOf(audit: Audit): DeclarationInfo {
  return audit.declaration ?? { technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] };
}

/** Ancre du critère dans la recommandation, depuis l'URL officielle (`…/WCAG22/#non-text-content`). */
export function wcagAnchor(url: string | undefined, id: string): string {
  const hash = url?.split('#')[1];
  if (!hash) throw new Error(`Critère WCAG ${id} sans ancre dans son URL officielle`);
  return hash;
}

function evaluationDate(audit: Audit): string {
  const info = infoOf(audit);
  if (info.establishedOn) return info.establishedOn;
  return audit.results.reduce((m, r) => ((r.review.at ?? r.createdAt) > m ? (r.review.at ?? r.createdAt) : m), audit.createdAt).slice(0, 10);
}

/** Échantillon aléatoire (étape 3.e) : les pages tirées au hasard ; les autres forment l'échantillon structuré. */
const isRandom = (s: SampleItem) => s.pageType === 'random';

export function wcagEmLines(audit: Audit, ref: Referential, ev: Evaluation): WcagEmLine[] {
  const latest = latestResults(audit);
  return ev.criteria.map((c) => {
    const pages = audit.sample.map((s) => {
      const r: Result | undefined = latest.get(resultKey({ sampleId: s.id, criterionId: c.id }));
      return { sampleId: s.id, name: s.name, outcome: OUTCOME[ev.bySample.get(s.id)?.get(c.id) ?? 'untested'], comment: r?.comment?.trim() || undefined };
    });
    const findings = audit.findings
      .filter((f) => f.criterionIds.includes(c.id) && f.review.state !== 'rejected' && f.state !== 'fixed')
      .map(({ title, description, impact, recommendation, severity }) => ({ title, description, impact, recommendation, severity }));
    return { id: c.id, title: c.title, level: c.level ?? 'A', anchor: wcagAnchor(c.url, c.id), outcome: OUTCOME[ev.overall.get(c.id) ?? 'untested'], pages, findings };
  });
}

/** Champs WCAG-EM attendus et non renseignés. */
function missingFields(audit: Audit): string[] {
  const info = infoOf(audit);
  const m: string[] = [];
  if (!info.scopeDescription?.trim()) m.push('Périmètre évalué (1.a)');
  if (!info.testEnvironment.length) m.push('Base de compatibilité avec les technologies d’assistance (1.c)');
  if (!info.essentialFunctionality?.trim()) m.push('Fonctionnalités essentielles (2.b)');
  if (!info.pageTypeVariety?.trim()) m.push('Variété des types de pages (2.c)');
  if (!info.technologies.length) m.push('Technologies sur lesquelles repose le site (2.d)');
  if (!audit.sample.some(isRandom)) m.push('Échantillon aléatoire (3.e)');
  if (!info.auditor?.trim()) m.push('Évaluateur');
  if (!info.organisation?.trim()) m.push('Commanditaire');
  return m;
}

/**
 * Description d'un résultat pour l'outil du W3C : le commentaire validé,
 * puis, au niveau du site, les pages en défaut et les recommandations.
 */
function siteDescription(line: WcagEmLine): string {
  const bad = line.pages.filter((p) => p.outcome === 'failed' || p.outcome === 'cantTell');
  const parts: string[] = [];
  if (bad.length) parts.push(`${bad.length === 1 ? 'Page concernée' : 'Pages concernées'} : ${bad.map((p) => p.name).join(', ')}.`);
  for (const f of line.findings) {
    parts.push([f.title, f.description, f.impact && `Impact : ${f.impact}`, f.recommendation && `Recommandation : ${f.recommendation}`].filter(Boolean).join('\n'));
  }
  if (!parts.length) {
    const comments = [...new Set(line.pages.map((p) => p.comment).filter(Boolean))];
    if (comments.length === 1) parts.push(comments[0]!);
  }
  return parts.join('\n\n');
}

function buildEvaluation(audit: Audit, lines: WcagEmLine[], wcagVersion: string, target: string, date: string): Record<string, unknown> {
  const info = infoOf(audit);
  const versionLd = `WCAG${wcagVersion.replace('.', '')}`;
  const website = { id: '_:subject_1', type: ['TestSubject', 'Website'], title: info.service || audit.name, description: info.scopeDescription || info.url || '' };

  // L'outil retrouve les pages par leur titre : il doit être unique.
  const seen = new Map<string, number>();
  const urls = new Map<string, number>();
  for (const s of audit.sample) if (s.url) urls.set(s.url, (urls.get(s.url) ?? 0) + 1);
  const subjects = new Map(
    audit.sample.map((s, i) => {
      const n = (seen.get(s.name) ?? 0) + 1;
      seen.set(s.name, n);
      const title = n > 1 ? `${s.name} (${n})` : s.name;
      // Identifiant : l'URL, comme l'outil, sauf si deux pages la partagent (états d'une même page).
      const id = s.url && urls.get(s.url) === 1 ? s.url : `_:subject_${i + 2}`;
      return [s.id, { id, type: ['TestSubject', 'Webpage'], title, description: s.url ?? '' }];
    }),
  );

  const latest = latestResults(audit);
  const assertion = (subject: unknown, line: WcagEmLine, outcome: EarlOutcome, description: string, sampleId?: string) => {
    const r = sampleId ? latest.get(resultKey({ sampleId, criterionId: line.id })) : undefined;
    // Proposé par un outil ou une IA puis validé par un humain : semi-automatique.
    const mode = r && r.author.origin !== 'human' ? 'earl:semiAuto' : 'earl:manual';
    return {
      type: 'Assertion',
      date: `${date}T00:00:00.000Z`,
      mode,
      result: {
        type: 'TestResult',
        date: `${date}T00:00:00.000Z`,
        description,
        outcome: { id: `earl:${outcome}`, type: ['OutcomeValue', EARL_TYPE[outcome]] },
      },
      subject,
      test: { id: `${versionLd}:${line.anchor}`, type: ['TestCriterion', 'TestRequirement'], date: `${date}T00:00:00.000Z` },
    };
  };

  const auditSample: unknown[] = [];
  for (const line of lines) {
    auditSample.push(assertion(website, line, line.outcome, siteDescription(line)));
    for (const p of line.pages) {
      if (p.outcome === 'untested' && !p.comment) continue;
      auditSample.push(assertion(subjects.get(p.sampleId), line, p.outcome, p.comment ?? '', p.sampleId));
    }
  }

  return {
    '@context': EXPORT_CONTEXT,
    type: 'Evaluation',
    language: 'fr',
    defineScope: {
      id: '_:defineScope',
      scope: website,
      wcagVersion,
      conformanceTarget: target,
      accessibilitySupportBaseline: info.testEnvironment.join('\n'),
      additionalEvaluationRequirements: '',
    },
    exploreTarget: {
      id: '_:exploreTarget',
      technologiesReliedUpon: info.technologies,
      essentialFunctionality: info.essentialFunctionality ?? '',
      pageTypeVariety: info.pageTypeVariety ?? '',
    },
    selectSample: {
      id: '_:selectSample',
      structuredSample: audit.sample.filter((s) => !isRandom(s)).map((s) => subjects.get(s.id)),
      randomSample: audit.sample.filter(isRandom).map((s) => subjects.get(s.id)),
    },
    auditSample,
    reportFindings: {
      documentSteps: [{ id: '_:about' }, { id: '_:defineScope' }, { id: '_:exploreTarget' }, { id: '_:selectSample' }],
      commissioner: info.organisation ?? '',
      date: { type: 'http://www.w3.org/TR/NOTE-datetime', '@value': date },
      evaluator: info.auditor ?? '',
      evaluationSpecifics: evaluationSpecifics(audit),
      summary: info.summary ?? '',
      title: `Évaluation WCAG ${wcagVersion} de ${info.service || audit.name}`,
    },
  };
}

/** Outils et méthode, pour « Evaluation specifics » (5.b). */
function evaluationSpecifics(audit: Audit): string {
  const tools = new Set<string>();
  for (const c of audit.captures) tools.add(`${c.tool.name}${c.tool.version ? ` ${c.tool.version}` : ''}`);
  for (const r of audit.results) if (r.author.origin === 'tool') tools.add(`${r.author.name}${r.author.version ? ` ${r.author.version}` : ''}`);
  const ai = audit.results.some((r) => r.author.origin === 'ai');
  const lines = [`Outils : ${[...tools, ...infoOf(audit).extraTools].join(', ') || 'évaluation manuelle'}.`];
  if (ai) lines.push('Résultats préparés par auditr avec un agent IA ; chaque proposition a été validée ou corrigée par un humain (mode EARL « semiAuto »).');
  return lines.join('\n');
}

function renderReport(audit: Audit, scores: WcagScores, lines: WcagEmLine[], wcagVersion: string, date: string, missing: string[]): string {
  const info = infoOf(audit);
  const site = info.service || audit.name;
  const target = scores.targetLevel;
  const L: string[] = [];
  L.push(`# Rapport d’évaluation WCAG ${wcagVersion} — ${site}`, '');
  L.push(`Évaluation menée selon la méthode WCAG-EM (Website Accessibility Conformance Evaluation Methodology) du W3C, le ${frDate(date)}.`, '');
  if (missing.length) L.push(`> Champs à compléter : ${missing.join(' ; ')}.`, '');

  L.push('## Synthèse', '');
  if (info.summary?.trim()) L.push(info.summary.trim(), '');
  const failing = lines.filter((l) => l.outcome === 'failed' || l.outcome === 'cantTell');
  L.push(
    scores.conformant
      ? `Le site satisfait tous les critères de succès de niveau ${target} évalués sur l’échantillon.`
      : `Le site n’est pas conforme au niveau ${target} : ${failing.length} critère${failing.length > 1 ? 's' : ''} de succès non satisfait${failing.length > 1 ? 's' : ''} ou indéterminé${failing.length > 1 ? 's' : ''} sur l’échantillon.`,
    '',
  );
  L.push('| Niveau | Satisfaits | Non satisfaits | Indéterminés | Non applicables |', '|---|---|---|---|---|');
  for (const lvl of ['A', 'AA', 'AAA'] as const) {
    const c = scores.byLevel[lvl];
    if (c.pass + c.fail + c.partial + c.inapplicable + c.untested) L.push(`| ${lvl} | ${c.pass} | ${c.fail} | ${c.partial} | ${c.inapplicable} |`);
  }
  L.push('');

  L.push('## 1. Périmètre de l’évaluation', '');
  L.push(`- Site : ${site}${info.url ? ` (${info.url})` : ''}`);
  L.push(`- Périmètre : ${blank(info.scopeDescription, 'à compléter')}`);
  L.push(`- Version de WCAG : ${wcagVersion}`);
  L.push(`- Niveau visé : ${target}`);
  L.push(`- Base de compatibilité avec les technologies d’assistance : ${info.testEnvironment.length ? info.testEnvironment.join(' ; ') : '[à compléter]'}`);
  L.push('');

  L.push('## 2. Exploration du site', '');
  L.push(`- Fonctionnalités essentielles : ${blank(info.essentialFunctionality, 'à compléter')}`);
  L.push(`- Variété des types de pages : ${blank(info.pageTypeVariety, 'à compléter')}`);
  L.push(`- Technologies sur lesquelles repose le site : ${info.technologies.length ? info.technologies.join(', ') : '[à compléter]'}`);
  L.push('');

  L.push('## 3. Échantillon', '');
  const pageLine = (s: SampleItem) => `- ${s.name}${s.url ? ` : ${s.url}` : ''}`;
  L.push('### Échantillon structuré', '', ...audit.sample.filter((s) => !isRandom(s)).map(pageLine), '');
  const random = audit.sample.filter(isRandom);
  L.push('### Échantillon aléatoire', '', ...(random.length ? random.map(pageLine) : ['[aucune page tirée au hasard]']), '');

  L.push('## 4. Résultats', '');
  L.push('| Critère de succès | Niveau | Résultat | Pages en défaut |', '|---|---|---|---|');
  for (const l of lines) {
    const bad = l.pages.filter((p) => p.outcome === 'failed' || p.outcome === 'cantTell').map((p) => p.name);
    L.push(`| ${l.id} ${l.title} | ${l.level} | ${LABEL[l.outcome]} | ${bad.join(', ') || '—'} |`);
  }
  L.push('');

  if (failing.length) {
    L.push('## 5. Critères non satisfaits', '');
    for (const l of failing) {
      L.push(`### ${l.id} ${l.title} (niveau ${l.level}) — ${LABEL[l.outcome]}`, '');
      for (const f of l.findings) {
        L.push(`**${one(f.title)}**${f.severity ? ` (gravité : ${{ blocking: 'bloquante', major: 'majeure', minor: 'mineure' }[f.severity]})` : ''}`, '');
        if (f.description) L.push(f.description.trim(), '');
        if (f.impact) L.push(`Impact : ${f.impact.trim()}`, '');
        if (f.recommendation) L.push(`Recommandation : ${f.recommendation.trim()}`, '');
      }
      for (const p of l.pages.filter((p) => p.outcome === 'failed' || p.outcome === 'cantTell')) {
        L.push(`- ${p.name} : ${p.comment ? one(p.comment) : LABEL[p.outcome]}`);
      }
      L.push('');
    }
  }

  L.push('## Méthode et outils', '');
  L.push(evaluationSpecifics(audit), '');
  L.push(`Évaluateur : ${blank(info.auditor, 'à compléter')}. Commanditaire : ${blank(info.organisation, 'à compléter')}.`, '');

  if (scores.conformant) {
    L.push('## Déclaration d’évaluation (WCAG-EM 5.c)', '');
    L.push(`- Date : ${frDate(date)}`);
    L.push(`- Référence : Web Content Accessibility Guidelines (WCAG) ${wcagVersion}, https://www.w3.org/TR/WCAG${wcagVersion.replace('.', '')}/`);
    L.push(`- Niveau satisfait : ${target}`);
    L.push(`- Pages couvertes : ${blank(info.scopeDescription, 'périmètre à compléter')}`);
    L.push(`- Technologies sur lesquelles repose le site : ${info.technologies.join(', ') || '[à compléter]'}`);
    L.push(`- Base de compatibilité : ${info.testEnvironment.join(' ; ') || '[à compléter]'}`);
    L.push('', 'Cette déclaration porte sur l’échantillon évalué ; WCAG-EM ne permet pas d’affirmer la conformité de pages qui n’en font pas partie.', '');
  }
  return L.join('\n');
}

export function buildWcagDeliverables(audit: Audit, ref: Referential, ev: Evaluation, scores: WcagScores, ready: Readiness): WcagDeliverables {
  const lines = wcagEmLines(audit, ref, ev);
  const date = evaluationDate(audit);
  const missing = missingFields(audit);
  const wcagVersion = ref.version;
  const page = (s: SampleItem) => ({ name: s.name, url: s.url });
  return {
    method: 'wcag-em',
    readiness: ready,
    scores,
    wcagVersion,
    lines,
    structuredSample: audit.sample.filter((s) => !isRandom(s)).map(page),
    randomSample: audit.sample.filter(isRandom).map(page),
    missing,
    report: renderReport(audit, scores, lines, wcagVersion, date, missing),
    evaluation: buildEvaluation(audit, lines, wcagVersion, scores.targetLevel, date),
  };
}
