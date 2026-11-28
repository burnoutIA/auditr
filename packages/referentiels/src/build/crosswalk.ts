import { createRequire } from 'node:module';
import type { Crosswalk, CrosswalkEdge, Referential } from '../schema.ts';
import { SCHEMA_VERSION } from '../schema.ts';

const require = createRequire(import.meta.url);

interface AxeRule {
  ruleId: string;
  tags: string[];
}

/** Tag axe « wcag1410 » → critère de succès « 1.4.10 ». */
export function axeTagToWcag(tag: string): string | undefined {
  const m = tag.match(/^wcag(\d)(\d)(\d+)$/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : undefined;
}

/**
 * Correspondances entre référentiels et outils :
 *  - officielles : publiées dans les sources (RGAA → WCAG, RAAM → WCAG / EN 301 549,
 *    axe-core → WCAG via ses tags) ;
 *  - dérivées : déduites par transitivité (RGAA → axe via WCAG). Ce sont des
 *    pistes d'automatisation, pas des équivalences.
 */
export function buildCrosswalk(refs: Referential[]): Crosswalk {
  const axe = require('axe-core') as { version: string; getRules(): AxeRule[] };
  const edges: CrosswalkEdge[] = [];

  const wcagToAxe = new Map<string, string[]>();
  for (const rule of axe.getRules()) {
    for (const tag of rule.tags) {
      const sc = axeTagToWcag(tag);
      if (!sc) continue;
      if (!wcagToAxe.has(sc)) wcagToAxe.set(sc, []);
      wcagToAxe.get(sc)!.push(rule.ruleId);
      edges.push({ from: `wcag:${sc}`, to: `axe:${rule.ruleId}`, relation: 'automatable-by', origin: 'official' });
    }
  }

  for (const ref of refs) {
    if (ref.id === 'wcag') continue;
    for (const c of ref.criteria) {
      const from = `${ref.id}:${c.id}`;
      for (const sc of c.references.wcag) {
        edges.push({ from, to: `wcag:${sc}`, relation: 'implements', origin: 'official' });
        for (const rule of wcagToAxe.get(sc) ?? []) {
          edges.push({ from, to: `axe:${rule}`, relation: 'automatable-by', origin: 'derived', via: `wcag:${sc}` });
        }
      }
      for (const clause of c.references.en301549) {
        const num = clause.match(/^[\d.]+/)?.[0] ?? clause;
        edges.push({ from, to: `en301549:${num}`, relation: 'implements', origin: 'official' });
      }
    }
  }

  // Dédoublonnage (une règle axe peut arriver par plusieurs critères de succès).
  const seen = new Set<string>();
  const unique = edges.filter((e) => {
    const k = `${e.from}|${e.to}|${e.relation}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedFrom: refs.map((r) => `${r.id}@${r.version}`),
    tools: { 'axe-core': axe.version },
    edges: unique,
  };
}
