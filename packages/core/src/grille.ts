import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Referential, StatusKind } from '@auditr/referentiels';
import type { Evaluation } from './evaluate.ts';
import { counts as resultCounts } from './evaluate.ts';
import type { Audit } from './model.ts';

/**
 * Remplit le modèle officiel de grille d'audit RGAA 4.1.2 (kit d'audit DINUM,
 * fichier ODS, licence ouverte 2.0) avec les résultats d'un audit.
 *
 * Le modèle prévoit 20 pages (onglets P01 à P20). Comme le demande son mode
 * d'emploi, les onglets non utilisés passent en NA pour que la synthèse se
 * calcule. Les formules de Synthèse et BaseDeCalcul, qui dépendent des
 * statuts, perdent leur valeur en cache pour que le tableur les recalcule ;
 * les autres (numéros et intitulés des critères) gardent la leur, qui ne
 * change pas, et le titre de chaque onglet de page reçoit sa valeur juste.
 */

export const GRID_PAGES = 20;

const CODE: Record<StatusKind, string> = { pass: 'C', fail: 'NC', partial: 'NC', inapplicable: 'NA', untested: 'NT' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const textOf = (cell: string) =>
  cell
    .replace(/<[^>]+>/g, '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();

/** Découpe une ligne en cellules (balises complètes, dans l'ordre). */
function cells(row: string): string[] {
  return row.match(/<table:(?:covered-)?table-cell\b[^>]*?(?:\/>|>[\s\S]*?<\/table:(?:covered-)?table-cell>)/g) ?? [];
}

/** Remplace le texte d'une cellule texte, en gardant son style. */
function setText(cell: string, text: string): string {
  const open = /^<table:table-cell\b[^>]*?(?=\/?>)/.exec(cell)![0]
    .replace(/\s(office|calcext):value-type="[^"]*"/g, '')
    .replace(/\soffice:(value|date-value|time-value|boolean-value|string-value)="[^"]*"/g, '')
    .replace(/\stable:number-columns-repeated="\d+"/, '');
  if (!text) return `${open}/>`;
  const lines = text.split('\n').map((l) => `<text:p>${esc(l)}</text:p>`).join('');
  return `${open} office:value-type="string" calcext:value-type="string">${lines}</table:table-cell>`;
}

/** Remplit la première cellule vide d'une cellule répétée (n ≥ 2) : la découpe en deux. */
function fillEmpty(cell: string, text: string): string {
  const rep = /table:number-columns-repeated="(\d+)"/.exec(cell);
  const n = rep ? Number(rep[1]) : 1;
  const single = cell.replace(/\stable:number-columns-repeated="\d+"/, '');
  const rest = n > 1 ? (n === 2 ? single : single.replace(/^<table:table-cell/, `<table:table-cell table:number-columns-repeated="${n - 1}"`)) : '';
  return setText(single, text) + rest;
}

/** Retire les valeurs en cache des cellules de formule d'un onglet, pour forcer le recalcul. */
function dropCachedValues(xml: string, name: string): string {
  const { start, end } = sheet(xml, name);
  return xml.slice(0, start) + dropIn(xml.slice(start, end)) + xml.slice(end);
}
function dropIn(xml: string): string {
  return xml.replace(/<table:table-cell\b([^>]*\btable:formula="[^"]*"[^>]*?)(\/>|>[\s\S]*?<\/table:table-cell>)/g, (_m, attrs: string) => {
    const kept = attrs.replace(/\s(office:value|office:string-value|office:boolean-value|office:date-value|office:time-value)="[^"]*"/g, '');
    return `<table:table-cell${kept}/>`;
  });
}

function sheet(xml: string, name: string): { start: number; end: number } {
  const start = xml.indexOf(`<table:table table:name="${name}"`);
  if (start < 0) throw new Error(`Onglet « ${name} » absent du modèle de grille`);
  return { start, end: xml.indexOf('</table:table>', start) };
}

function editSheet(xml: string, name: string, edit: (row: string) => string): string {
  const { start, end } = sheet(xml, name);
  const body = xml.slice(start, end).replace(/<table:table-row\b[^>]*>[\s\S]*?<\/table:table-row>/g, edit);
  return xml.slice(0, start) + body + xml.slice(end);
}

export interface GridInfo {
  date: string;
  auditor?: string;
  context?: string;
  site: string;
}

export function fillRgaaGrid(template: Uint8Array, audit: Audit, ref: Referential, ev: Evaluation, info: GridInfo): Uint8Array {
  if (ref.id !== 'rgaa' || ref.version !== '4.1.2') throw new Error('La grille officielle est celle du RGAA 4.1.2');
  if (audit.sample.length > GRID_PAGES) throw new Error(`La grille officielle prévoit ${GRID_PAGES} pages ; l’échantillon en compte ${audit.sample.length}`);
  const files = unzipSync(template);
  let xml = strFromU8(files['content.xml']!);

  // Échantillon : en-tête et liste des pages.
  xml = editSheet(xml, 'Échantillon', (row) => {
    const cs = cells(row);
    const first = textOf(cs[0] ?? '');
    const value = (text: string) => row.replace(cs[1]!, setText(cs[1]!, text));
    if (first === 'Date') return value(info.date);
    if (first === 'Auditeur ou auditrice') return value(info.auditor ?? '');
    if (first === 'Contexte') return value(info.context ?? 'Visite initiale');
    if (first.startsWith('Site')) return value(info.site);
    const m = /^P(\d{2})$/.exec(first);
    if (m) {
      const s = audit.sample[Number(m[1]) - 1];
      return row.replace(cs[1]!, setText(cs[1]!, s?.name ?? '')).replace(cs[2]!, setText(cs[2]!, s?.url ?? ''));
    }
    return row;
  });

  // Dernier constat non conforme qui compte, par page et critère : la colonne « Modifications à apporter ».
  const counting = audit.results.filter(resultCounts);
  const note = (sampleId: string, criterionId: string): string => {
    const f = audit.findings.find(
      (x) => x.criterionIds.includes(criterionId) && x.sampleIds.includes(sampleId) && x.review.state !== 'rejected' && (x.review.state === 'validated' || x.author.origin === 'human'),
    );
    if (f?.recommendation.trim()) return f.recommendation.trim();
    const r = counting
      .filter((x) => x.sampleId === sampleId && x.criterionId === criterionId && ref.statuses.find((s) => s.code === x.status)?.kind === 'fail')
      .sort((a, b) => (b.review.at ?? b.createdAt).localeCompare(a.review.at ?? a.createdAt))[0];
    return r?.comment?.split('\n')[0] ?? '';
  };

  for (let k = 1; k <= GRID_PAGES; k++) {
    const name = `P${String(k).padStart(2, '0')}`;
    const s = audit.sample[k - 1];
    xml = editSheet(xml, name, (row) => {
      const cs = cells(row);
      // Titre de l'onglet : formule « Nom : URL » tirée de l'échantillon, dont on écrit la valeur.
      if (/table:formula="of:=CONCATENATE\(\[Échantillon\./.test(cs[0] ?? '')) {
        const title = s ? `${s.name} : ${s.url ?? ''}` : ' : ';
        const fixed = cs[0]!
          .replace(/office:string-value="[^"]*"/, `office:string-value="${esc(title)}"`)
          .replace(/<text:p>[\s\S]*?<\/text:p>/, `<text:p>${esc(title)}</text:p>`);
        return row.replace(cs[0]!, fixed);
      }
      const at = cs.findIndex((c) => /^\d{1,2}\.\d{1,2}$/.test(textOf(c)));
      if (at < 0 || textOf(cs[at + 2] ?? '') !== 'NT') return row;
      const criterionId = textOf(cs[at]!);
      const kind = s ? (ev.bySample.get(s.id)?.get(criterionId) ?? 'untested') : 'inapplicable';
      const status = CODE[kind];
      let out = row.replace(cs[at + 2]!, setText(cs[at + 2]!, status));
      const comment = s && kind === 'fail' ? note(s.id, criterionId) : '';
      const modif = cs[at + 4];
      if (comment && modif && /\/>$/.test(modif)) out = out.replace(modif, fillEmpty(modif, comment));
      return out;
    });
  }

  xml = dropCachedValues(dropCachedValues(xml, 'Synthèse'), 'BaseDeCalcul');
  files['content.xml'] = strToU8(xml);
  // ODF : « mimetype » en premier et non compressé.
  const out: Zippable = { mimetype: [files.mimetype!, { level: 0 }] };
  for (const [path, data] of Object.entries(files)) if (path !== 'mimetype') out[path] = [data, { level: 6 }];
  return zipSync(out);
}
