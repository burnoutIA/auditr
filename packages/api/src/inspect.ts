import { randomBytes } from 'node:crypto';
import { AuditError } from '@auditr/core';
import { PageSession } from '@auditr/scan';

interface Entry {
  id: string;
  session: PageSession;
  auditId?: string;
  sampleId?: string;
  screenId?: string;
  openedAt: string;
  lastUsed: number;
}

/**
 * Sessions d'inspection ouvertes par l'agent. Une session garde une page
 * vivante (état d'une appli, menu ouvert…) entre deux appels d'outil.
 * Fermées après 15 minutes d'inactivité ; 4 au plus en même temps.
 */
export class InspectSessions {
  private sessions = new Map<string, Entry>();
  private timer: NodeJS.Timeout;

  constructor(
    private readonly opts: { idleMs?: number; max?: number; open?: typeof PageSession.open } = {},
  ) {
    this.timer = setInterval(() => void this.sweep(), 60_000);
    this.timer.unref();
  }

  async open(url: string, meta: { auditId?: string; sampleId?: string; screenId?: string; viewport?: { width: number; height: number }; sandbox?: boolean; replay?: string[] } = {}) {
    const max = this.opts.max ?? 4;
    if (this.sessions.size >= max) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      await this.close(oldest.id);
    }
    let session: PageSession;
    try {
      session = await (this.opts.open ?? PageSession.open)(url, { viewport: meta.viewport, sandbox: meta.sandbox, replay: meta.replay });
    } catch (e) {
      throw new AuditError('invalid', `Impossible d'ouvrir ${url} : ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    }
    const entry: Entry = { id: `insp_${randomBytes(4).toString('hex')}`, session, auditId: meta.auditId, sampleId: meta.sampleId, screenId: meta.screenId, openedAt: new Date().toISOString(), lastUsed: Date.now() };
    this.sessions.set(entry.id, entry);
    return { sessionId: entry.id, ...(await session.where()), viewport: session.viewport, sandbox: session.sandbox.enabled };
  }

  get(id: string): Entry {
    const e = this.sessions.get(id);
    if (!e) throw new AuditError('not_found', `Session d'inspection introuvable ou expirée : ${id}. Rouvre-la avec inspect_open.`);
    e.lastUsed = Date.now();
    return e;
  }

  async close(id: string) {
    const e = this.sessions.get(id);
    this.sessions.delete(id);
    await e?.session.close();
  }

  async closeAll() {
    clearInterval(this.timer);
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }

  private async sweep() {
    const idle = this.opts.idleMs ?? 15 * 60_000;
    for (const e of this.sessions.values()) if (Date.now() - e.lastUsed > idle) await this.close(e.id);
  }
}
