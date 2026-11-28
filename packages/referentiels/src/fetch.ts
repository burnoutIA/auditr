import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SOURCES_DIR } from './paths.ts';
import { SOURCES } from './sources/registry.ts';

export interface ManifestEntry {
  name: string;
  url: string;
  sha256: string;
  bytes: number;
  retrievedAt: string;
}

const USER_AGENT = 'auditr-referentiels/0.1';

export async function fetchSources(ids?: string[]): Promise<void> {
  const selected = ids?.length ? SOURCES.filter((s) => ids.includes(s.id)) : SOURCES;
  for (const source of selected) {
    const dir = join(SOURCES_DIR, source.id);
    await mkdir(dir, { recursive: true });
    const previous = await readManifest(source.id).catch(() => [] as ManifestEntry[]);
    const manifest: ManifestEntry[] = [];

    for (const file of source.files) {
      const res = await fetch(file.url, { headers: { 'User-Agent': USER_AGENT } });
      if (!res.ok) throw new Error(`${source.id}/${file.name}: HTTP ${res.status} (${file.url})`);
      const body = Buffer.from(await res.arrayBuffer());
      const sha256 = createHash('sha256').update(body).digest('hex');
      const before = previous.find((p) => p.name === file.name);
      // On ne change la date que si le contenu a changé : le manifest reflète
      // la dernière version réellement publiée par la source.
      const retrievedAt = before?.sha256 === sha256 ? before.retrievedAt : new Date().toISOString();
      await writeFile(join(dir, file.name), body);
      manifest.push({ name: file.name, url: file.url, sha256, bytes: body.length, retrievedAt });
      const state = !before ? 'nouveau' : before.sha256 === sha256 ? 'inchangé' : 'MIS À JOUR';
      console.log(`  ${source.id}/${file.name} — ${state} (${body.length} o)`);
    }
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
}

export async function readManifest(id: string): Promise<ManifestEntry[]> {
  return JSON.parse(await readFile(join(SOURCES_DIR, id, 'manifest.json'), 'utf8'));
}

export async function readSource(id: string, name: string): Promise<Buffer> {
  return readFile(join(SOURCES_DIR, id, name));
}

export async function readSourceJson<T = any>(id: string, name: string): Promise<T> {
  return JSON.parse((await readSource(id, name)).toString('utf8'));
}
