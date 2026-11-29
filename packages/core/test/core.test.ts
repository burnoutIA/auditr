import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getReferential } from '@auditr/referentiels';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withMethods } from './method.ts';
import {
  AuditError,
  AuditService,
  FileStore,
  MemoryStore,
  type Actor,
  type ConformityScores,
  type Deliverables,
  type RgesnDeliverables,
  type RgesnScores,
  type WcagScores,
} from '../src/index.ts';

const alice: Actor = { origin: 'human', name: 'Alice' };
const claude: Actor = { origin: 'ai', name: 'claude' };
const axe: Actor = { origin: 'tool', name: 'axe-core', version: '4.14.1' };

/** Horloge déterministe : chaque appel avance d'une seconde. */
function clock() {
  let t = Date.parse('2026-11-27T10:00:00Z');
  return () => new Date((t += 1000));
}

let service: AuditService;
/** Livrables d'un audit RGAA ou RAAM (le RGESN a les siens). */
const conformity = async (id: string) => (await service.getDeliverables(id)) as Deliverables;
beforeEach(() => {
  service = withMethods(new AuditService(new MemoryStore(), { now: clock() }));
});

async function rgaaAudit() {
  const audit = await service.createAudit({
    name: 'Site de la mairie',
    referential: 'rgaa',
    sample: [{ name: 'Accueil', url: 'https://example.org/' }, { name: 'Contact' }],
  });
  const [home, contact] = audit.sample;
  return { audit, home: home.id, contact: contact.id };
}

describe('création', () => {
  it('fige la version du référentiel et crée un échantillon de pages', async () => {
    const { audit } = await rgaaAudit();
    expect(audit.referential).toEqual({ id: 'rgaa', version: '4.1.2' });
    expect(audit.sample.map((s) => s.kind)).toEqual(['page', 'page']);
    expect(audit.id).toMatch(/^site-de-la-mairie-[0-9a-f]{4}$/);
  });

  it('crée un élément « service » unique pour le RGESN et refuse les pages', async () => {
    const audit = await service.createAudit({
      name: 'Mon service',
      referential: 'rgesn',
      sample: [{ name: 'Accueil', url: 'https://example.org/' }, { name: 'sans URL, ignoré' }],
    });
    expect(audit.sample).toHaveLength(1);
    expect(audit.sample[0].kind).toBe('service');
    // Les pages données à la création deviennent les écrans mesurés du service.
    expect(audit.sample[0].screens.map((e) => e.name)).toEqual(['Accueil']);
    await expect(service.addSample(audit.id, { name: 'Page' })).rejects.toThrow(/service entier/);
  });

  it('refuse un sous-ensemble de critères inconnus', async () => {
    await expect(service.createAudit({ name: 'x', referential: 'rgaa', criteriaSubset: ['99.9'] })).rejects.toThrow(
      /Critères inconnus/,
    );
  });
});

describe('RGAA : taux', () => {
  it('agrège critère × page selon la méthode officielle', async () => {
    const { audit, home, contact } = await rgaaAudit();
    await service.recordResults(audit.id, [
      { criterionId: '1.1', sampleId: home, status: 'C', author: alice },
      { criterionId: '1.1', sampleId: contact, status: 'NA', author: alice },
      { criterionId: '1.2', sampleId: home, status: 'NC', author: alice },
      { criterionId: '1.2', sampleId: contact, status: 'C', author: alice },
    ]);
    const s = (await service.getSummary(audit.id)).scores as ConformityScores;

    // 1.1 : C + NA → conforme ; 1.2 : NC sur une page → non conforme.
    expect(s.global.counts.pass).toBe(1);
    expect(s.global.counts.fail).toBe(1);
    expect(s.global.rate).toBe(0.5);
    // Accueil : 1 C / 1 NC → 50 % ; Contact : 1 C (NA exclu) → 100 %.
    expect(s.bySample.map((p) => p.rate)).toEqual([0.5, 1]);
    // 1.1 et 1.2 sont évalués sur les deux pages : moyenne de 50 % et 100 %.
    expect(s.average).toBe(0.75);
    expect(s.global.criteria).toEqual({ complete: 2, total: 106 });
    expect(s.provisional).toBe(true);
    expect(s.progress).toEqual({ evaluated: 4, total: 212 });
  });

  it('en cours d’audit, ne compte que ce qui est complet ; une fois fini, rejoint la méthode officielle', async () => {
    const { audit, home, contact } = await rgaaAudit();
    const crits = getReferential('rgaa').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    // Accueil entièrement évaluée : 1.2 NC, tout le reste C.
    await service.recordResults(
      audit.id,
      crits.map((c) => ({ criterionId: c.id, sampleId: home, status: c.id === '1.2' ? 'NC' : 'C', author: alice })),
    );
    // Contact : seulement 1.1 (C) et 1.3 (NC).
    await service.recordResults(audit.id, [
      { criterionId: '1.1', sampleId: contact, status: 'C', author: alice },
      { criterionId: '1.3', sampleId: contact, status: 'NC', author: alice },
    ]);
    let s = (await service.getSummary(audit.id)).scores as ConformityScores;
    // Agrégation officielle : 1.1 C, 1.2 et 1.3 NC, le reste NT → 33 %. 1.2 compte alors
    // qu'il n'est pas évalué sur Contact, et les C de l'Accueil sont exclus : faussé vers le bas.
    expect(s.global.counts).toMatchObject({ pass: 1, fail: 2 });
    // Provisoire : seuls 1.1 (C partout) et 1.3 (NC sur Contact) sont complets → 50 %.
    expect(s.global.criteria.complete).toBe(2);
    expect(s.global.rate).toBe(0.5);
    // Taux moyen sur ces mêmes critères : Accueil 100 % (1.1 et 1.3 C), Contact 50 %.
    expect(s.averagePages).toBe(2);
    expect(s.average).toBe(0.75);

    // On termine Contact : les taux provisoires deviennent les taux officiels.
    await service.recordResults(
      audit.id,
      crits.filter((c) => !['1.1', '1.3'].includes(c.id)).map((c) => ({ criterionId: c.id, sampleId: contact, status: 'C', author: alice })),
    );
    s = (await service.getSummary(audit.id)).scores as ConformityScores;
    expect(s.provisional).toBe(false);
    expect(s.global.criteria.complete).toBe(crits.length);
    expect(s.global.rate).toBe(s.global.counts.pass / (s.global.counts.pass + s.global.counts.fail));
    expect(s.global.counts.fail).toBe(2);
    expect(s.averagePages).toBe(2);
  });

  it('déduit le statut du critère de ses tests', async () => {
    const { audit, home } = await rgaaAudit();
    const tests = getReferential('rgaa').criteria.find((c) => c.id === '1.1')!.tests;
    const record = (testId: string, status: string) =>
      service.recordResult(audit.id, { criterionId: '1.1', testId, sampleId: home, status, author: alice });

    await record(tests[0].id, 'C');
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('untested');

    for (const t of tests.slice(1)) await record(t.id, 'NA');
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('pass');

    await record(tests[3].id, 'NC');
    const view = await service.getCriterion(audit.id, '1.1');
    expect(view.bySample[0].status).toBe('fail');
    expect(view.bySample[0].tests.find((t) => t.testId === tests[3].id)!.status).toBe('fail');
  });

  it('un statut posé sur le critère cède devant des tests évalués ensuite', async () => {
    const { audit, home } = await rgaaAudit();
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('pass');
    await service.recordResult(audit.id, { criterionId: '1.1', testId: '1.1.5', sampleId: home, status: 'NC', author: alice });
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('fail');
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('pass');
  });
});

describe('provenance et revue', () => {
  it("une proposition d'outil ou d'IA ne compte qu'une fois validée par un humain", async () => {
    const { audit, home } = await rgaaAudit();
    const proposal = await service.recordResult(audit.id, {
      criterionId: '1.1',
      sampleId: home,
      status: 'NC',
      author: axe,
      confidence: 0.9,
      evidence: [{ kind: 'selector', value: 'img.logo' }],
    });
    expect(proposal.review.state).toBe('proposed');
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('untested');
    expect((await service.getSummary(audit.id)).pending).toBe(1);

    await service.reviewResult(audit.id, proposal.id, { decision: 'validated', by: alice });
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('fail');
    expect((await service.getSummary(audit.id)).pending).toBe(0);
  });

  it("une proposition rejetée n'efface pas le jugement humain", async () => {
    const { audit, home } = await rgaaAudit();
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    const p = await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'NC', author: claude });
    await service.reviewResult(audit.id, p.id, { decision: 'rejected', by: alice, comment: 'alt pertinent' });
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('pass');
  });

  it('une proposition validée prend effet à sa validation', async () => {
    const { audit, home } = await rgaaAudit();
    const p = await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'NC', author: claude });
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    await service.reviewResult(audit.id, p.id, { decision: 'validated', by: alice });
    expect((await service.getCriterion(audit.id, '1.1')).bySample[0].status).toBe('fail');
  });

  it("refuse qu'une IA valide", async () => {
    const { audit, home } = await rgaaAudit();
    const p = await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'NC', author: axe });
    await expect(service.reviewResult(audit.id, p.id, { decision: 'validated', by: claude })).rejects.toThrow(/humain/);
  });

  it("conserve l'historique complet", async () => {
    const { audit, home } = await rgaaAudit();
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'NC', author: alice });
    expect((await service.getCriterion(audit.id, '1.1')).results).toHaveLength(2);
  });
});

describe('validations', () => {
  it('refuse les incohérences avec le référentiel', async () => {
    const { audit, home } = await rgaaAudit();
    const base = { criterionId: '1.1', sampleId: home, author: alice };
    await expect(service.recordResult(audit.id, { ...base, status: 'OK' })).rejects.toThrow(/attendus : C, NC, NA, NT/);
    await expect(service.recordResult(audit.id, { ...base, testId: '2.1.1', status: 'C' })).rejects.toThrow(/n'appartient pas/);
    await expect(service.recordResult(audit.id, { ...base, sampleId: 's_nope', status: 'C' })).rejects.toBeInstanceOf(AuditError);
    await expect(service.recordResult(audit.id, { ...base, criterionId: '42.1', status: 'C' })).rejects.toThrow(/introuvable/);
  });

  it('refuse un critère obsolète (WCAG 4.1.1)', async () => {
    const audit = await service.createAudit({ name: 'w', referential: 'wcag', sample: [{ name: 'p' }] });
    await expect(
      service.recordResult(audit.id, { criterionId: '4.1.1', sampleId: audit.sample[0].id, status: 'passed', author: alice }),
    ).rejects.toThrow(/obsolète/);
  });

  it("n'applique pas la moitié d'un lot invalide", async () => {
    const { audit, home } = await rgaaAudit();
    await expect(
      service.recordResults(audit.id, [
        { criterionId: '1.1', sampleId: home, status: 'C', author: alice },
        { criterionId: '1.1', sampleId: home, status: '??', author: alice },
      ]),
    ).rejects.toThrow();
    expect((await service.getAudit(audit.id)).results).toHaveLength(0);
  });
});

describe('WCAG-EM', () => {
  it('juge la conformité au niveau visé', async () => {
    const audit = await service.createAudit({ name: 'w', referential: 'wcag', targetLevel: 'A', sample: [{ name: 'p' }] });
    const sampleId = audit.sample[0].id;
    const levelA = getReferential('wcag').criteria.filter((c) => !c.obsolete && c.level === 'A');

    let s = (await service.getSummary(audit.id)).scores as WcagScores;
    expect(s.conformant).toBeNull();
    expect(s.progress.total).toBe(levelA.length);

    await service.recordResults(
      audit.id,
      levelA.map((c) => ({ criterionId: c.id, sampleId, status: 'passed', author: alice })),
    );
    s = (await service.getSummary(audit.id)).scores as WcagScores;
    expect(s.conformant).toBe(true);

    await service.recordResult(audit.id, { criterionId: '1.1.1', sampleId, status: 'failed', author: alice });
    s = (await service.getSummary(audit.id)).scores as WcagScores;
    expect(s.conformant).toBe(false);
    expect(s.failing).toEqual(['1.1.1']);
  });
});

describe('RGESN', () => {
  it("calcule le score d'avancement pondéré comme le tableur Arcep", async () => {
    const audit = await service.createAudit({ name: 'Mon service', referential: 'rgesn' });
    const sampleId = audit.sample[0].id;

    let s = (await service.getSummary(audit.id)).scores as RgesnScores;
    expect(s.denominator).toBe(100.25);
    expect(s.score).toBe(0);

    // 1.1 Prioritaire (1,5) validé ; 6.1 Recommandé (1,25) non applicable ; 1.2 en cours.
    await service.recordResults(audit.id, [
      { criterionId: '1.1', sampleId, status: 'valide', author: alice },
      { criterionId: '6.1', sampleId, status: 'non-applicable', author: alice },
      { criterionId: '1.2', sampleId, status: 'en-cours', author: alice },
    ]);
    s = (await service.getSummary(audit.id)).scores as RgesnScores;
    expect(s.numerator).toBe(1.5);
    expect(s.denominator).toBe(99);
    expect(s.score).toBeCloseTo(1.5 / 99);
    expect(s.byTheme.find((t) => t.themeId === '6')!.denominator).toBe(8 - 1.25);
  });
});

describe('RGESN : écrans mesurés', () => {
  const measure = (n: number) => ({
    url: 'https://example.org/',
    viewport: { width: 1280, height: 800 },
    tool: { origin: 'tool' as const, name: 'auditr-scan' },
    metrics: { transferBytes: n },
    takenAt: new Date().toISOString(),
  });

  it('rattache les mesures aux écrans, sans résultat par écran', async () => {
    const audit = await service.createAudit({ name: 'Mon service', referential: 'rgesn' });
    const sampleId = audit.sample[0].id;
    const home = await service.addScreen(audit.id, { name: 'Accueil', url: 'https://example.org/' });
    const list = await service.addScreen(audit.id, { name: 'Articles', url: 'https://example.org/articles' });

    await service.recordScan(audit.id, { sampleId, screenId: home.id, capture: measure(1) });
    await service.recordScan(audit.id, { sampleId, screenId: list.id, capture: measure(2) });
    // Un nouveau scan d'un écran ne remplace que ses propres captures.
    const again = await service.recordScan(audit.id, { sampleId, screenId: list.id, capture: measure(3) });
    let a = await service.getAudit(audit.id);
    expect(a.captures.map((c) => [c.screenId, c.metrics.transferBytes])).toEqual([
      [home.id, 1],
      [list.id, 3],
    ]);

    // Une capture citée en preuve survit au retrait de son écran.
    await service.recordResult(audit.id, {
      criterionId: '6.1',
      sampleId,
      status: 'non-valide',
      author: alice,
      evidence: [{ kind: 'measure', value: '3 octets', captureId: again.capture.id }],
    });
    await service.removeScreen(audit.id, list.id);
    await service.removeScreen(audit.id, home.id);
    a = await service.getAudit(audit.id);
    expect(a.sample[0].screens).toEqual([]);
    expect(a.captures.map((c) => c.id)).toEqual([again.capture.id]);

    await expect(service.recordScan(audit.id, { sampleId, screenId: home.id, capture: measure(4) })).rejects.toThrow(/Écran introuvable/);
  });

  it('un écran mesuré à nouveau ne remplace que les propositions tirées de ses captures', async () => {
    const audit = await service.createAudit({ name: 'Service', referential: 'rgesn' });
    const sampleId = audit.sample[0]!.id;
    const a1 = await service.addScreen(audit.id, { name: 'A', url: 'https://example.org/a' });
    const b1 = await service.addScreen(audit.id, { name: 'B', url: 'https://example.org/b' });
    const prop = (criterionId: string) => ({ criterionId, sampleId, status: 'non-valide', author: measure(0).tool, evidence: [{ kind: 'measure' as const, value: 'x', captureId: '$capture' }] });
    await service.recordScan(audit.id, { sampleId, screenId: a1.id, capture: measure(1), results: [prop('6.1')] });
    await service.recordScan(audit.id, { sampleId, screenId: b1.id, capture: measure(2), results: [prop('6.3')] });
    const again = await service.recordScan(audit.id, { sampleId, screenId: b1.id, capture: measure(3), results: [] });
    expect(again.superseded).toBe(1);
    const live = (await service.getAudit(audit.id)).results.filter((r) => r.review.state === 'proposed').map((r) => r.criterionId);
    expect(live).toEqual(['6.1']);
  });

  it('refuse les écrans hors RGESN', async () => {
    const { audit } = await rgaaAudit();
    await expect(service.addScreen(audit.id, { name: 'x', url: 'https://example.org/' })).rejects.toThrow(/RGESN/);
  });
});

describe('questions au commanditaire', () => {
  it('met les critères en attente de réponse, puis les remet dans le fil', async () => {
    const audit = await service.createAudit({ name: 'Service', referential: 'rgesn' });
    const sampleId = audit.sample[0]!.id;
    const ask = { criterionIds: ['8.1', '8.3'], question: 'Qui héberge le service, et publie-t-il son PUE ?', expected: 'Contrat ou page de l’hébergeur', author: claude };
    const [q] = await service.askQuestions(audit.id, [ask]);
    // Même question, même critères : pas de doublon.
    const [again] = await service.askQuestions(audit.id, [{ ...ask, criterionIds: ['8.3', '8.1'] }]);
    expect(again!.id).toBe(q!.id);

    let todo = (await service.remaining(audit.id, { agent: 'claude' })).map((r) => r.criterionId);
    expect(todo).not.toContain('8.1');
    expect(todo).toContain('8.2');

    await expect(service.answerQuestion(audit.id, q!.id, { text: 'OVH', by: claude as never })).rejects.toThrow(/humain/);
    await service.answerQuestion(audit.id, q!.id, { text: 'OVHcloud, PUE 1,26 publié', sources: ['https://corporate.ovhcloud.com/fr/sustainability/'], respondent: 'DSI', by: alice });
    todo = (await service.remaining(audit.id, { agent: 'claude' })).map((r) => r.criterionId);
    expect(todo).toContain('8.1');
    const view = await service.getCriterion(audit.id, '8.3');
    expect(view.questions[0]!.answer).toMatchObject({ text: 'OVHcloud, PUE 1,26 publié', respondent: 'DSI', by: alice });
    expect(sampleId).toBeTruthy();
  });

  it('exporte les questions sans réponse en Markdown, par thématique', async () => {
    const audit = await service.createAudit({ name: 'Service', referential: 'rgesn' });
    await service.askQuestions(audit.id, [
      { criterionIds: ['8.1'], question: 'Qui héberge le service ?', author: claude },
      { criterionIds: ['1.3'], question: 'Qui est le référent écoconception ?', expected: 'Nom et fonction', author: claude },
    ]);
    const md = await service.getQuestionnaire(audit.id);
    expect(md).toContain('## Stratégie');
    expect(md).toContain('## Hébergement');
    expect(md.indexOf('Stratégie')).toBeLessThan(md.indexOf('Hébergement'));
    expect(md).toContain('### 1. Qui est le référent écoconception ?');
    expect(md).toContain('Preuve attendue : Nom et fonction');
  });
});

describe('livrables RGESN', () => {
  it('déclaration, rapport et tableur officiel Arcep rempli, pour un audit finalisé', async () => {
    const ref = getReferential('rgesn');
    const audit = await service.createAudit({ name: 'Site de la commune', referential: 'rgesn', sample: [{ name: 'Accueil', url: 'https://example.org/' }] });
    const sampleId = audit.sample[0]!.id;
    await expect(service.getDeliverables(audit.id)).rejects.toThrow(/non testé/);

    await service.updateAudit(audit.id, {
      declaration: { service: 'Site de la commune', auditor: 'Mairie', evaluationLead: 'Alice Martin', reviewEvery: '12 mois', targetScore: 0.6, targetDate: '2028-11-28', technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] },
    });
    const [q] = await service.askQuestions(audit.id, [{ criterionIds: ['1.3'], question: 'Qui est le référent ?', author: claude }]);
    await service.answerQuestion(audit.id, q!.id, { text: 'Mme Durand, cheffe de projet numérique', by: alice });
    await service.recordResults(
      audit.id,
      ref.criteria.map((c) => ({
        criterionId: c.id,
        sampleId,
        status: c.id === '6.2' ? 'non-valide' : c.themeId === '9' ? 'non-applicable' : 'valide',
        author: alice,
        comment: c.id === '6.2' ? 'Une partie des ressources statiques sans durée de cache.' : undefined,
      })),
    );
    await service.addFinding(audit.id, {
      title: 'Ressources statiques sans durée de cache',
      description: '50 ressources sur 106 revalidées à chaque visite.',
      impact: 'Requêtes répétées.',
      recommendation: 'Ajouter des en-têtes Cache-Control longs.',
      severity: 'minor',
      criterionIds: ['6.2'],
      sampleIds: [sampleId],
      author: alice,
    });

    const d = (await service.getDeliverables(audit.id)) as RgesnDeliverables;
    expect(d.method).toBe('rgesn');
    expect(d.declaration).toContain('# Déclaration d’écoconception de Site de la commune');
    expect(d.declaration).toContain('Site de la commune s’inscrit dans une démarche d’écoconception');
    expect(d.declaration).toContain('écrans mesurés : Accueil (https://example.org/)');
    expect(d.declaration).toContain('Réponse du commanditaire : Mme Durand, cheffe de projet numérique');
    expect(d.declaration).toContain('- Ressources statiques sans durée de cache : Ajouter des en-têtes Cache-Control longs.');
    expect(d.declaration).toContain('des revues et audits sont réalisés tous les 12 mois');
    expect(d.declaration).toContain('pour atteindre 60 %');
    expect(d.lines.find((l) => l.id === '6.2')).toMatchObject({ status: 'Non validé', evolutions: 'Ajouter des en-têtes Cache-Control longs.' });
    expect(d.lines.find((l) => l.id === '9.2')!.status).toBe('Non applicable');
    expect(d.missing).toEqual(['[date de l’évaluation]', '[score global]', '[version du RGESN]']);
    expect(d.report).toContain('## Actions recommandées');

    const xlsx = await service.getRgesnTool(audit.id);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsx as unknown as ArrayBuffer);
    const [sum, strat] = wb.worksheets;
    expect(sum!.getCell('C5').value).toBe('Site de la commune');
    expect(sum!.getCell('C8').value).toBe('Alice Martin');
    expect(String(sum!.getCell('A3').value)).toMatch(/^Site de la commune s’inscrit/);
    // Les formules de score restent celles du modèle, recalculées à l'ouverture.
    expect((sum!.getCell('C10').value as { formula?: string }).formula).toBe('E11/F11');
    expect(strat!.getCell('B7').value).toBe('1.3');
    expect(strat!.getCell('E7').value).toBe('Validé');
    expect(strat!.getCell('C8').value).toBe('Réponse du commanditaire : Mme Durand, cheffe de projet numérique');
    const front = wb.worksheets.find((w) => w.name === '6 Frontend')!;
    let row62 = 0;
    // B est fusionnée sur deux lignes : on garde la première.
    front.eachRow((r, n) => void (String(r.getCell(2).value) === '6.2' && !row62 && (row62 = n)));
    expect(front.getCell(row62, 5).value).toBe('Non validé');
    expect(front.getCell(row62, 7).value).toBe('Ajouter des en-têtes Cache-Control longs.');
    expect(front.getCell(row62 + 1, 3).value).toBe('Une partie des ressources statiques sans durée de cache.');
  });
});

describe('non-conformités', () => {
  it('relie une NC à plusieurs critères et pages, et suit les suppressions de page', async () => {
    const { audit, home, contact } = await rgaaAudit();
    const f = await service.addFinding(audit.id, {
      title: 'Logo sans alternative',
      impact: "Les personnes aveugles ne savent pas sur quel site elles sont.",
      recommendation: 'Ajouter alt="Mairie de X - accueil".',
      severity: 'major',
      criterionIds: ['1.1'],
      testIds: ['1.1.1'],
      sampleIds: [home, contact],
      author: claude,
    });
    expect(f.review.state).toBe('proposed');
    expect((await service.getCriterion(audit.id, '1.1')).findings).toHaveLength(1);

    await expect(service.updateFinding(audit.id, f.id, { testIds: ['2.1.1'] })).rejects.toThrow(/n'appartient à aucun/);

    await service.removeSample(audit.id, contact);
    expect((await service.getAudit(audit.id)).findings[0].sampleIds).toEqual([home]);
    await service.removeSample(audit.id, home);
    expect((await service.getAudit(audit.id)).findings).toHaveLength(0);
  });
});

describe('remaining', () => {
  it('liste ce qui reste à évaluer, dans l’ordre du référentiel', async () => {
    const { audit, home } = await rgaaAudit();
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    const next = await service.remaining(audit.id, { sampleId: home, limit: 2 });
    expect(next.map((n) => n.criterionId)).toEqual(['1.2', '1.3']);
  });
});

describe('FileStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'auditr-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('persiste un audit lisible et sérialise les écritures concurrentes', async () => {
    const svc = new AuditService(new FileStore(dir));
    const audit = await svc.createAudit({ name: 'Fichier', referential: 'rgaa', sample: [{ name: 'Accueil' }] });
    const sampleId = audit.sample[0].id;
    await Promise.all(
      ['1.1', '1.2', '1.3', '2.1', '2.2'].map((criterionId) =>
        svc.recordResult(audit.id, { criterionId, sampleId, status: 'C', author: alice }),
      ),
    );
    const onDisk = JSON.parse(await readFile(join(dir, `${audit.id}.json`), 'utf8'));
    expect(onDisk.results).toHaveLength(5);
    expect((await svc.listAudits()).map((a) => a.id)).toEqual([audit.id]);
  });

  it('refuse les identifiants qui sortiraient du dossier', async () => {
    await expect(new FileStore(dir).get('../etc/passwd')).rejects.toThrow(/invalide/);
  });
});

describe('scans', () => {
  const capture = (n = 1) => ({
    url: 'https://example.org/',
    title: `Accueil ${n}`,
    viewport: { width: 1280, height: 800 },
    tool: axe,
    metrics: { requests: 42 },
    takenAt: '2026-11-27T09:00:00.000Z',
  });
  const nc = (criterionId: string, testId?: string) => ({
    criterionId,
    testId,
    sampleId: 'ignoré',
    status: 'NC',
    author: axe,
    confidence: 0.8,
    evidence: [{ kind: 'selector' as const, value: 'header img', captureId: '$capture', box: { x: 10, y: 20, width: 100, height: 40 } }],
  });

  it('enregistre la capture, relie les preuves et remplace les propositions non revues', async () => {
    const { audit, home } = await rgaaAudit();
    const png = new Uint8Array([137, 80, 78, 71]);
    const first = await service.recordScan(audit.id, { sampleId: home, capture: capture(1), results: [nc('1.1', '1.1.1'), nc('3.2')] }, png);
    expect(first.results[0].evidence[0].captureId).toBe(first.capture.id);
    expect(first.results[0].sampleId).toBe(home);
    expect(await service.getCaptureImage(audit.id, first.capture.id)).toEqual(png);

    // Un humain valide une proposition ; l'autre reste en attente.
    await service.reviewResult(audit.id, first.results[0].id, { decision: 'validated', by: alice });

    const second = await service.recordScan(audit.id, { sampleId: home, capture: capture(2), results: [] });
    expect(second.superseded).toBe(1);
    const after = await service.getAudit(audit.id);
    expect(after.results.find((r) => r.id === first.results[1].id)!.review.state).toBe('superseded');
    expect(after.results.find((r) => r.id === first.results[0].id)!.review.state).toBe('validated');
    expect((await service.getSummary(audit.id)).pending).toBe(0);
  });

  it('ne repropose pas ce qui a déjà été évalué', async () => {
    const { audit, home } = await rgaaAudit();
    const first = await service.recordScan(audit.id, { sampleId: home, capture: capture(1), results: [nc('1.1', '1.1.1'), nc('3.2')] });
    // 1.1.1 validé ; 3.2 rejeté (ne compte pas) ; 8.1 posé à la main sur le critère entier.
    await service.reviewResult(audit.id, first.results[0].id, { decision: 'validated', by: alice });
    await service.reviewResult(audit.id, first.results[1].id, { decision: 'rejected', by: alice });
    await service.recordResult(audit.id, { criterionId: '8.1', sampleId: home, status: 'C', author: alice });

    const again = await service.recordScan(audit.id, {
      sampleId: home,
      capture: capture(2),
      results: [nc('1.1', '1.1.1'), nc('3.2'), nc('8.1'), nc('1.2', '1.2.1')],
    });
    expect(again.alreadyDone).toBe(2); // 1.1.1 (validé) et 8.1 (humain, critère entier)
    expect(again.results.map((r) => r.testId ?? r.criterionId)).toEqual(['3.2', '1.2.1']);
    expect((await service.getSummary(audit.id)).pending).toBe(2);
  });

  it("refuse un scan qui ne vient pas d'un outil", async () => {
    const { audit, home } = await rgaaAudit();
    await expect(service.recordScan(audit.id, { sampleId: home, capture: { ...capture(), tool: claude } })).rejects.toThrow(/outil/);
    await expect(
      service.recordScan(audit.id, { sampleId: home, capture: capture(), results: [{ ...nc('1.1'), author: claude }] }),
    ).rejects.toThrow(/outil/);
    await expect(
      service.recordResult(audit.id, { ...nc('1.1'), sampleId: home, evidence: [{ kind: 'note', value: 'x', captureId: 'c_nope' }] }),
    ).rejects.toThrow(/Capture inconnue/);
  });

  it("supprime les captures d'un élément retiré de l'échantillon", async () => {
    const { audit, home } = await rgaaAudit();
    const { capture: c } = await service.recordScan(audit.id, { sampleId: home, capture: capture() }, new Uint8Array([1]));
    await service.removeSample(audit.id, home);
    expect((await service.getAudit(audit.id)).captures).toHaveLength(0);
    await expect(service.getCaptureImage(audit.id, c.id)).rejects.toThrow(/introuvable/);
  });
});

describe('passages de main', () => {
  it("trace ce que l'agent ne peut pas tester, et l'outil qui lui manque", async () => {
    const { audit, home } = await rgaaAudit();
    const h = await service.addHandoff(audit.id, {
      criterionId: '13.7',
      author: claude,
      coverage: 'none',
      blocker: 'instrument',
      tried: [{ instrument: 'inspect_screenshot', outcome: 'une image fixe ne montre pas les flashs' }],
      reason: 'Les flashs se jugent sur la vidéo en mouvement ; je ne vois que des images fixes.',
      humanCheck: 'Lire la vidéo d’accueil et compter les flashs par seconde.',
      missingTool: { name: 'Analyse de flashs vidéo', description: 'Mesurer la fréquence des flashs (PEAT)' },
    });
    expect(h.id).toMatch(/^h_/);

    // Le même agent reformule : la déclaration est remplacée, pas dupliquée.
    await service.addHandoff(audit.id, { criterionId: '13.7', author: claude, coverage: 'none', blocker: 'assistive-tech', tried: [{ instrument: 'inspect_screenshot', outcome: 'image fixe' }], reason: 'idem', humanCheck: 'idem' });
    expect((await service.getAudit(audit.id)).handoffs).toHaveLength(1);
    expect((await service.getSummary(audit.id)).handoffs).toBe(1);

    // Pour cet agent, 13.7 n'est plus « à faire » ; pour un humain, il l'est toujours.
    const forAgent = await service.remaining(audit.id, { agent: 'claude', sampleId: home });
    const forHuman = await service.remaining(audit.id, { sampleId: home });
    expect(forAgent.some((r) => r.criterionId === '13.7')).toBe(false);
    expect(forHuman.some((r) => r.criterionId === '13.7')).toBe(true);
  });

  it('agrège les outils manquants entre audits', async () => {
    const a = await rgaaAudit();
    const b = await service.createAudit({ name: 'Autre', referential: 'rgaa', sample: [{ name: 'P' }] });
    const tool = { name: 'Lecteur d’écran réel', description: 'Piloter NVDA et lire ses annonces' };
    for (const [id, crit] of [[a.audit.id, '7.1'], [b.id, '7.5'], [b.id, '7.1']] as const) {
      await service.addHandoff(id, { criterionId: crit, author: claude, coverage: 'partial', blocker: 'instrument', tried: [{ instrument: 'inspect_screenshot', outcome: 'image fixe' }], reason: 'r', humanCheck: 'h', missingTool: tool });
    }
    const list = await service.missingTools();
    expect(list[0]).toMatchObject({ name: tool.name, count: 3, criteria: ['rgaa:7.1', 'rgaa:7.5'] });
  });

  it('exige ce que l’agent a essayé et la nature de l’obstacle', async () => {
    const { audit } = await rgaaAudit();
    const base = { criterionId: '9.1', author: claude, coverage: 'none' as const, reason: 'r', humanCheck: 'h' };
    // Sans tentative ni obstacle : refusé.
    await expect(service.addHandoff(audit.id, base as never)).rejects.toThrow();
    await expect(service.addHandoff(audit.id, { ...base, blocker: 'scope', tried: [] })).rejects.toThrow(/essayé/);
    // « Ça demande un jugement » n'est pas un obstacle.
    await expect(service.addHandoff(audit.id, { ...base, blocker: 'judgment' as never, tried: [{ instrument: 'x', outcome: 'y' }] })).rejects.toThrow();
    // Un instrument manquant doit être nommé.
    await expect(service.addHandoff(audit.id, { ...base, blocker: 'instrument', tried: [{ instrument: 'x', outcome: 'y' }] })).rejects.toThrow(/missingTool/);
    const ok = await service.addHandoff(audit.id, { ...base, blocker: 'scope', tried: [{ instrument: 'inspect_collect structure', outcome: 'une seule page examinée' }] });
    expect(ok).toMatchObject({ blocker: 'scope', tried: [{ instrument: 'inspect_collect structure' }] });
  });

  it('refuse un passage de main humain et permet à un humain de le clore', async () => {
    const { audit } = await rgaaAudit();
    await expect(service.addHandoff(audit.id, { criterionId: '1.1', author: alice, coverage: 'none', blocker: 'access', tried: [{ instrument: 'inspect_screenshot', outcome: 'image fixe' }], reason: 'r', humanCheck: 'h' })).rejects.toThrow(/agent/);
    const h = await service.addHandoff(audit.id, { criterionId: '1.1', author: claude, coverage: 'none', blocker: 'access', tried: [{ instrument: 'inspect_screenshot', outcome: 'image fixe' }], reason: 'r', humanCheck: 'h' });
    const closed = await service.closeHandoff(audit.id, h.id, { origin: 'human', name: 'Alice' });
    expect(closed.closed?.by.name).toBe('Alice');
    expect((await service.getSummary(audit.id)).handoffs).toBe(0);
  });
});

describe('livrables', () => {
  async function finished() {
    const { audit, home, contact } = await rgaaAudit();
    const crits = getReferential('rgaa').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    const status = (id: string, page: 'home' | 'contact') => {
      if (id === '1.2') return 'NC'; // même défaut sur les deux pages : gabarit
      if (id === '1.3') return page === 'home' ? 'NC' : 'C'; // une seule page en cause
      if (id === '2.1') return page === 'home' ? 'NC' : 'NC'; // NC partout, mais éléments différents
      if (id.startsWith('4.')) return 'NA';
      return 'C';
    };
    const sel = (id: string, page: 'home' | 'contact') =>
      id === '1.2' ? '#logo' : id === '2.1' ? (page === 'home' ? 'iframe.map' : 'iframe.video') : `#x-${id}`;
    await service.recordResults(
      audit.id,
      (['home', 'contact'] as const).flatMap((page) =>
        crits.map((c) => ({
          criterionId: c.id,
          sampleId: page === 'home' ? home : contact,
          status: status(c.id, page),
          author: alice,
          comment: status(c.id, page) === 'NC' ? `Défaut ${c.id} sur ${page}` : undefined,
          evidence: [{ kind: 'selector' as const, value: sel(c.id, page) }],
        })),
      ),
    );
    return { audit, home, contact };
  }

  it('ne produit rien tant que l’audit n’est pas finalisé, et dit ce qui manque', async () => {
    const { audit, home } = await rgaaAudit();
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: home, status: 'C', author: alice });
    await expect(service.getDeliverables(audit.id)).rejects.toThrow(/non testé/);
    const board = await service.getBoard(audit.id);
    expect(board.readiness.ready).toBe(false);
    expect(board.readiness.untested).toBe(211);
  });

  it('propose les quick wins : gabarit d’abord, puis une seule page', async () => {
    const { audit } = await finished();
    // Point non testé masqué par une NC ailleurs : le taux reste provisoire.
    const partial = await rgaaAudit();
    await service.recordResult(partial.audit.id, { criterionId: '1.1', sampleId: partial.home, status: 'NC', author: alice });
    expect(((await service.getSummary(partial.audit.id)).scores as ConformityScores).provisional).toBe(true);
    expect(((await service.getSummary(audit.id)).scores as ConformityScores).provisional).toBe(false);

    // Une proposition en attente bloque aussi les livrables.
    await service.recordResult(audit.id, { criterionId: '8.1', sampleId: audit.sample[0].id, status: 'NC', author: claude });
    await expect(service.getDeliverables(audit.id)).rejects.toThrow(/en attente/);
    const pending = (await service.getAudit(audit.id)).results.find((r) => r.review.state === 'proposed')!;
    await service.reviewResult(audit.id, pending.id, { decision: 'rejected', by: alice });

    const d = await conformity(audit.id);
    expect(d.readiness.ready).toBe(true);
    expect(d.nonConformities.map((n) => n.criterionId)).toEqual(['1.2', '1.3', '2.1']);
    expect(d.quickWins.map((w) => [w.criterionId, w.kind])).toEqual([
      ['1.2', 'template'],
      ['2.1', 'template'],
      ['1.3', 'one-page'],
    ]);
    // 1.2 : même élément sur les deux pages ; 2.1 : éléments différents.
    expect(d.quickWins[0].sameElement).toEqual(['#logo']);
    expect(d.quickWins[1].sameElement).toEqual([]);
    // Corriger un gabarit fait gagner plus sur le taux moyen qu'une seule page.
    expect(d.quickWins[0].gain.average).toBeGreaterThan(d.quickWins[2].gain.average);
    expect(d.quickWins[0].gain.global).toBeCloseTo(d.quickWins[2].gain.global);
    expect(d.conformity).toBe('partielle');
    expect(d.report).toContain('Corriger une fois, gagner partout');
    expect(d.report).toContain('Une seule page en cause');
  });

  it('reprend la recommandation des non-conformités documentées et validées', async () => {
    const { audit, home, contact } = await finished();
    const f = await service.addFinding(audit.id, {
      title: 'Logo décoratif annoncé',
      description: 'Le logo du pied de page a une alternative alors qu’il répète celui de l’en-tête.',
      impact: 'Les lecteurs d’écran l’annoncent deux fois.',
      recommendation: 'Mettre alt="" sur le logo du pied de page.',
      severity: 'minor',
      criterionIds: ['1.2'],
      sampleIds: [home, contact],
      author: claude,
    });
    let d = await conformity(audit.id);
    // Proposé par l'IA, pas encore validé : pas repris.
    expect(d.withoutRecommendation).toContain('1.2');
    await service.reviewFinding(audit.id, f.id, { decision: 'validated', by: alice });
    d = await conformity(audit.id);
    expect(d.withoutRecommendation).not.toContain('1.2');
    expect(d.report).toContain('À faire : Mettre alt="" sur le logo du pied de page.');
    expect(d.report).toContain('Recommandation : Mettre alt=""');
  });

  it('remplit la grille officielle de la DINUM', async () => {
    const { audit } = await finished();
    const { unzipSync, strFromU8 } = await import('fflate');
    const zip = unzipSync(await service.getGrid(audit.id));
    expect(Object.keys(zip)[0]).toBe('mimetype');
    expect(strFromU8(zip.mimetype!)).toBe('application/vnd.oasis.opendocument.spreadsheet');
    const xml = strFromU8(zip['content.xml']!);
    const sheetOf = (name: string) => xml.slice(xml.indexOf(`table:name="${name}"`), xml.indexOf('</table:table>', xml.indexOf(`table:name="${name}"`)));
    const statusOf = (sheetName: string, crit: string) => {
      const rows = sheetOf(sheetName).match(/<table:table-row[\s\S]*?<\/table:table-row>/g) ?? [];
      const texts = rows.map((r) => [...r.matchAll(/<text:p>([^<]*)<\/text:p>/g)].map((m) => m[1]));
      return texts.find((t) => t.includes(crit)) ?? [];
    };
    // Accueil (P01) : 1.1 conforme, 1.2 non conforme avec son constat ; Contact (P02) ; P03 inutilisée → NA.
    expect(statusOf('P01', '1.1')).toContain('C');
    expect(statusOf('P01', '1.2')).toEqual(expect.arrayContaining(['NC', 'Défaut 1.2 sur home']));
    expect(statusOf('P02', '1.3')).toContain('C');
    expect(statusOf('P03', '1.1')).toContain('NA');
    expect(statusOf('P01', '4.1')).toContain('NA');
    expect(sheetOf('Échantillon')).toContain('<text:p>Accueil</text:p>');
    expect(sheetOf('Échantillon')).toContain('<text:p>https://example.org/</text:p>');
    expect(sheetOf('Échantillon')).not.toContain('Prénom Nom');
    // Synthèse : plus de valeur en cache sur les formules, le tableur recalcule.
    expect(sheetOf('Synthèse')).not.toMatch(/table:formula="[^"]*"[^>]*office:value=/);
    // Titre des onglets de page : la valeur juste, pas l'exemple du modèle.
    expect(sheetOf('P01')).toContain('<text:p>Accueil : https://example.org/</text:p>');
    expect(xml).not.toContain('www.site.fr/accueil.html');
    // Aucun critère laissé en NT dans les onglets de pages (la Synthèse a une ligne « NT », c'est normal).
    for (let k = 1; k <= 20; k++) expect(sheetOf(`P${String(k).padStart(2, '0')}`)).not.toContain('<text:p>NT</text:p>');
  });

  it('contre-audit : même échantillon, évolution mesurée, déclaration mise à jour', async () => {
    const { audit } = await finished();
    await service.updateAudit(audit.id, { declaration: { organisation: 'Mairie de Test', establishedOn: '2026-03-01', technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] } });
    const counter = await service.createCounterAudit(audit.id);
    expect(counter.name).toBe('Site de la mairie (contre-audit)');
    expect(counter.sample.map((s) => [s.name, s.url])).toEqual(audit.sample.map((s) => [s.name, s.url]));
    expect(counter.results).toEqual([]);
    expect(counter.previous).toMatchObject({ auditId: audit.id });
    expect(counter.declaration).toMatchObject({ organisation: 'Mairie de Test', establishedOn: '2026-03-01' });
    await expect(service.createCounterAudit(counter.id)).rejects.toThrow(/pas finalisé/);

    // Après corrections : 1.2 corrigé, 1.3 toujours NC, 8.1 nouveau NC.
    const crits = getReferential('rgaa').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    const status = (id: string, i: number) => (id === '1.3' && i === 0) || id === '2.1' || id === '8.1' ? 'NC' : id.startsWith('4.') ? 'NA' : 'C';
    await service.recordResults(counter.id, counter.sample.flatMap((s, i) => crits.map((c) => ({ criterionId: c.id, sampleId: s.id, status: status(c.id, i), author: alice }))));
    const d = await conformity(counter.id);
    expect(d.evolution!.fixed.map((x) => x.number)).toEqual(['1.2']);
    expect(d.evolution!.regressed.map((x) => x.number)).toEqual(['8.1']);
    expect(d.evolution!.remaining.map((x) => x.number)).toEqual(['1.3', '2.1']);
    expect(d.report).toContain('Non-conformités corrigées (1)');
    expect(d.declaration).toContain('établie le 1 mars 2026');
    expect(d.declaration).toMatch(/mise à jour le \d/);
  });

  it('déduit les critères de succès WCAG des références officielles du RGAA', async () => {
    const { audit } = await finished();
    const d = await conformity(audit.id);
    const sc = (id: string) => d.wcag.find((w) => w.id === id)!;
    // RGAA 1.2 et 1.3 (non conformes) renvoient au 1.1.1.
    expect(sc('1.1.1')).toMatchObject({ status: 'fail', level: 'A' });
    expect(sc('1.1.1').from).toEqual(expect.arrayContaining(['1.2', '1.3']));
    expect(d.wcag.every((w) => w.level === 'A' || w.level === 'AA')).toBe(true);
    expect(d.wcag.some((w) => w.status === 'not-covered')).toBe(true);
    expect(d.report).toContain('## Correspondance WCAG');
  });

  it('rédige la déclaration selon le modèle, avec des champs à compléter', async () => {
    const { audit } = await finished();
    let d = await conformity(audit.id);
    expect(d.declaration).toContain('[Nom de l’organisme] s’engage à rendre Site de la mairie accessible');
    expect(d.declaration).toContain('est **partiellement conforme**');
    expect(d.declaration).toContain('Critère 1.2');
    expect(d.declaration).toContain('Libre réponse 71120');
    expect(d.declaration).toContain('- Accueil : https://example.org/');

    await service.updateAudit(audit.id, {
      declaration: { organisation: 'Mairie de Test', auditor: 'Camille Martin (interne)', contactEmail: 'mairie@example.org', technologies: ['HTML5'], testEnvironment: ['Firefox 128 et NVDA 2024.4'], extraTools: [], derogations: [], exemptions: [] },
    });
    d = await conformity(audit.id);
    expect(d.declaration).toContain('Mairie de Test s’engage à rendre');
    expect(d.declaration).toContain('réalisé par Camille Martin (interne)');
    expect(d.declaration).toContain('- Firefox 128 et NVDA 2024.4');
    expect(d.declaration).not.toContain('[Nom de l’organisme]');
  });
});

describe('revue et entretien', () => {
  it('corrige une proposition : autre statut, mêmes preuves, signé par l’humain', async () => {
    const { audit, home } = await rgaaAudit();
    const [p] = await service.recordResults(audit.id, [
      { criterionId: '1.1', sampleId: home, status: 'NC', author: claude, confidence: 0.6, evidence: [{ kind: 'selector', value: '#logo' }] },
    ]);
    const fixed = await service.correctResult(audit.id, p.id, { status: 'C', by: alice, comment: 'L’alt est pertinent' });
    expect(fixed).toMatchObject({ status: 'C', author: alice, correcting: p.id, evidence: [{ value: '#logo' }] });
    const after = await service.getAudit(audit.id);
    expect(after.results.find((r) => r.id === p.id)!.review).toMatchObject({ state: 'rejected', comment: 'Corrigé en « Conforme » : L’alt est pertinent' });
    await expect(service.correctResult(audit.id, p.id, { status: 'NA', by: alice })).rejects.toThrow(/déjà été revue/);
    await expect(service.correctResult(audit.id, fixed.id, { status: 'NC', by: claude as never })).rejects.toThrow();
  });

  it('garde la trace d’un constat repris d’une autre page', async () => {
    const { audit, home, contact } = await rgaaAudit();
    const [r] = await service.recordResults(audit.id, [{ criterionId: '7.3', sampleId: contact, status: 'NC', author: claude, inferredFrom: [home] }]);
    expect(r.inferredFrom).toEqual([home]);
    await expect(service.recordResults(audit.id, [{ criterionId: '7.3', sampleId: home, status: 'NC', author: claude, inferredFrom: [home] }])).rejects.toThrow(/elle-même/);
  });

  it('un passage de main sans objet ne compte plus, sans qu’on le ferme', async () => {
    const { audit, home } = await rgaaAudit();
    await service.addHandoff(audit.id, { criterionId: '9.1', sampleId: home, author: claude, coverage: 'none', blocker: 'scope', tried: [{ instrument: 'x', outcome: 'y' }], reason: 'r', humanCheck: 'h' });
    expect((await service.getSummary(audit.id)).handoffs).toBe(1);
    await service.recordResult(audit.id, { criterionId: '9.1', sampleId: home, status: 'NC', author: alice });
    expect((await service.getSummary(audit.id)).handoffs).toBe(0);
  });

  it('ne garde que les captures encore citées', async () => {
    const { audit, home } = await rgaaAudit();
    const tool = { origin: 'tool' as const, name: 'axe-core', version: '4' };
    const cap = (n: number) => ({ url: 'https://example.org/', viewport: { width: 1280, height: 800 }, tool, metrics: {}, takenAt: new Date(Date.UTC(2026, 0, n)).toISOString() });
    const nc = { criterionId: '1.1', sampleId: home, status: 'NC', author: tool, evidence: [{ kind: 'selector' as const, value: 'img', captureId: '$capture' }] };
    const a = await service.recordScan(audit.id, { sampleId: home, capture: cap(1), results: [nc] }, new Uint8Array([1]));
    // La proposition de A est validée : sa capture reste citée.
    await service.reviewResult(audit.id, a.results[0].id, { decision: 'validated', by: alice });
    const b = await service.recordScan(audit.id, { sampleId: home, capture: cap(2), results: [{ ...nc, criterionId: '3.2' }] }, new Uint8Array([2]));
    // C remplace la proposition de B : la capture B n'est plus citée, elle part.
    const c = await service.recordScan(audit.id, { sampleId: home, capture: cap(3), results: [] }, new Uint8Array([3]));
    const ids = (await service.getAudit(audit.id)).captures.map((x) => x.id);
    expect(ids).toEqual([a.capture.id, c.capture.id]);
    await expect(service.getCaptureImage(audit.id, b.capture.id)).rejects.toThrow(/introuvable/);
  });

  it('signale les pages attendues absentes de l’échantillon et dit comment la restitution a été vérifiée', async () => {
    const audit = await service.createAudit({
      name: 'Mairie',
      referential: 'rgaa',
      sample: [{ name: 'Accueil', pageType: 'home' }, { name: 'Contact', pageType: 'contact' }],
      absentPageTypes: ['login', 'search', 'help'],
    });
    const crits = getReferential('rgaa').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    await service.recordResults(audit.id, audit.sample.flatMap((s) => crits.map((c) => ({ criterionId: c.id, sampleId: s.id, status: 'C', author: alice }))));
    let d = await conformity(audit.id);
    expect(d.sampleGaps.map((g) => g.type)).toEqual(['legal', 'accessibility', 'sitemap']);
    expect(d.report).toContain('n’a pas indiqué si elles existent sur le site : Mentions légales, Déclaration d’accessibilité, Plan du site');
    expect(d.reviewers).toEqual([{ name: 'Alice', decisions: crits.length * 2 }]);
    expect(d.declaration).toContain('estimée à partir de l’arbre d’accessibilité');
    expect(d.declaration).not.toContain('base de référence du RGAA');
    await service.updateAudit(audit.id, { declaration: { testEnvironment: ['Firefox 128 et NVDA 2024.4'], technologies: [], extraTools: [], derogations: [], exemptions: [] } });
    d = await conformity(audit.id);
    expect(d.declaration).toContain('base de référence du RGAA');
    expect(d.conformity).toBe('totale');
  });
});

describe('livrables WCAG (WCAG-EM)', () => {
  /** Audit WCAG AA finalisé : 1.1.1 non satisfait sur l'accueil (proposé par l'IA, validé), le reste satisfait. */
  async function finishedWcag() {
    const ref = getReferential('wcag');
    const audit = await service.createAudit({
      name: 'Site de la mairie',
      referential: 'wcag',
      targetLevel: 'AA',
      sample: [
        { name: 'Accueil', url: 'https://example.org/' },
        { name: 'Contact', url: 'https://example.org/contact' },
        { name: 'Actualité du 3 mars', url: 'https://example.org/actu/3', pageType: 'random' },
      ],
    });
    await service.updateAudit(audit.id, {
      declaration: { service: 'Site de la mairie', organisation: 'Mairie', auditor: 'Alice', technologies: ['HTML', 'CSS', 'JavaScript'], testEnvironment: ['Firefox et NVDA'], extraTools: [], derogations: [], exemptions: [] },
    });
    const ids = audit.sample.map((s) => s.id);
    const criteria = ref.criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    await service.recordResults(
      audit.id,
      ids.flatMap((sampleId, i) =>
        criteria
          .filter((c) => !(i === 0 && c.id === '1.1.1'))
          .map((c) => ({ criterionId: c.id, sampleId, status: c.id === '1.2.1' ? 'inapplicable' : 'passed', author: alice })),
      ),
    );
    const [p] = await service.recordResults(audit.id, [{ criterionId: '1.1.1', sampleId: ids[0]!, status: 'failed', author: claude, comment: 'Logo sans alternative.' }]);
    await service.reviewResult(audit.id, p!.id, { decision: 'validated', by: alice });
    await service.addFinding(audit.id, {
      title: 'Logo sans alternative',
      description: 'Le logo-lien de l’en-tête n’a pas de texte.',
      impact: 'Le lien est annoncé sans nom.',
      recommendation: 'Ajouter alt="Accueil — Mairie".',
      severity: 'major',
      criterionIds: ['1.1.1'],
      sampleIds: [ids[0]!],
      author: alice,
    });
    return { audit, ids };
  }

  it('produit le rapport et l’évaluation au format de l’outil du W3C', async () => {
    const { audit } = await finishedWcag();
    const d = (await service.getDeliverables(audit.id)) as unknown as import('../src/index.ts').WcagDeliverables;
    expect(d.method).toBe('wcag-em');
    expect(d.scores.conformant).toBe(false);
    expect(d.randomSample).toEqual([{ name: 'Actualité du 3 mars', url: 'https://example.org/actu/3' }]);
    expect(d.lines.find((l) => l.id === '1.1.1')).toMatchObject({ anchor: 'non-text-content', outcome: 'failed' });
    expect(d.missing).toEqual(['Périmètre évalué (1.a)', 'Fonctionnalités essentielles (2.b)', 'Variété des types de pages (2.c)']);
    expect(d.report).toContain('Le site n’est pas conforme au niveau AA : 1 critère de succès');
    expect(d.report).toContain('Recommandation : Ajouter alt="Accueil — Mairie".');
    expect(d.report).not.toContain('Déclaration d’évaluation');

    const ev = d.evaluation as any;
    expect(ev.defineScope).toMatchObject({ wcagVersion: '2.2', conformanceTarget: 'AA', accessibilitySupportBaseline: 'Firefox et NVDA' });
    expect(ev.selectSample.structuredSample.map((s: any) => s.title)).toEqual(['Accueil', 'Contact']);
    expect(ev.selectSample.randomSample[0]).toMatchObject({ id: 'https://example.org/actu/3', type: ['TestSubject', 'Webpage'] });
    const of = (title: string, test: string) => ev.auditSample.find((a: any) => a.subject.title === title && a.test.id === test);
    expect(of('Site de la mairie', 'WCAG22:non-text-content').result).toMatchObject({ outcome: { id: 'earl:failed' }, description: expect.stringContaining('Page concernée : Accueil.') });
    expect(of('Accueil', 'WCAG22:non-text-content')).toMatchObject({ mode: 'earl:semiAuto', result: { description: 'Logo sans alternative.' } });
    expect(of('Contact', 'WCAG22:audio-only-and-video-only-prerecorded').result.outcome.id).toBe('earl:inapplicable');
    // Niveau AA : 55 critères (4.1.1 obsolète exclu), un résultat pour le site et un par page.
    expect(ev.auditSample).toHaveLength(55 * 4);
  });

  it('ajoute la déclaration d’évaluation quand le site est conforme', async () => {
    const { audit, ids } = await finishedWcag();
    await service.recordResults(audit.id, [{ criterionId: '1.1.1', sampleId: ids[0]!, status: 'passed', author: alice, comment: 'Corrigé.' }]);
    const d = (await service.getDeliverables(audit.id)) as unknown as import('../src/index.ts').WcagDeliverables;
    expect(d.scores.conformant).toBe(true);
    expect(d.report).toContain('## Déclaration d’évaluation (WCAG-EM 5.c)');
  });
});

describe('fiabilité : comparaison à un audit de référence', () => {
  it('mesure accord, faux conformes, rappel et calibration d’une passe automatique', async () => {
    const { compareAudits, benchmarkMarkdown } = await import('../src/index.ts');
    const ref = getReferential('rgaa');
    const sample = [{ name: 'Accueil', url: 'https://example.org/' }, { name: 'Contact', url: 'https://example.org/contact' }];
    const reference = await service.createAudit({ name: 'Référence', referential: 'rgaa', sample });
    const candidate = await service.createAudit({ name: 'Automatique', referential: 'rgaa', sample });
    const [r1, r2] = reference.sample;
    const [c1, c2] = candidate.sample;
    await service.recordResults(reference.id, [
      { criterionId: '1.1', sampleId: r1!.id, status: 'NC', author: alice },
      { criterionId: '1.1', sampleId: r2!.id, status: 'C', author: alice },
      { criterionId: '8.5', sampleId: r1!.id, status: 'C', author: alice },
      { criterionId: '8.5', sampleId: r2!.id, status: 'C', author: alice },
    ]);
    await service.recordResults(candidate.id, [
      // Défaut manqué, avec une confiance élevée : le pire cas.
      { criterionId: '1.1', sampleId: c1!.id, status: 'C', author: claude, confidence: 0.9 },
      { criterionId: '1.1', sampleId: c2!.id, status: 'C', author: claude, confidence: 0.9, inferredFrom: [c1!.id] },
      { criterionId: '8.5', sampleId: c1!.id, status: 'C', author: claude, confidence: 0.6 },
    ]);
    const r = compareAudits(await service.getAudit(reference.id), await service.getAudit(candidate.id), ref);
    expect(r.points).toBe(4);
    expect(r.untested).toBe(1);
    expect(r.agreement).toBeCloseTo(2 / 3);
    expect(r.falsePass).toBe(1);
    expect(r.ncRecall).toBe(0);
    // La proposition reprise de l'accueil est plafonnée à 0,7 : elle tombe dans la tranche 0,7 à 0,85.
    expect(r.calibration.find((b) => b.band === '0,85 et plus')).toMatchObject({ points: 1, agreement: 0 });
    expect(r.calibration.find((b) => b.band === '0,7 à 0,85')).toMatchObject({ points: 1, agreement: 1 });
    expect(r.byOrigin.inferred).toMatchObject({ points: 1, agreement: 1 });
    expect(r.disagreements).toEqual([expect.objectContaining({ criterionId: '1.1', page: 'Accueil', reference: 'fail', candidate: 'pass' })]);
    expect(benchmarkMarkdown(r)).toContain('Faux « conforme » (défaut manqué) : **1**');
  });
});

describe('constats repris d’une autre page', () => {
  it('plafonne la confiance d’une proposition reprise, pas celle d’un constat mesuré', async () => {
    const { audit, home, contact } = await rgaaAudit();
    const [mesure, repris] = await service.recordResults(audit.id, [
      { criterionId: '1.1', sampleId: home, status: 'C', author: claude, confidence: 0.95 },
      { criterionId: '1.1', sampleId: contact, status: 'C', author: claude, confidence: 0.95, inferredFrom: [home] },
    ]);
    expect(mesure!.confidence).toBe(0.95);
    expect(repris!.confidence).toBe(0.7);
  });
});

describe('méthodologie suivie par une proposition d’IA', () => {
  // Service sans l'aide des données de test : la règle elle-même.
  let raw: AuditService;
  beforeEach(() => {
    raw = new AuditService(new MemoryStore(), { now: clock() });
  });
  const audit = async () => {
    const a = await raw.createAudit({ name: 'Méthode', referential: 'rgaa', sample: [{ name: 'Accueil', url: 'https://example.org/' }] });
    return { id: a.id, page: a.sample[0]!.id };
  };

  it('exige un commentaire, et la méthodologie de chaque test sur un critère qui a des tests', async () => {
    const { id, page } = await audit();
    const base = { criterionId: '1.2', sampleId: page, status: 'NA', author: claude };
    await expect(raw.recordResults(id, [base])).rejects.toThrow(/sans commentaire/);
    await expect(raw.recordResults(id, [{ ...base, comment: 'Aucune image décorative.' }])).rejects.toThrow(/Manque : 1\.2\.1, 1\.2\.2/);
    await expect(
      raw.recordResults(id, [{ ...base, comment: 'x', checks: [{ testId: '5.1.1', searched: 'tableaux', found: 0, failing: 0 }] }]),
    ).rejects.toThrow(/hors de la proposition/);
  });

  it('rien de visé donne non applicable, pas conforme', async () => {
    const { id, page } = await audit();
    const input = {
      criterionId: '5.1',
      sampleId: page,
      author: claude,
      comment: 'Aucun tableau de données complexe.',
      checks: [{ testId: '5.1.1', searched: 'tableaux de données complexes', found: 0, failing: 0 }],
    };
    await expect(raw.recordResults(id, [{ ...input, status: 'C' }])).rejects.toThrow(/aucun élément visé.*Statut attendu : « NA »/);
    const [r] = await raw.recordResults(id, [{ ...input, status: 'NA' }]);
    expect(r!.checks).toEqual(input.checks);
  });

  it('des éléments trouvés interdisent le non applicable, sauf cas particulier cité', async () => {
    const { id, page } = await audit();
    const title = { criterionId: '8.5', sampleId: page, author: claude, comment: 'Titre présent.', checks: [{ testId: '8.5.1', searched: 'élément <title>', found: 1, failing: 0 }] };
    await expect(raw.recordResults(id, [{ ...title, status: 'NA' }])).rejects.toThrow(/Statut attendu : « C »/);
    await raw.recordResults(id, [{ ...title, status: 'C' }]);
    const media = { criterionId: '4.1', testId: '4.1.1', sampleId: page, author: claude, comment: 'Son d’ambiance.' };
    const found = { testId: '4.1.1', searched: 'médias temporels seulement audio', found: 1, failing: 0 };
    await expect(raw.recordResults(id, [{ ...media, status: 'NA', checks: [found] }])).rejects.toThrow(/Statut attendu : « C »/);
    const decorative = 'Le média temporel est utilisé à des fins décoratives';
    await raw.recordResults(id, [{ ...media, status: 'NA', checks: [{ ...found, particularCase: decorative }] }]);
    await expect(raw.recordResults(id, [{ ...media, status: 'NA', checks: [{ ...found, failing: 1, particularCase: decorative }] }])).rejects.toThrow(/cas particulier/);
  });

  it('un élément en défaut rend le critère non conforme ; le critère suit ses tests', async () => {
    const { id, page } = await audit();
    const r = getReferential('rgaa');
    const tests = r.criteria.find((c) => c.id === '1.2')!.tests.map((t) => t.id);
    const checks = tests.map((testId, i) => ({ testId, searched: 'images décoratives', found: i === 0 ? 2 : 0, failing: i === 0 ? 1 : 0 }));
    const input = { criterionId: '1.2', sampleId: page, author: claude, comment: 'Une image décorative restituée.' };
    await expect(raw.recordResults(id, [{ ...input, status: 'C', checks }])).rejects.toThrow(/1 élément\(s\) sur 2 en défaut.*« NC »/);
    await expect(raw.recordResults(id, [{ ...input, status: 'NC', checks: checks.map((c, i) => (i ? c : { ...c, failing: 3 })) }])).rejects.toThrow(/plus d'éléments en défaut/);
    await raw.recordResults(id, [{ ...input, status: 'NC', checks }]);
  });

  it('ne s’impose ni aux outils ni aux humains ; sans tests (WCAG), un commentaire suffit', async () => {
    const { id, page } = await audit();
    await raw.recordResults(id, [
      { criterionId: '1.2', sampleId: page, status: 'NC', author: { origin: 'tool', name: 'axe-core' } },
      { criterionId: '5.1', sampleId: page, status: 'C', author: alice },
    ]);
    const w = await raw.createAudit({ name: 'WCAG', referential: 'wcag', sample: [{ name: 'Accueil' }] });
    await expect(raw.recordResults(w.id, [{ criterionId: '1.4.3', sampleId: w.sample[0]!.id, status: 'failed', author: claude }])).rejects.toThrow(/sans commentaire/);
    await raw.recordResults(w.id, [{ criterionId: '1.4.3', sampleId: w.sample[0]!.id, status: 'failed', author: claude, comment: 'Texte gris clair sur blanc (F24).' }]);
  });
});
