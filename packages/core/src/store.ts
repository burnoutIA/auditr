import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Audit } from './model.ts';

/**
 * Persistance des audits. L'implémentation fichier stocke un audit par
 * fichier JSON lisible : diffable, versionnable avec git, et lisible
 * directement par une IA dans l'éditeur.
 */
export interface AuditStore {
  list(): Promise<Audit[]>;
  get(id: string): Promise<Audit | undefined>;
  save(audit: Audit): Promise<void>;
  delete(id: string): Promise<void>;
  /** Pièces jointes binaires d'un audit (captures). Supprimées avec l'audit. */
  putAsset(auditId: string, name: string, data: Uint8Array): Promise<void>;
  getAsset(auditId: string, name: string): Promise<Uint8Array | undefined>;
  deleteAsset(auditId: string, name: string): Promise<void>;
  /** Chemin sur le disque d'une pièce jointe, pour un stockage fichier (archives HAR rejouées par le navigateur). */
  assetPath?(auditId: string, name: string): string;
}

/** Nom de pièce jointe : pas de séparateur de chemin, une extension. */
export const SAFE_ASSET = /^[a-z0-9][a-z0-9_-]{0,80}\.(png|jpg|webp|json)$/;

function checkAsset(name: string) {
  if (!SAFE_ASSET.test(name)) throw new Error(`Nom de pièce jointe invalide : ${name}`);
}

export class MemoryStore implements AuditStore {
  private audits = new Map<string, Audit>();
  async list() {
    return [...this.audits.values()].map((a) => structuredClone(a));
  }
  async get(id: string) {
    const a = this.audits.get(id);
    return a && structuredClone(a);
  }
  async save(audit: Audit) {
    this.audits.set(audit.id, structuredClone(audit));
  }
  async delete(id: string) {
    this.audits.delete(id);
    for (const k of this.assets.keys()) if (k.startsWith(`${id}/`)) this.assets.delete(k);
  }
  private assets = new Map<string, Uint8Array>();
  async putAsset(auditId: string, name: string, data: Uint8Array) {
    checkAsset(name);
    this.assets.set(`${auditId}/${name}`, new Uint8Array(data));
  }
  async getAsset(auditId: string, name: string) {
    checkAsset(name);
    return this.assets.get(`${auditId}/${name}`);
  }
  async deleteAsset(auditId: string, name: string) {
    this.assets.delete(`${auditId}/${name}`);
  }
}

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,80}$/;

export class FileStore implements AuditStore {
  constructor(private readonly dir: string) {}

  private path(id: string): string {
    // Les identifiants sont générés par le service ; on refuse tout le reste
    // pour ne jamais sortir du dossier des audits.
    if (!SAFE_ID.test(id)) throw new Error(`Identifiant d'audit invalide : ${id}`);
    return join(this.dir, `${id}.json`);
  }

  async list(): Promise<Audit[]> {
    await mkdir(this.dir, { recursive: true });
    const files = (await readdir(this.dir)).filter((f) => f.endsWith('.json'));
    const audits = await Promise.all(files.map((f) => this.get(f.slice(0, -5)).catch(() => undefined)));
    return audits.filter((a): a is Audit => !!a);
  }

  async get(id: string): Promise<Audit | undefined> {
    try {
      return Audit.parse(JSON.parse(await readFile(this.path(id), 'utf8')));
    } catch (e: any) {
      if (e?.code === 'ENOENT') return undefined;
      throw e;
    }
  }

  async save(audit: Audit): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const target = this.path(audit.id);
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(audit, null, 2) + '\n');
    await rename(tmp, target); // écriture atomique
  }

  async delete(id: string): Promise<void> {
    await rm(this.path(id), { force: true });
    await rm(this.assetDir(id), { recursive: true, force: true });
  }

  private assetDir(id: string): string {
    return this.path(id).replace(/\.json$/, '.assets');
  }

  assetPath(auditId: string, name: string): string {
    if (name.includes('/') || name.includes('\\') || name.startsWith('.')) throw new Error(`Nom de pièce jointe invalide : ${name}`);
    return join(this.assetDir(auditId), name);
  }

  async putAsset(auditId: string, name: string, data: Uint8Array): Promise<void> {
    checkAsset(name);
    const dir = this.assetDir(auditId);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `.${name}.${process.pid}.tmp`);
    await writeFile(tmp, data);
    await rename(tmp, join(dir, name));
  }

  async getAsset(auditId: string, name: string): Promise<Uint8Array | undefined> {
    checkAsset(name);
    try {
      return new Uint8Array(await readFile(join(this.assetDir(auditId), name)));
    } catch (e: any) {
      if (e?.code === 'ENOENT') return undefined;
      throw e;
    }
  }

  async deleteAsset(auditId: string, name: string): Promise<void> {
    checkAsset(name);
    await rm(join(this.assetDir(auditId), name), { force: true });
  }
}
