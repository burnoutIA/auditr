import { readManifest } from '../fetch.ts';
import type { Referential } from '../schema.ts';
import { htmlToMarkdown, plainTitle, rewriteLinks, slugify } from '../text.ts';

export async function sourceFiles(id: string): Promise<Referential['sources']> {
  const manifest = await readManifest(id);
  return manifest.map(({ name, url, sha256, retrievedAt }) => ({ name, url, sha256, retrievedAt }));
}

/** « 1.1.1 Non-text Content (A) » → { num: '1.1.1', level: 'A' } */
export function parseWcagRef(ref: string): { num: string; level?: 'A' | 'AA' | 'AAA' } {
  const num = ref.match(/^\s*(\d+\.\d+\.\d+)/)?.[1];
  if (!num) throw new Error(`Référence WCAG illisible : « ${ref} »`);
  const level = ref.match(/\((A{1,3})\)\s*$/)?.[1] as 'A' | 'AA' | 'AAA' | undefined;
  return { num, level };
}

const LEVEL_ORDER = ['A', 'AA', 'AAA'] as const;
export function maxLevel(levels: (string | undefined)[]): 'A' | 'AA' | 'AAA' | undefined {
  let best = -1;
  for (const l of levels) best = Math.max(best, LEVEL_ORDER.indexOf(l as any));
  return best >= 0 ? LEVEL_ORDER[best] : undefined;
}

export const ACCESSIBILITY_STATUSES = [
  { code: 'C', label: 'Conforme', kind: 'pass' },
  { code: 'NC', label: 'Non conforme', kind: 'fail' },
  { code: 'NA', label: 'Non applicable', kind: 'inapplicable' },
  { code: 'NT', label: 'Non testé', kind: 'untested' },
] as const satisfies Referential['statuses'];

/** Glossaire au format DINUM / Luxembourg : `{ title, body (HTML) }`. */
export function buildGlossary(entries: { title: string; body: string }[]): Referential['glossary'] {
  return entries.map((g) => {
    const term = plainTitle(g.title);
    return { id: slugify(term), term, definition: rewriteLinks(htmlToMarkdown(g.body)).text };
  });
}
