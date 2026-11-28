import TurndownService from 'turndown';

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
// Listes de définitions (exceptions des critères WCAG) : terme en gras.
turndown.addRule('dt', { filter: 'dt', replacement: (content) => `\n\n**${content.trim()}**\n\n` });
turndown.addRule('dd', { filter: 'dd', replacement: (content) => `${content.trim()}\n\n` });

export function htmlToMarkdown(html: string): string {
  return turndown.turndown(html).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Titre de glossaire en texte brut : les sources y glissent du HTML
 * (`<em>`, `&nbsp;`) et des attributs Markdown (`{lang=en}`).
 */
export function plainTitle(title: string): string {
  return title
    .replace(/<[^>]+>/g, '')
    .replace(/\{lang=[a-z-]+\}/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Slug au format des ancres du site RGAA / RAAM (« image porteuse d’information » → « image-porteuse-d-information »). */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Contenu « riche » des JSON DINUM / Luxembourg : chaîne, ou objet `{ ul: [...] }`
 * / `{ ol: [...] }` dont les éléments sont déjà préfixés.
 */
export type Rich = string | { ul?: Rich[]; ol?: Rich[] } | Rich[];

export function richToMarkdown(value: Rich | undefined): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(richToMarkdown).filter(Boolean).join('\n\n');
  const items = value.ul ?? value.ol ?? [];
  const ordered = !!value.ol;
  return items
    .map((item, i) => {
      const text = richToMarkdown(item).replace(/^(-|\d+\.)\s+/, '');
      return `${ordered ? `${i + 1}.` : '-'} ${text}`;
    })
    .join('\n');
}

/** Normalise une liste de blocs riches en paragraphes Markdown (une entrée par bloc logique). */
export function richList(value: Rich | Rich[] | undefined): string[] {
  if (value == null) return [];
  const arr = Array.isArray(value) ? value : [value];
  // Un objet liste suit généralement la phrase qui l'introduit : on les fusionne.
  const out: string[] = [];
  for (const item of arr) {
    const md = richToMarkdown(item);
    if (!md) continue;
    if (typeof item !== 'string' && out.length) out[out.length - 1] += '\n' + md;
    else out.push(md);
  }
  return out;
}

export interface LinkRewrite {
  text: string;
  glossaryRefs: string[];
}

/**
 * Réécrit les liens internes des sources :
 *  - `(#slug)` et `(glossaire.md#slug)` → `(glossary:slug)`
 *  - `(#crit-1-4)` → `(criterion:1.4)`
 *  - `(#test-5-1-2)` → `(test:5.1.2)`, `(#topic-9)` → `(theme:9)`
 */
export function rewriteLinks(md: string): LinkRewrite {
  const refs = new Set<string>();
  const text = md.replace(/\]\((?:glossaire\.md)?#([^)\s]+)\)/g, (_m, anchor: string) => {
    const crit = anchor.match(/^crit-(\d+)-(\d+)$/);
    if (crit) return `](criterion:${crit[1]}.${crit[2]})`;
    const test = anchor.match(/^test-(\d+)-(\d+)-(\d+)$/);
    if (test) return `](test:${test[1]}.${test[2]}.${test[3]})`;
    const topic = anchor.match(/^topic-(\d+)$/);
    if (topic) return `](theme:${topic[1]})`;
    refs.add(anchor);
    return `](glossary:${anchor})`;
  });
  return { text, glossaryRefs: [...refs] };
}

/** Applique rewriteLinks à plusieurs textes et agrège les références. */
export function rewriteAll(texts: string[], refs: Set<string>): string[] {
  return texts.map((t) => {
    const r = rewriteLinks(t);
    r.glossaryRefs.forEach((g) => refs.add(g));
    return r.text;
  });
}
