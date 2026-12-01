import { AuditError, auditedCriteria, type AuditService, type Capture } from '@auditr/core';
import { getReferential } from '@auditr/referentiels';
import { toScanInput } from './propose.ts';
import { AAA_TAGS, DEFAULT_TAGS, Scanner, type ScanOptions } from './scan.ts';

export interface ScanItemReport {
  sampleId: string;
  /** Écran mesuré du service (RGESN). */
  screenId?: string;
  name: string;
  url: string;
  ok: boolean;
  error?: string;
  captureId?: string;
  proposed?: number;
  superseded?: number;
  /** Propositions ignorées : le point a déjà un résultat validé ou humain. */
  alreadyDone?: number;
  toReview?: number;
}

export interface ScanAuditOptions extends ScanOptions {
  /** Éléments à scanner. Par défaut : tous ceux qui ont une URL. */
  sampleIds?: string[];
  /** Écrans mesurés à scanner (RGESN). Par défaut : tous ceux du service. */
  screenIds?: string[];
  onProgress?: (item: ScanItemReport, done: number, total: number) => void;
  /** Pour les tests : fournir un scanner déjà construit. */
  scanner?: Scanner;
}

/** Une URL à scanner : une page de l'échantillon, ou un écran mesuré du service (RGESN). */
export interface ScanTarget {
  sampleId: string;
  screenId?: string;
  name: string;
  url: string;
}

/**
 * Ce qu'on peut scanner dans un audit, ou une erreur expliquant pourquoi rien.
 * Pour le RGESN, ce sont les écrans mesurés du service : les mesures servent de
 * preuves aux critères, qui se jugent sur le service entier.
 */
export async function scanTargets(service: AuditService, auditId: string, sampleIds?: string[], screenIds?: string[]) {
  const audit = await service.getAudit(auditId);
  if (audit.referential.id === 'raam') {
    throw new AuditError('invalid', 'Le RAAM porte sur des applications natives : le scan web ne s’applique pas.');
  }
  for (const id of sampleIds ?? []) {
    if (!audit.sample.some((s) => s.id === id)) throw new AuditError('not_found', `Élément d'échantillon introuvable : ${id}`);
  }
  const screens = audit.sample.flatMap((s) => s.screens);
  for (const id of screenIds ?? []) {
    if (!screens.some((e) => e.id === id)) throw new AuditError('not_found', `Écran introuvable : ${id}`);
  }
  const targets: ScanTarget[] = [];
  for (const item of audit.sample) {
    if (sampleIds?.length && !sampleIds.includes(item.id)) continue;
    if (item.kind === 'service') {
      for (const e of item.screens) {
        if (!screenIds?.length || screenIds.includes(e.id)) targets.push({ sampleId: item.id, screenId: e.id, name: e.name, url: e.url });
      }
    } else if (item.url) {
      targets.push({ sampleId: item.id, name: item.name, url: item.url });
    }
  }
  if (!targets.length) {
    throw new AuditError(
      'invalid',
      audit.referential.id === 'rgesn'
        ? 'Aucun écran à mesurer : ajoute au service les écrans représentatifs (URL).'
        : 'Aucun élément à scanner : ajoute une URL aux pages de l’échantillon.',
    );
  }
  return { audit, targets };
}

/**
 * Scanne les éléments d'un audit et enregistre, pour chacun, la capture et les
 * propositions d'axe-core. Une page en échec n'arrête pas les suivantes.
 */
export async function scanAudit(service: AuditService, auditId: string, opts: ScanAuditOptions = {}): Promise<ScanItemReport[]> {
  const { audit, targets } = await scanTargets(service, auditId, opts.sampleIds, opts.screenIds);
  const ref = getReferential(audit.referential.id);
  const criteria = new Set(auditedCriteria(audit, ref).map((c) => c.id));
  const axeTags = opts.axeTags ?? (audit.targetLevel === 'AAA' ? [...DEFAULT_TAGS, ...AAA_TAGS] : DEFAULT_TAGS);

  const replay = await service.replayArchives(auditId);
  const scanner = opts.scanner ?? new Scanner(opts);
  const reports: ScanItemReport[] = [];
  try {
    for (const item of targets) {
      const report: ScanItemReport = { sampleId: item.sampleId, screenId: item.screenId, name: item.name, url: item.url, ok: false };
      try {
        const scan = await scanner.scan(item.url, { axeTags, sobriety: opts.sobriety ?? audit.referential.id === 'rgesn', replay });
        const { input } = toScanInput(scan, ref, { sampleId: item.sampleId, criteria });
        // RGESN : la capture et les mesures de l'écran sont gardées, sans proposition.
        const saved = await service.recordScan(auditId, { ...input, screenId: item.screenId }, scan.screenshot);
        Object.assign(report, {
          ok: true,
          captureId: saved.capture.id,
          proposed: saved.results.length,
          superseded: saved.superseded,
          alreadyDone: saved.alreadyDone,
          toReview: (saved.capture as Capture).toReview.length,
        });
      } catch (e) {
        report.error = e instanceof Error ? e.message.split('\n')[0] : String(e);
      }
      reports.push(report);
      opts.onProgress?.(report, reports.length, targets.length);
    }
  } finally {
    if (!opts.scanner) await scanner.close();
  }
  return reports;
}
