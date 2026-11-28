import { AuditError, auditedCriteria, type AuditService, type Capture } from '@auditr/core';
import { getReferential } from '@auditr/referentiels';
import { toScanInput } from './propose.ts';
import { AAA_TAGS, DEFAULT_TAGS, Scanner, type ScanOptions } from './scan.ts';

export interface ScanItemReport {
  sampleId: string;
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
  onProgress?: (item: ScanItemReport, done: number, total: number) => void;
  /** Pour les tests : fournir un scanner déjà construit. */
  scanner?: Scanner;
}

/** Éléments d'un audit qu'on peut scanner, ou une erreur expliquant pourquoi aucun. */
export async function scanTargets(service: AuditService, auditId: string, sampleIds?: string[]) {
  const audit = await service.getAudit(auditId);
  if (audit.referential.id === 'raam') {
    throw new AuditError('invalid', 'Le RAAM porte sur des applications natives : le scan web ne s’applique pas.');
  }
  for (const id of sampleIds ?? []) {
    if (!audit.sample.some((s) => s.id === id)) throw new AuditError('not_found', `Élément d'échantillon introuvable : ${id}`);
  }
  const targets = audit.sample.filter((s) => (!sampleIds?.length || sampleIds.includes(s.id)) && s.url);
  if (!targets.length) throw new AuditError('invalid', 'Aucun élément à scanner : ajoute une URL aux pages de l’échantillon.');
  return { audit, targets: targets as (typeof targets[number] & { url: string })[] };
}

/**
 * Scanne les éléments d'un audit et enregistre, pour chacun, la capture et les
 * propositions d'axe-core. Une page en échec n'arrête pas les suivantes.
 */
export async function scanAudit(service: AuditService, auditId: string, opts: ScanAuditOptions = {}): Promise<ScanItemReport[]> {
  const { audit, targets } = await scanTargets(service, auditId, opts.sampleIds);
  const ref = getReferential(audit.referential.id);
  const criteria = new Set(auditedCriteria(audit, ref).map((c) => c.id));
  const axeTags = opts.axeTags ?? (audit.targetLevel === 'AAA' ? [...DEFAULT_TAGS, ...AAA_TAGS] : DEFAULT_TAGS);

  const scanner = opts.scanner ?? new Scanner(opts);
  const reports: ScanItemReport[] = [];
  try {
    for (const item of targets) {
      const report: ScanItemReport = { sampleId: item.id, name: item.name, url: item.url, ok: false };
      try {
        const scan = await scanner.scan(item.url, { axeTags });
        const { input } = toScanInput(scan, ref, { sampleId: item.id, criteria });
        // RGESN : la capture et les mesures sont gardées, sans proposition.
        const saved = await service.recordScan(auditId, input, scan.screenshot);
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
