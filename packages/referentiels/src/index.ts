import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, SOURCES_DIR } from './paths.ts';
import type { Criterion, Crosswalk, CrosswalkEdge, Referential } from './schema.ts';

export * from './schema.ts';

export type ReferentialId = 'rgaa' | 'wcag' | 'raam' | 'rgesn';

const cache = new Map<string, unknown>();
function load<T>(file: string): T {
  if (!cache.has(file)) cache.set(file, JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8')));
  return cache.get(file) as T;
}

export interface ReferentialSummary {
  id: ReferentialId;
  version: string;
  shortName: string;
  name: string;
  domain: Referential['domain'];
  defaultScope: Referential['defaultScope'];
  criteria: number;
}

export const listReferentials = (): ReferentialSummary[] => load('index.json');
export const getReferential = (id: ReferentialId): Referential => load(`${id}.json`);
export const getCrosswalk = (): Crosswalk => load('crosswalk.json');

export function getCriterion(id: ReferentialId, criterionId: string): Criterion | undefined {
  return getReferential(id).criteria.find((c) => c.id === criterionId);
}

/** Liens sortants d'un critère (ex. `rgaa:1.1` → WCAG, axe…). */
export function linksFrom(key: string, relation?: CrosswalkEdge['relation']): CrosswalkEdge[] {
  return getCrosswalk().edges.filter((e) => e.from === key && (!relation || e.relation === relation));
}

/** Liens entrants (ex. quels critères RGAA implémentent `wcag:1.1.1`). */
export function linksTo(key: string, relation?: CrosswalkEdge['relation']): CrosswalkEdge[] {
  return getCrosswalk().edges.filter((e) => e.to === key && (!relation || e.relation === relation));
}

/**
 * Fichier source officiel tel que téléchargé (avec son empreinte dans le
 * manifeste) : par exemple le modèle de grille d'audit de la DINUM.
 */
export function getSourceFile(id: ReferentialId, name: string): Uint8Array {
  const manifest = JSON.parse(readFileSync(join(SOURCES_DIR, id, 'manifest.json'), 'utf8')) as { name: string }[];
  if (!manifest.some((f) => f.name === name)) throw new Error(`Source inconnue : ${id}/${name}`);
  return new Uint8Array(readFileSync(join(SOURCES_DIR, id, name)));
}
