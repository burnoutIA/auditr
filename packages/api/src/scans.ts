import { randomBytes } from 'node:crypto';
import { AuditError, type AuditService } from '@auditr/core';
import { scanAudit, scanTargets, type ScanAuditOptions, type ScanItemReport } from '@auditr/scan';

export interface ScanJob {
  id: string;
  auditId: string;
  state: 'running' | 'done' | 'failed';
  total: number;
  done: number;
  items: ScanItemReport[];
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export type ScanRunner = (service: AuditService, auditId: string, opts: ScanAuditOptions) => Promise<ScanItemReport[]>;

/**
 * Scans en tâche de fond : un scan de 12 pages prend une minute, trop long
 * pour une requête HTTP ou un appel d'outil MCP. On rend la main tout de
 * suite ; l'avancement se lit sur le job, et chaque page enregistrée déclenche
 * un événement `updated` sur le flux temps réel.
 */
export class ScanJobs {
  private jobs = new Map<string, ScanJob>();

  constructor(
    private readonly service: AuditService,
    private readonly run: ScanRunner = scanAudit,
  ) {}

  async start(auditId: string, sampleIds?: string[], screenIds?: string[]): Promise<ScanJob> {
    const running = [...this.jobs.values()].find((j) => j.auditId === auditId && j.state === 'running');
    if (running) throw new AuditError('conflict', `Un scan est déjà en cours sur cet audit (${running.id})`);
    // Valide tout de suite (audit, URL, RAAM) pour répondre par une erreur claire.
    const { targets } = await scanTargets(this.service, auditId, sampleIds, screenIds);

    const job: ScanJob = {
      id: `scan_${randomBytes(4).toString('hex')}`,
      auditId,
      state: 'running',
      total: targets.length,
      done: 0,
      items: [],
      startedAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    this.prune();

    void this.run(this.service, auditId, {
      sampleIds: [...new Set(targets.map((t) => t.sampleId))],
      screenIds,
      onProgress: (item, done) => {
        job.items.push(item);
        job.done = done;
      },
    }).then(
      () => Object.assign(job, { state: 'done', finishedAt: new Date().toISOString() }),
      (e) => Object.assign(job, { state: 'failed', error: e instanceof Error ? e.message : String(e), finishedAt: new Date().toISOString() }),
    );
    return job;
  }

  get(id: string): ScanJob {
    const job = this.jobs.get(id);
    if (!job) throw new AuditError('not_found', `Scan introuvable : ${id}`);
    return job;
  }

  list(auditId?: string): ScanJob[] {
    return [...this.jobs.values()].filter((j) => !auditId || j.auditId === auditId).reverse();
  }

  /** Garde les 50 derniers jobs terminés. */
  private prune() {
    const finished = [...this.jobs.values()].filter((j) => j.state !== 'running');
    for (const j of finished.slice(0, Math.max(0, finished.length - 50))) this.jobs.delete(j.id);
  }
}
