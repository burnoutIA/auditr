import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getReferential } from '@auditr/referentiels';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AuditError,
  AuditService,
  FileStore,
  MemoryStore,
  type Actor,
  type ConformityScores,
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
beforeEach(() => {
  service = new AuditService(new MemoryStore(), { now: clock() });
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
    const audit = await service.createAudit({ name: 'Mon service', referential: 'rgesn', sample: [{ name: 'ignoré' }] });
    expect(audit.sample).toHaveLength(1);
    expect(audit.sample[0].kind).toBe('service');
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
    // Accueil : 1 C / 1 NC → 50 % ; Contact : 1 C (NA exclu) → 100 % ; moyenne 75 %.
    expect(s.bySample.map((p) => p.rate)).toEqual([0.5, 1]);
    expect(s.average).toBe(0.75);
    expect(s.provisional).toBe(true);
    expect(s.progress).toEqual({ evaluated: 4, total: 212 });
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
      reason: 'Les flashs se jugent sur la vidéo en mouvement ; je ne vois que des images fixes.',
      humanCheck: 'Lire la vidéo d’accueil et compter les flashs par seconde.',
      missingTool: { name: 'Analyse de flashs vidéo', description: 'Mesurer la fréquence des flashs (PEAT)' },
    });
    expect(h.id).toMatch(/^h_/);

    // Le même agent reformule : la déclaration est remplacée, pas dupliquée.
    await service.addHandoff(audit.id, { criterionId: '13.7', author: claude, coverage: 'none', reason: 'idem', humanCheck: 'idem' });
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
      await service.addHandoff(id, { criterionId: crit, author: claude, coverage: 'partial', reason: 'r', humanCheck: 'h', missingTool: tool });
    }
    const list = await service.missingTools();
    expect(list[0]).toMatchObject({ name: tool.name, count: 3, criteria: ['rgaa:7.1', 'rgaa:7.5'] });
  });

  it('refuse un passage de main humain et permet à un humain de le clore', async () => {
    const { audit } = await rgaaAudit();
    await expect(service.addHandoff(audit.id, { criterionId: '1.1', author: alice, coverage: 'none', reason: 'r', humanCheck: 'h' })).rejects.toThrow(/agent/);
    const h = await service.addHandoff(audit.id, { criterionId: '1.1', author: claude, coverage: 'none', reason: 'r', humanCheck: 'h' });
    const closed = await service.closeHandoff(audit.id, h.id, { origin: 'human', name: 'Alice' });
    expect(closed.closed?.by.name).toBe('Alice');
    expect((await service.getSummary(audit.id)).handoffs).toBe(0);
  });
});
