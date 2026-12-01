import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { getSourceFile, getReferential as defaultGetReferential, type Criterion, type Referential, type StatusKind } from '@auditr/referentiels';
import { evaluate, kindOf, latestResults, resultKey, type Evaluation } from './evaluate.ts';
import { citedCaptures, handoffIsOpen, pruneCaptures } from './upkeep.ts';
import {
  AddSampleInput,
  AddScreenInput,
  AnswerInput,
  AskInput,
  type Question,
  type Screen,
  Audit,
  CreateAuditInput,
  FindingInput,
  RecordResultInput,
  ReviewInput,
  UpdateFindingInput,
  ScanInput,
  HandoffInput,
  CorrectInput,
  type Capture,
  type Handoff,
  type Finding,
  type Result,
  type SampleItem,
  type TestCheck,
} from './model.ts';
import { score, type Scores } from './scoring.ts';
import { buildDeliverables, readiness, type Deliverables, type PreviousRun, type Readiness } from './deliverables.ts';
import { fillRgaaGrid, GRID_PAGES } from './grille.ts';
import { questionnaireMarkdown } from './questionnaire.ts';
import { buildRgesnDeliverables, fillRgesnTool, RGESN_TOOL_FILE, type RgesnDeliverables } from './rgesn-declaration.ts';
import { buildWcagDeliverables, type WcagDeliverables } from './wcag-report.ts';
import type { AuditStore } from './store.ts';

export class AuditError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'conflict',
    message: string,
  ) {
    super(message);
  }
}

/** Confiance maximale d'une proposition reprise d'une autre page (inferredFrom). */
export const INFERRED_MAX_CONFIDENCE = 0.7;

type Kind = 'pass' | 'fail' | 'inapplicable';

/** Statut d'un test d'après la méthodologie suivie : rien de visé, NA ; un élément en défaut, NC ; sinon C. */
export function checkStatus(c: TestCheck): { kind: Kind; why: string } {
  if (c.found === 0) return { kind: 'inapplicable', why: `${c.testId} : aucun élément visé trouvé (« ${c.searched} »)` };
  if (c.particularCase) return { kind: 'inapplicable', why: `${c.testId} : cas particulier (« ${c.particularCase} »)` };
  if (c.failing > 0) return { kind: 'fail', why: `${c.testId} : ${c.failing} élément(s) sur ${c.found} en défaut` };
  return { kind: 'pass', why: `${c.testId} : ${c.found} élément(s) visé(s), aucun en défaut` };
}

/**
 * Une proposition d'IA dit pourquoi, et, sur un critère qui a des tests (RGAA, RAAM), comment
 * elle a suivi la méthodologie de chacun : ce qu'elle a cherché, trouvé, et trouvé en défaut.
 * Le statut proposé doit suivre : rien de visé donne non applicable, des éléments trouvés
 * l'interdisent (sauf cas particulier cité), un élément en défaut rend non conforme. Le critère
 * est non conforme si un test l'est, non applicable si tous le sont, conforme sinon.
 */
function checkMethod(ref: Referential, criterion: Criterion, input: RecordResultInput): void {
  const where = `${criterion.id}${input.testId ? ` (test ${input.testId})` : ''}`;
  if (!input.comment?.trim()) throw new AuditError('invalid', `Proposition sur ${where} sans commentaire : dis pourquoi ce statut.`);
  if (!criterion.tests.length) return;
  const expected = input.testId ? [input.testId] : criterion.tests.map((t) => t.id);
  const checks = input.checks ?? [];
  const extra = checks.filter((c) => !expected.includes(c.testId)).map((c) => c.testId);
  if (extra.length) throw new AuditError('invalid', `checks sur ${where} : tests hors de la proposition (${extra.join(', ')})`);
  const missing = expected.filter((id) => !checks.some((c) => c.testId === id));
  if (missing.length) {
    throw new AuditError(
      'invalid',
      `Proposition sur ${where} : dis comment tu as suivi la méthodologie de chaque test (checks : testId, searched, found, failing). Manque : ${missing.join(', ')}. Si un test n'a pas pu être fait, propose au niveau des tests faits et passe la main pour les autres.`,
    );
  }
  for (const c of checks) {
    if (c.failing > c.found) throw new AuditError('invalid', `${c.testId} : plus d'éléments en défaut (${c.failing}) que d'éléments trouvés (${c.found})`);
    if (c.particularCase && c.failing > 0) {
      throw new AuditError('invalid', `${c.testId} : un cas particulier rend le test non applicable, il ne peut pas avoir d'éléments en défaut. Ne compte pas dans found les éléments que le cas particulier exclut.`);
    }
  }
  const derived = checks.map(checkStatus);
  const kind: Kind = derived.some((d) => d.kind === 'fail') ? 'fail' : derived.every((d) => d.kind === 'inapplicable') ? 'inapplicable' : 'pass';
  const proposed = ref.statuses.find((s) => s.code === input.status)!.kind;
  const same = proposed === kind || (kind === 'fail' && proposed === 'partial');
  if (!same) {
    const code = ref.statuses.find((s) => s.kind === kind)?.code ?? kind;
    throw new AuditError(
      'invalid',
      `Le statut « ${input.status} » sur ${where} ne suit pas la méthodologie : ${derived.map((d) => d.why).join(' ; ')}. Statut attendu : « ${code} ». Corrige le statut, ou ce que tu as compté.`,
    );
  }
}

const shortId = (prefix: string, bytes = 4) => `${prefix}${randomBytes(bytes).toString('hex')}`;

function slug(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export interface AuditSummary {
  id: string;
  name: string;
  referential: Audit['referential'];
  sample: number;
  findings: number;
  pending: number;
  /** Passages de main ouverts : points que l'agent laisse à un humain. */
  handoffs: number;
  scores: Scores;
  /** Dernière capture des premiers éléments scannés (vignettes de l'interface). */
  previews: { sampleId: string; captureId: string }[];
  updatedAt: string;
}

export interface CriterionView {
  criterion: Criterion;
  overall: StatusKind;
  bySample: { sampleId: string; status: StatusKind; tests: { testId: string; status: StatusKind }[] }[];
  results: Result[];
  findings: Finding[];
  handoffs: Handoff[];
  /** Questions au commanditaire qui portent sur ce critère, avec leur réponse. */
  questions: Question[];
}

/** Ligne de la planche : un critère, son statut effectif et ce qui l'attend. */
export interface BoardCriterion {
  id: string;
  number: string;
  themeId: string;
  title: string;
  level?: string;
  tests: { id: string; number: string }[];
  overall: StatusKind;
  /** Statut effectif par élément d'échantillon. */
  bySample: Record<string, StatusKind>;
  /** Propositions (outil / IA) en attente de revue, par élément d'échantillon. */
  pendingBySample: Record<string, number>;
  pending: number;
  /** Passages de main encore ouverts. */
  handoffs: number;
  findings: number;
}

/** Tout ce dont l'interface a besoin pour afficher un audit, en une requête. */
export interface BoardView {
  audit: Audit;
  referential: Pick<Referential, 'id' | 'version' | 'name' | 'shortName' | 'statuses' | 'themes' | 'defaultScope' | 'domain'>;
  criteria: BoardCriterion[];
  summary: AuditSummary;
  /** Audit finalisé ? Les livrables ne sont proposés qu'à cette condition. */
  readiness: Readiness;
}

export interface AuditEvent {
  type: 'created' | 'updated' | 'deleted';
  auditId: string;
  at: string;
}

export interface ServiceOptions {
  now?: () => Date;
  /** Appelé après chaque écriture réussie (diffusion temps réel vers l'UI). */
  onChange?: (event: AuditEvent) => void;
  getReferential?: (id: Audit['referential']['id']) => Referential;
}

/**
 * Point d'entrée unique des opérations d'audit. L'API HTTP, le serveur MCP et
 * l'interface passent tous par ce service : mêmes validations, mêmes règles.
 */
export class AuditService {
  private readonly now: () => Date;
  private readonly getRef: (id: Audit['referential']['id']) => Referential;
  private readonly onChange: (event: AuditEvent) => void;
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: AuditStore,
    opts: ServiceOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.getRef = opts.getReferential ?? defaultGetReferential;
    this.onChange = opts.onChange ?? (() => {});
  }

  private emit(type: AuditEvent['type'], auditId: string): void {
    try {
      this.onChange({ type, auditId, at: this.now().toISOString() });
    } catch {
      // Un abonné défaillant ne doit jamais faire échouer une écriture.
    }
  }

  // ── Lecture ──────────────────────────────────────────────────────────────

  async listAudits(): Promise<AuditSummary[]> {
    const audits = await this.store.list();
    return audits
      .map((a) => this.summarize(a))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getAudit(id: string): Promise<Audit> {
    const audit = await this.store.get(id);
    if (!audit) throw new AuditError('not_found', `Audit introuvable : ${id}`);
    return audit;
  }

  /**
   * Archives HAR des pages figées de l'audit, à rejouer sans réseau (chemins sur
   * le disque). Vide si aucune page n'est figée. Toutes sont rejouées ensemble :
   * une navigation vers une autre page de l'échantillon reste dans les archives.
   */
  async replayArchives(id: string): Promise<string[]> {
    const audit = await this.getAudit(id);
    const names = [...new Set(audit.sample.flatMap((s) => (s.archive ? [s.archive] : [])))];
    if (!names.length) return [];
    if (!this.store.assetPath) throw new AuditError('invalid', 'Pages figées : ce stockage ne garde pas les archives sur le disque');
    const paths = names.map((n) => this.store.assetPath!(id, n));
    const missing = paths.filter((p) => !existsSync(p));
    if (missing.length) throw new AuditError('invalid', `Archive de page figée introuvable : ${missing.join(', ')}`);
    return paths;
  }

  async getSummary(id: string): Promise<AuditSummary> {
    return this.summarize(await this.getAudit(id));
  }

  async getCriterion(auditId: string, criterionId: string): Promise<CriterionView> {
    const audit = await this.getAudit(auditId);
    const ref = this.referentialOf(audit);
    const criterion = this.criterionOf(ref, criterionId);
    const ev = evaluate(audit, ref);
    const resultsFor = audit.results.filter((r) => r.criterionId === criterionId);
    return {
      criterion,
      overall: ev.overall.get(criterionId) ?? 'untested',
      bySample: audit.sample.map((s) => ({
        sampleId: s.id,
        status: ev.bySample.get(s.id)?.get(criterionId) ?? 'untested',
        tests: criterion.tests.map((t) => ({
          testId: t.id,
          status: this.effectiveTest(audit, ref, s.id, criterionId, t.id),
        })),
      })),
      results: resultsFor,
      findings: audit.findings.filter((f) => f.criterionIds.includes(criterionId)),
      handoffs: audit.handoffs.filter((h) => h.criterionId === criterionId),
      questions: audit.questions.filter((q) => q.criterionIds.includes(criterionId)),
    };
  }

  /** Vue d'ensemble d'un audit pour l'interface : statuts effectifs par critère et par élément. */
  async getBoard(auditId: string): Promise<BoardView> {
    const audit = await this.getAudit(auditId);
    const ref = this.referentialOf(audit);
    const { evaluation: ev } = this.evaluation(audit);
    const openHandoffs = audit.handoffs.filter((h) => handoffIsOpen(audit, h, ev));
    const criteria = ev.criteria.map((c): BoardCriterion => {
      const bySample: Record<string, StatusKind> = {};
      const pendingBySample: Record<string, number> = {};
      for (const s of audit.sample) {
        bySample[s.id] = ev.bySample.get(s.id)?.get(c.id) ?? 'untested';
        pendingBySample[s.id] = 0;
      }
      let pending = 0;
      for (const r of ev.pending) {
        if (r.criterionId !== c.id || !(r.sampleId in pendingBySample)) continue;
        pendingBySample[r.sampleId]++;
        pending++;
      }
      return {
        id: c.id,
        number: c.number,
        themeId: c.themeId,
        title: c.title,
        level: c.level,
        tests: c.tests.map((t) => ({ id: t.id, number: t.number })),
        overall: ev.overall.get(c.id) ?? 'untested',
        bySample,
        pendingBySample,
        pending,
        handoffs: openHandoffs.filter((h) => h.criterionId === c.id).length,
        findings: audit.findings.filter((f) => f.criterionIds.includes(c.id)).length,
      };
    });
    const { id, version, name, shortName, statuses, themes, defaultScope, domain } = ref;
    return {
      audit,
      referential: { id, version, name, shortName, statuses, themes, defaultScope, domain },
      criteria,
      summary: this.summarize(audit),
      readiness: readiness(ev),
    };
  }

  /**
   * Livrables (rapport de restitution, déclaration d'accessibilité), seulement
   * pour un audit finalisé : plus de point non testé, plus de proposition en attente.
   */
  async getDeliverables(auditId: string): Promise<Deliverables | RgesnDeliverables | WcagDeliverables> {
    const audit = await this.getAudit(auditId);
    const ref = this.referentialOf(audit);
    const { evaluation, scores } = this.evaluation(audit);
    const ready = readiness(evaluation);
    if (!ready.ready) throw new AuditError('conflict', `L’audit n’est pas finalisé : ${ready.blockers.join(' ; ')}.`);
    if (scores.method === 'rgesn') return buildRgesnDeliverables(audit, ref, evaluation, scores, ready, await this.previousRgesn(audit));
    if (scores.method === 'wcag-em') return buildWcagDeliverables(audit, ref, evaluation, scores, ready);
    // Contre-audit : statuts de l'audit d'origine, s'il existe encore et porte sur la même version.
    let previous: PreviousRun | undefined;
    if (audit.previous) {
      const before = await this.store.get(audit.previous.auditId);
      if (before && before.referential.version === audit.referential.version) {
        const ev = this.evaluation(before);
        previous = { name: before.name, date: audit.previous.date, overall: ev.evaluation.overall, scores: ev.scores };
      }
    }
    return buildDeliverables(audit, ref, evaluation, scores, previous);
  }

  /** Score de l'évaluation précédente (contre-audit RGESN), pour la déclaration. */
  private async previousRgesn(audit: Audit): Promise<{ date: string; score: number | null } | undefined> {
    if (!audit.previous) return undefined;
    const before = await this.store.get(audit.previous.auditId);
    if (!before || before.referential.version !== audit.referential.version) return undefined;
    const s = this.evaluation(before).scores;
    return s.method === 'rgesn' ? { date: audit.previous.date, score: s.score } : undefined;
  }

  /** Tableur officiel de déclaration d'écoconception (Arcep, xlsx) rempli, pour un audit RGESN 2024 finalisé. */
  async getRgesnTool(auditId: string): Promise<Uint8Array> {
    const audit = await this.getAudit(auditId);
    const ref = this.referentialOf(audit);
    const { evaluation } = this.evaluation(audit);
    const ready = readiness(evaluation);
    if (!ready.ready) throw new AuditError('conflict', `L’audit n’est pas finalisé : ${ready.blockers.join(' ; ')}.`);
    if (ref.id !== 'rgesn' || ref.version !== '2024') throw new AuditError('invalid', 'Le tableur de déclaration de l’Arcep n’existe que pour le RGESN 2024.');
    return fillRgesnTool(getSourceFile('rgesn', RGESN_TOOL_FILE), audit, ref, evaluation, await this.previousRgesn(audit));
  }

  /** Grille d'audit officielle (modèle DINUM, ODS) remplie, pour un audit RGAA 4.1.2 finalisé. */
  async getGrid(auditId: string): Promise<Uint8Array> {
    const audit = await this.getAudit(auditId);
    const ref = this.referentialOf(audit);
    const { evaluation } = this.evaluation(audit);
    const ready = readiness(evaluation);
    if (!ready.ready) throw new AuditError('conflict', `L’audit n’est pas finalisé : ${ready.blockers.join(' ; ')}.`);
    if (ref.id !== 'rgaa' || ref.version !== '4.1.2') throw new AuditError('invalid', 'La grille officielle n’existe que pour le RGAA 4.1.2.');
    if (audit.sample.length > GRID_PAGES) throw new AuditError('invalid', `La grille officielle prévoit ${GRID_PAGES} pages ; l’échantillon en compte ${audit.sample.length}.`);
    const last = audit.results.reduce((m, r) => ((r.review.at ?? r.createdAt) > m ? (r.review.at ?? r.createdAt) : m), audit.createdAt);
    return fillRgaaGrid(getSourceFile('rgaa', 'grille-audit-4.1.2.ods'), audit, ref, evaluation, {
      date: new Date(last).toLocaleDateString('fr-FR'),
      auditor: audit.declaration?.auditor,
      site: audit.declaration?.service || audit.name,
    });
  }

  /** Points restant à évaluer, dans l'ordre du référentiel. Sert de « fil » à l'IA comme à l'humain. */
  async remaining(auditId: string, opts: { sampleId?: string; limit?: number; agent?: string } = {}) {
    const audit = await this.getAudit(auditId);
    const ev = evaluate(audit, this.referentialOf(audit));
    // Pour un agent : ce qu'il a déjà examiné (proposition en attente ou passage de main) n'est plus « à faire ».
    const handled = new Set<string>();
    if (opts.agent) {
      for (const r of audit.results) if (r.author.name === opts.agent && r.review.state === 'proposed') handled.add(`${r.sampleId}|${r.criterionId}`);
      for (const h of audit.handoffs) {
        if (h.author.name !== opts.agent || h.closed) continue;
        for (const s of h.sampleId ? [h.sampleId] : audit.sample.map((x) => x.id)) handled.add(`${s}|${h.criterionId}`);
      }
      // Une question sans réponse met le critère en attente ; la réponse le remet dans le fil.
      for (const q of audit.questions) {
        if (q.answer) continue;
        for (const cid of q.criterionIds) for (const s of audit.sample) handled.add(`${s.id}|${cid}`);
      }
    }
    const out: { sampleId: string; criterionId: string; title: string }[] = [];
    for (const s of audit.sample) {
      if (opts.sampleId && s.id !== opts.sampleId) continue;
      for (const c of ev.criteria) {
        if (ev.bySample.get(s.id)!.get(c.id) === 'untested' && !handled.has(`${s.id}|${c.id}`)) out.push({ sampleId: s.id, criterionId: c.id, title: c.title });
        if (opts.limit && out.length >= opts.limit) return out;
      }
    }
    return out;
  }

  // ── Audit ────────────────────────────────────────────────────────────────

  async createAudit(input: CreateAuditInput): Promise<Audit> {
    const data = CreateAuditInput.parse(input);
    const ref = this.getRef(data.referential);
    const unknown = (data.criteriaSubset ?? []).filter((id) => !ref.criteria.some((c) => c.id === id));
    if (unknown.length) throw new AuditError('invalid', `Critères inconnus : ${unknown.join(', ')}`);

    const now = this.now().toISOString();
    const kind = ref.defaultScope;
    const sample: SampleItem[] =
      kind === 'service'
        ? [
            {
              id: shortId('s_'),
              kind,
              name: data.name,
              screens: (data.sample ?? [])
                .filter((s) => s.url)
                .map((s) => ({ ...AddScreenInput.parse({ name: s.name, url: s.url, description: s.description }), id: shortId('e_') })),
            },
          ]
        : (data.sample ?? []).map((s) => ({ ...AddSampleInput.parse(s), id: shortId('s_'), kind, screens: [] }));

    const audit = Audit.parse({
      schemaVersion: 1,
      id: `${slug(data.name) || 'audit'}-${randomBytes(2).toString('hex')}`,
      name: data.name,
      description: data.description,
      referential: { id: ref.id, version: ref.version },
      targetLevel: data.targetLevel,
      criteriaSubset: data.criteriaSubset ?? [],
      absentPageTypes: data.absentPageTypes ?? [],
      sample,
      results: [],
      findings: [],
      createdAt: now,
      updatedAt: now,
    });
    await this.store.save(audit);
    this.emit('created', audit.id);
    return audit;
  }

  async updateAudit(
    id: string,
    patch: Partial<Pick<Audit, 'name' | 'description' | 'targetLevel' | 'criteriaSubset' | 'declaration' | 'absentPageTypes'>>,
  ): Promise<Audit> {
    return this.mutate(id, (audit, ref) => {
      if (patch.criteriaSubset) {
        const unknown = patch.criteriaSubset.filter((cid) => !ref.criteria.some((c) => c.id === cid));
        if (unknown.length) throw new AuditError('invalid', `Critères inconnus : ${unknown.join(', ')}`);
      }
      Object.assign(audit, patch);
    });
  }

  /**
   * Contre-audit : un nouvel audit sur le même échantillon (pages, rôles, pages
   * absentes) et avec les mêmes informations de déclaration, sans aucun résultat.
   * Ses livrables comparent avec l'audit d'origine, qui doit être finalisé.
   */
  async createCounterAudit(auditId: string, name?: string): Promise<Audit> {
    const source = await this.getAudit(auditId);
    const { evaluation } = this.evaluation(source);
    const ready = readiness(evaluation);
    if (!ready.ready) throw new AuditError('conflict', `L’audit d’origine n’est pas finalisé : ${ready.blockers.join(' ; ')}.`);
    const date = source.results.reduce((m, r) => ((r.review.at ?? r.createdAt) > m ? (r.review.at ?? r.createdAt) : m), source.createdAt);
    const audit = await this.createAudit({
      name: name?.trim() || `${source.name} (contre-audit)`,
      description: source.description,
      referential: source.referential.id,
      targetLevel: source.targetLevel,
      criteriaSubset: source.criteriaSubset,
      sample:
        this.getRef(source.referential.id).defaultScope === 'service'
          ? source.sample.flatMap((s) => s.screens).map(({ name: n, url, description }) => ({ name: n, url, description }))
          : source.sample.map(({ name: n, url, pageType, platform, description }) => ({ name: n, url, pageType, platform, description })),
      absentPageTypes: source.absentPageTypes,
    });
    return this.mutate(audit.id, (a) => {
      a.previous = { auditId: source.id, name: source.name, date };
      // La déclaration garde sa date d'établissement ; la mise à jour sera la date du contre-audit.
      const base = source.declaration ?? { technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] };
      a.declaration = { ...base, establishedOn: base.establishedOn ?? date.slice(0, 10), updatedOn: undefined };
    });
  }

  async deleteAudit(id: string): Promise<void> {
    await this.getAudit(id);
    await this.store.delete(id);
    this.emit('deleted', id);
  }

  // ── Échantillon ──────────────────────────────────────────────────────────

  async addSample(auditId: string, input: AddSampleInput): Promise<SampleItem> {
    let item!: SampleItem;
    await this.mutate(auditId, (audit, ref) => {
      if (ref.defaultScope === 'service') {
        throw new AuditError('invalid', `${ref.shortName} s'évalue sur le service entier : pas d'échantillon à ajouter`);
      }
      item = { ...AddSampleInput.parse(input), id: shortId('s_'), kind: ref.defaultScope, screens: [] };
      audit.sample.push(item);
    });
    return item;
  }

  async updateSample(auditId: string, sampleId: string, patch: Partial<AddSampleInput>): Promise<SampleItem> {
    let item!: SampleItem;
    await this.mutate(auditId, (audit) => {
      item = this.sampleOf(audit, sampleId);
      Object.assign(item, AddSampleInput.partial().parse(patch));
    });
    return item;
  }

  /** Supprime un élément, ses résultats, et le retire des non-conformités (supprimées si orphelines). */
  async removeSample(auditId: string, sampleId: string): Promise<void> {
    const images: string[] = [];
    await this.mutate(auditId, (audit, ref) => {
      for (const c of audit.captures) if (c.sampleId === sampleId && c.image) images.push(c.image);
      this.sampleOf(audit, sampleId);
      if (ref.defaultScope === 'service') throw new AuditError('invalid', "L'élément « service » ne peut pas être supprimé");
      audit.sample = audit.sample.filter((s) => s.id !== sampleId);
      audit.results = audit.results.filter((r) => r.sampleId !== sampleId);
      for (const r of audit.results) r.inferredFrom = r.inferredFrom.filter((s) => s !== sampleId);
      audit.captures = audit.captures.filter((c) => c.sampleId !== sampleId);
      audit.handoffs = audit.handoffs.filter((h) => h.sampleId !== sampleId);
      for (const f of audit.findings) f.sampleIds = f.sampleIds.filter((s) => s !== sampleId);
      audit.findings = audit.findings.filter((f) => f.sampleIds.length > 0);
    });
    await Promise.all(images.map((name) => this.store.deleteAsset(auditId, name).catch(() => undefined)));
  }

  // ── Écrans mesurés (portée « service ») ─────────────────────────────────

  /** Ajoute un écran mesuré à l'élément « service » (RGESN). */
  async addScreen(auditId: string, input: AddScreenInput): Promise<Screen> {
    let screen!: Screen;
    await this.mutate(auditId, (audit, ref) => {
      const service = this.serviceItem(audit, ref);
      screen = { ...AddScreenInput.parse(input), id: shortId('e_') };
      service.screens.push(screen);
    });
    return screen;
  }

  async updateScreen(auditId: string, screenId: string, patch: Partial<AddScreenInput>): Promise<Screen> {
    let screen!: Screen;
    await this.mutate(auditId, (audit, ref) => {
      screen = this.screenOf(this.serviceItem(audit, ref), screenId);
      Object.assign(screen, AddScreenInput.partial().parse(patch));
    });
    return screen;
  }

  /**
   * Retire un écran mesuré. Ses captures partent, sauf celles qu'une preuve
   * active cite encore : elles restent pour que la preuve garde son image.
   */
  async removeScreen(auditId: string, screenId: string): Promise<void> {
    const removed: string[] = [];
    await this.mutate(auditId, (audit, ref) => {
      const service = this.serviceItem(audit, ref);
      this.screenOf(service, screenId);
      service.screens = service.screens.filter((e) => e.id !== screenId);
      const cited = citedCaptures(audit);
      audit.captures = audit.captures.filter((c) => {
        const drop = c.screenId === screenId && !cited.has(c.id);
        if (drop && c.image) removed.push(c.image);
        return !drop;
      });
    });
    await Promise.all(removed.map((name) => this.store.deleteAsset(auditId, name).catch(() => undefined)));
  }

  // ── Résultats ────────────────────────────────────────────────────────────

  /**
   * Enregistre une évaluation. Un humain est réputé valider ce qu'il saisit ;
   * un outil ou une IA produit une **proposition** à revoir.
   */
  async recordResult(auditId: string, input: RecordResultInput): Promise<Result> {
    const [r] = await this.recordResults(auditId, [input]);
    return r;
  }

  async recordResults(auditId: string, inputs: RecordResultInput[]): Promise<Result[]> {
    const created: Result[] = [];
    await this.mutate(auditId, (audit, ref) => {
      for (const raw of inputs) created.push(this.addResult(audit, ref, raw));
    });
    return created;
  }

  /**
   * Enregistre le passage d'un outil sur un élément : la capture (image et
   * mesures) et ses propositions, en une seule écriture.
   *
   * Les propositions encore non revues du même outil sur cet élément sont
   * marquées `superseded` : un nouveau scan remplace l'ancien, et un problème
   * corrigé entre-temps disparaît de la revue. Ce qu'un humain a déjà validé
   * ou rejeté n'est pas touché.
   */
  /**
   * Enregistre un scan : la capture, et les propositions de l'outil.
   * - Les propositions encore en attente du même outil sur cette page sont remplacées (`superseded`).
   * - Un point déjà évalué (résultat validé ou posé par un humain, sur le test ou sur le critère entier)
   *   n'est pas reproposé : la proposition est ignorée et comptée dans `alreadyDone`.
   */
  async recordScan(
    auditId: string,
    input: ScanInput,
    image?: Uint8Array,
  ): Promise<{ capture: Capture; results: Result[]; superseded: number; alreadyDone: number }> {
    const data = ScanInput.parse(input);
    if (data.capture.tool.origin !== 'tool') throw new AuditError('invalid', 'Un scan est produit par un outil (origin "tool")');
    const captureId = shortId('c_', 6);
    const imageName = image ? `${captureId}.png` : undefined;
    let capture!: Capture;
    const results: Result[] = [];
    let superseded = 0;
    let alreadyDone = 0;
    const removed: string[] = [];
    await this.mutate(auditId, (audit, ref) => {
      const done = latestResults(audit);
      const item = this.sampleOf(audit, data.sampleId);
      if (data.screenId) this.screenOf(item, data.screenId);
      capture = { ...data.capture, id: captureId, sampleId: data.sampleId, screenId: data.screenId, image: imageName };
      audit.captures.push(capture);
      // Sur un service (RGESN), un écran mesuré à nouveau ne remplace que les propositions tirées de ses propres captures.
      const screenOf = new Map(audit.captures.map((c) => [c.id, c.screenId]));
      const fromThisScreen = (r: Result) => !data.screenId || r.evidence.some((e) => e.captureId && screenOf.get(e.captureId) === data.screenId);
      for (const r of audit.results) {
        if (
          r.sampleId === data.sampleId &&
          r.review.state === 'proposed' &&
          r.author.origin === 'tool' &&
          r.author.name === data.capture.tool.name &&
          fromThisScreen(r)
        ) {
          r.review = { state: 'superseded', at: this.now().toISOString(), comment: `Remplacé par la capture ${captureId}` };
          superseded++;
        }
      }
      for (const raw of data.results) {
        if (raw.author.origin !== 'tool') throw new AuditError('invalid', 'Les résultats d’un scan viennent de l’outil');
        const point = { sampleId: data.sampleId, criterionId: raw.criterionId };
        if (done.has(resultKey({ ...point, testId: raw.testId })) || done.has(resultKey(point))) {
          alreadyDone++;
          continue;
        }
        const evidence = (raw.evidence ?? []).map((e) => (e.captureId === '$capture' ? { ...e, captureId } : e));
        results.push(this.addResult(audit, ref, { ...raw, sampleId: data.sampleId, evidence }));
      }
      // Une fois les anciennes propositions remplacées, leurs captures non citées partent.
      pruneCaptures(audit, data.sampleId, data.capture.tool.name, captureId, removed, data.screenId);
    }, async () => {
      // L'image est écrite avant le JSON qui la référence.
      if (image && imageName) await this.store.putAsset(auditId, imageName, image);
    });
    // Les images des captures remplacées sont supprimées une fois le JSON écrit.
    for (const name of removed) await this.store.deleteAsset(auditId, name).catch(() => undefined);
    return { capture, results, superseded, alreadyDone };
  }

  // ── Questions au commanditaire ───────────────────────────────────────────

  /**
   * Pose des questions. Une question identique (mêmes critères, même texte)
   * déjà posée et sans réponse n'est pas dupliquée.
   */
  async askQuestions(auditId: string, inputs: AskInput[]): Promise<Question[]> {
    const out: Question[] = [];
    await this.mutate(auditId, (audit, ref) => {
      for (const raw of inputs) {
        const data = AskInput.parse(raw);
        for (const cid of data.criterionIds) this.criterionOf(ref, cid);
        const same = audit.questions.find(
          (q) => !q.answer && q.question.trim() === data.question.trim() && [...q.criterionIds].sort().join() === [...data.criterionIds].sort().join(),
        );
        if (same) {
          out.push(same);
          continue;
        }
        const q: Question = { id: shortId('q_'), ...data, createdAt: this.now().toISOString() };
        audit.questions.push(q);
        out.push(q);
      }
    });
    return out;
  }

  /** Enregistre (ou corrige) la réponse à une question. Seul un humain répond. */
  async answerQuestion(auditId: string, questionId: string, input: AnswerInput): Promise<Question> {
    const data = AnswerInput.parse(input);
    let q!: Question;
    await this.mutate(auditId, (audit) => {
      q = audit.questions.find((x) => x.id === questionId)!;
      if (!q) throw new AuditError('not_found', `Question introuvable : ${questionId}`);
      q.answer = { text: data.text, sources: data.sources ?? [], respondent: data.respondent, by: data.by, at: this.now().toISOString() };
    });
    return q;
  }

  /** Retire une question (humain seulement : le MCP ne supprime rien). */
  /** Questionnaire à envoyer au commanditaire (Markdown) : les questions sans réponse, par thématique. */
  async getQuestionnaire(auditId: string): Promise<string> {
    const audit = await this.getAudit(auditId);
    return questionnaireMarkdown(audit, this.referentialOf(audit));
  }

  async removeQuestion(auditId: string, questionId: string): Promise<void> {
    await this.mutate(auditId, (audit) => {
      if (!audit.questions.some((q) => q.id === questionId)) throw new AuditError('not_found', `Question introuvable : ${questionId}`);
      audit.questions = audit.questions.filter((q) => q.id !== questionId);
    });
  }

  // ── Passages de main ─────────────────────────────────────────────────────

  /**
   * L'agent déclare ce qu'il ne peut pas trancher sur un critère. Une nouvelle
   * déclaration du même agent sur le même point remplace la précédente.
   */
  async addHandoff(auditId: string, input: HandoffInput): Promise<Handoff> {
    const data = HandoffInput.parse(input);
    let handoff!: Handoff;
    await this.mutate(auditId, (audit, ref) => {
      const criterion = this.criterionOf(ref, data.criterionId);
      if (data.testId && !criterion.tests.some((t) => t.id === data.testId)) {
        throw new AuditError('invalid', `Le test ${data.testId} n'appartient pas au critère ${criterion.id}`);
      }
      if (data.sampleId) this.sampleOf(audit, data.sampleId);
      if (data.author.origin === 'human') throw new AuditError('invalid', 'Un passage de main vient d’un agent ou d’un outil');
      const same = (h: Handoff) =>
        !h.closed && h.criterionId === data.criterionId && h.testId === data.testId && h.sampleId === data.sampleId && h.author.name === data.author.name;
      audit.handoffs = audit.handoffs.filter((h) => !same(h));
      handoff = { id: shortId('h_'), evidence: [], ...data, createdAt: this.now().toISOString() };
      audit.handoffs.push(handoff);
    });
    return handoff;
  }

  async closeHandoff(auditId: string, handoffId: string, by: { origin: 'human'; name: string }): Promise<Handoff> {
    let handoff!: Handoff;
    await this.mutate(auditId, (audit) => {
      handoff = audit.handoffs.find((h) => h.id === handoffId)!;
      if (!handoff) throw new AuditError('not_found', `Passage de main introuvable : ${handoffId}`);
      if (by?.origin !== 'human') throw new AuditError('invalid', 'Seul un humain clôt un passage de main');
      handoff.closed = { by, at: this.now().toISOString() };
    });
    return handoff;
  }

  /**
   * Outils manquants signalés par les agents, tous audits confondus, du plus
   * demandé au moins demandé. C'est la feuille de route de l'automatisation.
   */
  async missingTools(): Promise<{ name: string; descriptions: string[]; criteria: string[]; count: number }[]> {
    const byName = new Map<string, { name: string; descriptions: Set<string>; criteria: Set<string>; count: number }>();
    for (const audit of await this.store.list()) {
      for (const h of audit.handoffs) {
        if (!h.missingTool) continue;
        const key = h.missingTool.name.trim().toLowerCase();
        const e = byName.get(key) ?? { name: h.missingTool.name.trim(), descriptions: new Set(), criteria: new Set(), count: 0 };
        e.descriptions.add(h.missingTool.description);
        e.criteria.add(`${audit.referential.id}:${h.criterionId}`);
        e.count++;
        byName.set(key, e);
      }
    }
    return [...byName.values()]
      .map((e) => ({ name: e.name, descriptions: [...e.descriptions], criteria: [...e.criteria].sort(), count: e.count }))
      .sort((a, b) => b.criteria.length - a.criteria.length || b.count - a.count);
  }

  async getCaptureImage(auditId: string, captureId: string): Promise<Uint8Array> {
    const audit = await this.getAudit(auditId);
    const capture = audit.captures.find((c) => c.id === captureId);
    if (!capture?.image) throw new AuditError('not_found', `Capture introuvable : ${captureId}`);
    const data = await this.store.getAsset(auditId, capture.image);
    if (!data) throw new AuditError('not_found', `Image de la capture ${captureId} absente`);
    return data;
  }

  private addResult(audit: Audit, ref: Referential, raw: RecordResultInput): Result {
    const input = RecordResultInput.parse(raw);
    const criterion = this.criterionOf(ref, input.criterionId);
    if (input.testId && !criterion.tests.some((t) => t.id === input.testId)) {
      throw new AuditError('invalid', `Le test ${input.testId} n'appartient pas au critère ${criterion.id}`);
    }
    this.sampleOf(audit, input.sampleId);
    if (!ref.statuses.some((s) => s.code === input.status)) {
      throw new AuditError(
        'invalid',
        `Statut « ${input.status} » invalide pour ${ref.shortName} (attendus : ${ref.statuses.map((s) => s.code).join(', ')})`,
      );
    }
    if (input.author.origin === 'ai') checkMethod(ref, criterion, input);
    for (const sid of input.inferredFrom ?? []) {
      if (sid === input.sampleId) throw new AuditError('invalid', 'Un constat ne peut pas être repris de la page elle-même');
      this.sampleOf(audit, sid);
    }
    for (const e of input.evidence ?? []) {
      if (e.captureId && !audit.captures.some((c) => c.id === e.captureId)) {
        throw new AuditError('invalid', `Capture inconnue dans une preuve : ${e.captureId}`);
      }
    }
    const at = this.now().toISOString();
    const human = input.author.origin === 'human';
    // Un constat d'outil ou d'IA repris d'une autre page n'a pas été mesuré ici : sa confiance est plafonnée.
    if (!human && input.inferredFrom?.length && input.confidence !== undefined) input.confidence = Math.min(input.confidence, INFERRED_MAX_CONFIDENCE);
    const result: Result = {
      id: shortId('r_', 6),
      ...input,
      evidence: input.evidence ?? [],
      inferredFrom: input.inferredFrom ?? [],
      checks: input.checks ?? [],
      review: human ? { state: 'validated', by: input.author, at } : { state: 'proposed' },
      createdAt: at,
    };
    audit.results.push(result);
    return result;
  }

  /**
   * Revue d'un lot de propositions en une écriture (« tout valider »). Les
   * résultats qui ne sont plus en attente (revus entre-temps) sont ignorés
   * et listés dans `skipped` ; un identifiant inconnu fait échouer le lot.
   */
  async reviewResults(auditId: string, resultIds: string[], input: ReviewInput): Promise<{ reviewed: Result[]; skipped: string[] }> {
    const review = this.parseReview(input);
    const reviewed: Result[] = [];
    const skipped: string[] = [];
    await this.mutate(auditId, (audit) => {
      const at = this.now().toISOString();
      for (const id of new Set(resultIds)) {
        const result = audit.results.find((r) => r.id === id);
        if (!result) throw new AuditError('not_found', `Résultat introuvable : ${id}`);
        if (result.review.state !== 'proposed') {
          skipped.push(id);
          continue;
        }
        result.review = { state: review.decision, by: review.by, at, comment: review.comment };
        reviewed.push(result);
      }
    });
    return { reviewed, skipped };
  }

  /**
   * Corriger une proposition : elle est rejetée (avec la raison), et un résultat
   * humain prend sa place avec le statut corrigé, en gardant ses preuves.
   */
  async correctResult(auditId: string, resultId: string, input: CorrectInput): Promise<Result> {
    const data = CorrectInput.parse(input);
    let created!: Result;
    await this.mutate(auditId, (audit, ref) => {
      const original = audit.results.find((r) => r.id === resultId);
      if (!original) throw new AuditError('not_found', `Résultat introuvable : ${resultId}`);
      if (original.review.state !== 'proposed') throw new AuditError('conflict', 'Cette proposition a déjà été revue');
      if (data.status === original.status) throw new AuditError('invalid', 'Même statut que la proposition : valide-la plutôt');
      const at = this.now().toISOString();
      const label = ref.statuses.find((s) => s.code === data.status)?.label ?? data.status;
      original.review = { state: 'rejected', by: data.by, at, comment: `Corrigé en « ${label} »${data.comment ? ` : ${data.comment}` : ''}` };
      created = this.addResult(audit, ref, {
        criterionId: original.criterionId,
        testId: original.testId,
        sampleId: original.sampleId,
        status: data.status,
        author: data.by,
        comment: data.comment ?? original.comment,
        evidence: original.evidence,
      });
      created.correcting = original.id;
    });
    return created;
  }

  async reviewResult(auditId: string, resultId: string, input: ReviewInput): Promise<Result> {
    const review = this.parseReview(input);
    let result!: Result;
    await this.mutate(auditId, (audit) => {
      result = audit.results.find((r) => r.id === resultId)!;
      if (!result) throw new AuditError('not_found', `Résultat introuvable : ${resultId}`);
      result.review = { state: review.decision, by: review.by, at: this.now().toISOString(), comment: review.comment };
    });
    return result;
  }

  // ── Non-conformités ──────────────────────────────────────────────────────

  async addFinding(auditId: string, input: FindingInput): Promise<Finding> {
    let finding!: Finding;
    await this.mutate(auditId, (audit, ref) => {
      const data = FindingInput.parse(input);
      this.checkFindingRefs(audit, ref, data);
      const at = this.now().toISOString();
      finding = {
        id: shortId('f_'),
        description: '',
        impact: '',
        recommendation: '',
        testIds: [],
        evidence: [],
        ...data,
        review: data.author.origin === 'human' ? { state: 'validated', by: data.author, at } : { state: 'proposed' },
        state: 'open',
        createdAt: at,
        updatedAt: at,
      };
      audit.findings.push(finding);
    });
    return finding;
  }

  async updateFinding(auditId: string, findingId: string, patch: UpdateFindingInput): Promise<Finding> {
    let finding!: Finding;
    await this.mutate(auditId, (audit, ref) => {
      finding = this.findingOf(audit, findingId);
      const data = UpdateFindingInput.parse(patch);
      this.checkFindingRefs(audit, ref, { ...finding, ...data });
      Object.assign(finding, data, { updatedAt: this.now().toISOString() });
    });
    return finding;
  }

  async reviewFinding(auditId: string, findingId: string, input: ReviewInput): Promise<Finding> {
    const review = this.parseReview(input);
    let finding!: Finding;
    await this.mutate(auditId, (audit) => {
      finding = this.findingOf(audit, findingId);
      const at = this.now().toISOString();
      finding.review = { state: review.decision, by: review.by, at, comment: review.comment };
      finding.updatedAt = at;
    });
    return finding;
  }

  async removeFinding(auditId: string, findingId: string): Promise<void> {
    await this.mutate(auditId, (audit) => {
      this.findingOf(audit, findingId);
      audit.findings = audit.findings.filter((f) => f.id !== findingId);
    });
  }

  // ── Interne ──────────────────────────────────────────────────────────────

  evaluation(audit: Audit): { evaluation: Evaluation; scores: Scores } {
    const ref = this.referentialOf(audit);
    const evaluation = evaluate(audit, ref);
    return { evaluation, scores: score(audit, ref, evaluation) };
  }

  private summarize(audit: Audit): AuditSummary {
    const { evaluation, scores } = this.evaluation(audit);
    return {
      id: audit.id,
      name: audit.name,
      referential: audit.referential,
      sample: audit.sample.length,
      findings: audit.findings.length,
      pending: evaluation.pending.length,
      handoffs: audit.handoffs.filter((h) => handoffIsOpen(audit, h, evaluation)).length,
      scores,
      previews: audit.sample
        .map((s) => {
          const last = audit.captures.filter((c) => c.sampleId === s.id && c.image).sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
          return last && { sampleId: s.id, captureId: last.id };
        })
        .filter((p): p is { sampleId: string; captureId: string } => !!p)
        .slice(0, 3),
      updatedAt: audit.updatedAt,
    };
  }

  private referentialOf(audit: Audit): Referential {
    const ref = this.getRef(audit.referential.id);
    if (ref.version !== audit.referential.version) {
      throw new AuditError(
        'conflict',
        `L'audit utilise ${ref.shortName} ${audit.referential.version}, mais la version chargée est ${ref.version}`,
      );
    }
    return ref;
  }

  private criterionOf(ref: Referential, id: string): Criterion {
    const c = ref.criteria.find((x) => x.id === id);
    if (!c) throw new AuditError('not_found', `Critère ${ref.shortName} introuvable : ${id}`);
    if (c.obsolete) throw new AuditError('invalid', `Le critère ${id} est obsolète dans ${ref.shortName} ${ref.version}`);
    return c;
  }

  private serviceItem(audit: Audit, ref: Referential): SampleItem {
    const item = ref.defaultScope === 'service' ? audit.sample.find((s) => s.kind === 'service') : undefined;
    if (!item) throw new AuditError('invalid', `${ref.shortName} s'évalue page par page : les écrans mesurés ne concernent que le RGESN`);
    return item;
  }

  private screenOf(item: SampleItem, id: string): Screen {
    const screen = item.screens.find((e) => e.id === id);
    if (!screen) throw new AuditError('not_found', `Écran introuvable : ${id}`);
    return screen;
  }

  private sampleOf(audit: Audit, id: string): SampleItem {
    const s = audit.sample.find((x) => x.id === id);
    if (!s) throw new AuditError('not_found', `Élément d'échantillon introuvable : ${id}`);
    return s;
  }

  private findingOf(audit: Audit, id: string): Finding {
    const f = audit.findings.find((x) => x.id === id);
    if (!f) throw new AuditError('not_found', `Non-conformité introuvable : ${id}`);
    return f;
  }

  private checkFindingRefs(
    audit: Audit,
    ref: Referential,
    f: { criterionIds?: string[]; testIds?: string[]; sampleIds?: string[] },
  ): void {
    const criteria = (f.criterionIds ?? []).map((id) => this.criterionOf(ref, id));
    for (const t of f.testIds ?? []) {
      if (!criteria.some((c) => c.tests.some((x) => x.id === t))) {
        throw new AuditError('invalid', `Le test ${t} n'appartient à aucun des critères indiqués`);
      }
    }
    for (const s of f.sampleIds ?? []) this.sampleOf(audit, s);
  }

  private parseReview(input: ReviewInput) {
    const r = ReviewInput.safeParse(input);
    if (!r.success) throw new AuditError('invalid', r.error.issues.map((i) => i.message).join(' ; '));
    return r.data;
  }

  private effectiveTest(audit: Audit, ref: Referential, sampleId: string, criterionId: string, testId: string): StatusKind {
    const r = latestResults(audit).get(resultKey({ sampleId, criterionId, testId }));
    return r ? kindOf(ref, r.status) : 'untested';
  }

  /** Lecture-modification-écriture sérialisée par audit. */
  private async mutate(
    id: string,
    fn: (audit: Audit, ref: Referential) => void,
    beforeSave?: () => Promise<void>,
  ): Promise<Audit> {
    const run = async () => {
      const audit = await this.getAudit(id);
      fn(audit, this.referentialOf(audit));
      await beforeSave?.();
      audit.updatedAt = this.now().toISOString();
      const valid = Audit.parse(audit);
      await this.store.save(valid);
      this.emit('updated', id);
      return valid;
    };
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(run, run);
    this.locks.set(id, next.catch(() => undefined));
    return next;
  }
}
