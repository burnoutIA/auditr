import type { Criterion, Referential, StatusKind } from '@auditr/referentiels';
import type { Audit, Result } from './model.ts';

/**
 * Calcul des statuts effectifs.
 *
 * Règles :
 * 1. Un résultat compte s'il est **validé** ou posé par un **humain** (et non
 *    rejeté). Les propositions d'outils / d'IA en attente sont visibles mais
 *    ne comptent pas.
 * 2. Pour un même point (critère ou test × élément d'échantillon), le dernier
 *    résultat qui compte l'emporte.
 * 3. Statut d'un critère sur un élément : le résultat posé directement sur le
 *    critère s'il existe, sinon l'agrégation de ses tests.
 * 4. Statut d'un critère sur l'échantillon : agrégation sur les éléments.
 */

/** Agrégation : un échec l'emporte, puis le partiel, puis l'incomplet. */
export function aggregate(kinds: StatusKind[]): StatusKind {
  if (kinds.length === 0) return 'untested';
  if (kinds.includes('fail')) return 'fail';
  if (kinds.includes('partial')) return 'partial';
  if (kinds.includes('untested')) return 'untested';
  if (kinds.includes('pass')) return 'pass';
  return 'inapplicable';
}

export function counts(result: Result): boolean {
  if (result.review.state === 'rejected') return false;
  return result.review.state === 'validated' || result.author.origin === 'human';
}

export interface Evaluation {
  /** Statut effectif d'un critère, par élément d'échantillon. */
  bySample: Map<string, Map<string, StatusKind>>;
  /** Statut effectif d'un critère sur l'ensemble de l'échantillon. */
  overall: Map<string, StatusKind>;
  /** Critères pris en compte (hors obsolètes, filtrés par sous-ensemble / niveau). */
  criteria: Criterion[];
  /** Propositions (outil / IA) en attente de revue. */
  pending: Result[];
}

const LEVELS = ['A', 'AA', 'AAA'];

export function auditedCriteria(audit: Audit, ref: Referential): Criterion[] {
  const subset = new Set(audit.criteriaSubset);
  const maxLevel = audit.targetLevel ? LEVELS.indexOf(audit.targetLevel) : LEVELS.length - 1;
  return ref.criteria.filter(
    (c) =>
      !c.obsolete &&
      (subset.size === 0 || subset.has(c.id)) &&
      (!c.level || LEVELS.indexOf(c.level) <= maxLevel),
  );
}

export function kindOf(ref: Referential, code: string): StatusKind {
  const s = ref.statuses.find((x) => x.code === code);
  if (!s) throw new Error(`Statut « ${code} » inconnu pour ${ref.shortName}`);
  return s.kind;
}

export const resultKey = (r: Pick<Result, 'criterionId' | 'testId' | 'sampleId'>) =>
  `${r.sampleId}|${r.criterionId}|${r.testId ?? ''}`;

/** Moment où un résultat prend effet : sa validation pour une proposition, sa saisie sinon. */
export const effectiveAt = (r: Result): string => r.review.at ?? r.createdAt;

/** Dernier résultat qui compte, par point d'évaluation (critère ou test × élément). */
export function latestResults(audit: Audit): Map<string, Result> {
  const latest = new Map<string, Result>();
  // Tri stable : à horodatage égal, l'ordre d'enregistrement départage.
  const ordered = audit.results
    .map((r, i) => ({ r, i }))
    .sort((a, b) => effectiveAt(a.r).localeCompare(effectiveAt(b.r)) || a.i - b.i);
  for (const { r } of ordered) if (counts(r)) latest.set(resultKey(r), r);
  return latest;
}

export function evaluate(audit: Audit, ref: Referential): Evaluation {
  const criteria = auditedCriteria(audit, ref);
  const latest = latestResults(audit);

  const bySample = new Map<string, Map<string, StatusKind>>();
  for (const item of audit.sample) {
    const statuses = new Map<string, StatusKind>();
    for (const c of criteria) {
      const direct = latest.get(resultKey({ sampleId: item.id, criterionId: c.id }));
      const testResults = c.tests.map((t) => latest.get(resultKey({ sampleId: item.id, criterionId: c.id, testId: t.id })));
      const lastTestAt = testResults.reduce((m, r) => (r && effectiveAt(r) > m ? effectiveAt(r) : m), '');
      // Le statut posé sur le critère l'emporte, sauf si des tests ont été
      // évalués depuis : on repart alors de l'agrégation des tests.
      if (direct && effectiveAt(direct) >= lastTestAt) {
        statuses.set(c.id, kindOf(ref, direct.status));
      } else if (c.tests.length) {
        statuses.set(c.id, aggregate(testResults.map((r) => (r ? kindOf(ref, r.status) : 'untested'))));
      } else {
        statuses.set(c.id, 'untested');
      }
    }
    bySample.set(item.id, statuses);
  }

  const overall = new Map<string, StatusKind>();
  for (const c of criteria) {
    overall.set(c.id, aggregate(audit.sample.map((s) => bySample.get(s.id)!.get(c.id)!)));
  }

  const pending = audit.results.filter((r) => r.review.state === 'proposed' && r.author.origin !== 'human');
  return { bySample, overall, criteria, pending };
}
