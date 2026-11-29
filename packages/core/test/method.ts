import { getReferential, type ReferentialId } from '@auditr/referentiels';
import type { AuditService } from '../src/index.ts';

type Input = { criterionId: string; testId?: string; status: string; author?: { origin: string }; comment?: string; checks?: unknown[] };

/**
 * Données de test : complète une proposition d'IA d'un commentaire et de checks cohérents avec
 * le statut voulu, comme les exige `checkMethod`. Les tests de la règle elle-même n'y passent pas.
 */
export function withMethod<T extends Input>(r: T, refId: ReferentialId = 'rgaa'): T {
  if (r.author?.origin !== 'ai' || r.checks) return r;
  const ref = getReferential(refId);
  const criterion = ref.criteria.find((c) => c.id === r.criterionId);
  const kind = ref.statuses.find((s) => s.code === r.status)?.kind;
  const out = { ...r, comment: r.comment ?? 'Constat de test.' };
  if (!criterion?.tests.length || !kind) return out;
  const ids = r.testId ? [r.testId] : criterion.tests.map((t) => t.id);
  const checks = ids.map((testId, i) =>
    kind === 'inapplicable'
      ? { testId, searched: 'éléments visés par le test', found: 0, failing: 0 }
      : { testId, searched: 'éléments visés par le test', found: 1, failing: (kind === 'fail' || kind === 'partial') && i === 0 ? 1 : 0 },
  );
  return { ...out, checks };
}

/** Fait passer par `withMethod` les propositions d'IA des données de test enregistrées par ce service. */
export function withMethods(service: AuditService, refId?: ReferentialId): AuditService {
  const one = service.recordResult.bind(service);
  const many = service.recordResults.bind(service);
  const scan = service.recordScan.bind(service);
  service.recordResult = (id, r) => one(id, withMethod(r, refId));
  service.recordResults = (id, rs) => many(id, rs.map((r) => withMethod(r, refId)));
  service.recordScan = (id, s, image) => scan(id, { ...s, results: (s.results ?? []).map((r) => withMethod(r, refId)) }, image);
  return service;
}
