import type { Actor, Evidence, RecordResultInput, ScanInput } from '@auditr/core';
import { linksTo, type Referential } from '@auditr/referentiels';
import { RGAA_4_1_2, type RuleMapping } from './mapping.ts';
import type { PageScan, RuleOutcome, ScanNode } from './scan.ts';

/** Nombre de nœuds gardés comme preuves dans une proposition. */
const EVIDENCE_NODES = 8;

/**
 * Où un échec de règle axe porte-t-il dans ce référentiel ?
 * - RGAA : table d'auditr (voir mapping.ts) ;
 * - WCAG : les tags officiels d'axe (correspondance « official » du crosswalk) ;
 * - RAAM, RGESN : aucune (applications natives, écoconception).
 */
export function mappingsFor(ref: Referential, rule: string): RuleMapping[] {
  if (ref.id === 'rgaa' && ref.version === '4.1.2') return RGAA_4_1_2[rule] ?? [];
  if (ref.id === 'wcag') {
    return linksTo(`axe:${rule}`)
      .filter((e) => e.origin === 'official' && e.from.startsWith('wcag:'))
      .map((e) => ({ criterionId: e.from.slice(5), confidence: 0.9 }))
      .filter((m) => ref.criteria.some((c) => c.id === m.criterionId && !c.obsolete));
  }
  return [];
}

function failCode(ref: Referential): string {
  const s = ref.statuses.find((x) => x.kind === 'fail');
  if (!s) throw new Error(`Pas de statut d'échec dans ${ref.shortName}`);
  return s.code;
}

function nodeEvidence(n: ScanNode, captureHeight: number): Evidence[] {
  const onCapture = n.box && n.box.y < captureHeight ? { captureId: '$capture', box: n.box } : {};
  const out: Evidence[] = [{ kind: 'selector', value: n.selector, ...onCapture }, { kind: 'snippet', value: n.html }];
  if (n.summary) out.push({ kind: 'tool-output', value: n.summary });
  return out;
}

export interface ProposeOptions {
  sampleId: string;
  /** Critères audités (sous-ensemble, niveau visé). Vide ou absent = tous. */
  criteria?: Set<string>;
}

export interface Proposals {
  input: ScanInput;
  /** Violations sans correspondance dans le référentiel (versées dans « à vérifier »). */
  unmapped: string[];
}

/**
 * Transforme un scan en capture + propositions pour `AuditService.recordScan`.
 *
 * Seuls les **échecs** deviennent des propositions : qu'axe ne trouve rien ne
 * prouve pas la conformité. Les cas qu'axe ne sait pas trancher (« incomplete »)
 * sont joints à la capture comme points à vérifier, avec leurs critères.
 */
export function toScanInput(scan: PageScan, ref: Referential, opts: ProposeOptions): Proposals {
  const tool: Actor = { origin: 'tool', name: 'axe-core', version: scan.axe.version };
  const fail = failCode(ref);
  const inScope = (id: string) => !opts.criteria?.size || opts.criteria.has(id);
  const unmapped: string[] = [];

  // Regroupe par (critère, test) : plusieurs règles peuvent viser le même test.
  const groups = new Map<string, { m: RuleMapping; rules: RuleOutcome[] }>();
  for (const v of scan.axe.violations) {
    const maps = mappingsFor(ref, v.rule).filter((m) => inScope(m.criterionId));
    if (!maps.length) unmapped.push(v.rule);
    for (const m of maps) {
      const key = `${m.criterionId}|${m.testId ?? ''}`;
      const g = groups.get(key);
      if (g) {
        g.rules.push(v);
        g.m = { ...g.m, confidence: Math.max(g.m.confidence, m.confidence) };
      } else groups.set(key, { m, rules: [v] });
    }
  }

  const results: RecordResultInput[] = [...groups.values()].map(({ m, rules }) => {
    const count = rules.reduce((n, r) => n + r.nodes.length, 0);
    const lines = rules.map((r) => `axe ${r.rule} : ${r.help} (${r.nodes.length} élément${r.nodes.length > 1 ? 's' : ''})`);
    if (m.note) lines.push(m.note);
    const evidence: Evidence[] = [{ kind: 'url', value: scan.finalUrl }];
    for (const r of rules) {
      for (const n of r.nodes.slice(0, EVIDENCE_NODES)) evidence.push(...nodeEvidence(n, scan.size.height));
      evidence.push({ kind: 'url', value: r.helpUrl, label: `Documentation axe : ${r.rule}` });
    }
    return {
      criterionId: m.criterionId,
      testId: m.testId,
      sampleId: opts.sampleId,
      status: fail,
      author: tool,
      confidence: m.confidence,
      comment: `${count} élément${count > 1 ? 's' : ''} en défaut.\n${lines.join('\n')}`,
      evidence,
    };
  });

  const toReview = [
    ...scan.axe.incomplete.map((r) => ({ r, why: 'axe n’a pas pu conclure' })),
    ...scan.axe.violations.filter((r) => unmapped.includes(r.rule)).map((r) => ({ r, why: `aucune correspondance ${ref.shortName} établie` })),
  ].map(({ r, why }) => ({
    rule: r.rule,
    description: `${r.help} (${why})`,
    criterionIds: [...new Set(mappingsFor(ref, r.rule).map((m) => m.criterionId))].filter(inScope),
    evidence: r.nodes.slice(0, EVIDENCE_NODES).flatMap((n) => nodeEvidence(n, scan.size.height).slice(0, 1)),
  }));

  return {
    unmapped,
    input: {
      sampleId: opts.sampleId,
      capture: {
        url: scan.url,
        finalUrl: scan.finalUrl,
        title: scan.title,
        viewport: scan.viewport,
        size: scan.size,
        hiddenOverlays: scan.hiddenOverlays,
        limits: scan.axe.framesSkipped ? ["axe n'a pas pu analyser les cadres (iframe) : un cadre d'une autre origine faisait échouer l'analyse. Le contenu des cadres reste à vérifier avec les outils d'inspection."] : [],
        tool,
        metrics: scan.metrics,
        sobriety: scan.sobriety,
        // RGESN : axe n'a aucune correspondance avec ce référentiel, ses points indécis n'y ont pas de sens.
        toReview: ref.id === 'rgesn' ? [] : toReview,
        takenAt: scan.takenAt,
      },
      results,
    },
  };
}
