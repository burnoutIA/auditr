import type { Evaluation } from './evaluate.ts';
import type { Audit, Handoff } from './model.ts';

/**
 * Entretien d'un audit : ce qui devient sans objet au fil de l'évaluation.
 */

/**
 * Un passage de main reste utile tant qu'un des points qu'il couvre est non
 * testé. Dès que l'humain (ou une proposition validée) les a tous évalués,
 * il n'attend plus rien : inutile de le fermer à la main.
 */
export function handoffIsOpen(audit: Audit, h: Handoff, ev: Evaluation): boolean {
  if (h.closed) return false;
  const samples = h.sampleId ? [h.sampleId] : audit.sample.map((s) => s.id);
  return samples.some((sid) => {
    const k = ev.bySample.get(sid)?.get(h.criterionId);
    return k === undefined ? false : k === 'untested';
  });
}

/** Une capture est citée si une preuve encore active (résultat non remplacé, non-conformité, passage de main) la vise. */
export function citedCaptures(audit: Audit): Set<string> {
  const cited = new Set<string>();
  for (const r of audit.results) if (r.review.state !== 'superseded') for (const e of r.evidence) if (e.captureId) cited.add(e.captureId);
  for (const f of audit.findings) for (const e of f.evidence) if (e.captureId) cited.add(e.captureId);
  for (const h of audit.handoffs) for (const e of h.evidence) if (e.captureId) cited.add(e.captureId);
  return cited;
}

/**
 * Après un scan, retire les captures précédentes du même outil sur la même page
 * (et le même écran mesuré, pour le RGESN)
 * qu'aucune preuve active ne cite. Les noms d'images à supprimer sont ajoutés à `removed`.
 */
export function pruneCaptures(audit: Audit, sampleId: string, toolName: string, keepId: string, removed: string[], screenId?: string): void {
  const cited = citedCaptures(audit);
  audit.captures = audit.captures.filter((c) => {
    const drop = c.sampleId === sampleId && c.screenId === screenId && c.tool.name === toolName && c.id !== keepId && !cited.has(c.id);
    if (drop && c.image) removed.push(c.image);
    return !drop;
  });
}
