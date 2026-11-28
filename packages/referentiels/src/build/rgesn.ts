import ExcelJS from 'exceljs';
import { readSource } from '../fetch.ts';
import type { Criterion, Referential } from '../schema.ts';
import { SCHEMA_VERSION } from '../schema.ts';
import { sourceFiles } from './common.ts';

/**
 * RGESN 2024 (Arcep / Arcom). Source : tableur officiel de déclaration.
 * Une feuille par thématique (parfois scindée en deux pages), une ligne par
 * critère suivie d'une ligne « modèle de déclaration ».
 * Les critères s'évaluent à l'échelle du service, pas de la page.
 */
export const RGESN_VERSION = '2024';
const FILE = 'rgesn_2024_outil_declaration_ecoconception.xlsx';

const PRIORITIES: Record<string, { code: string; weight: number }> = {
  Prioritaire: { code: 'prioritaire', weight: 1.5 },
  Recommandé: { code: 'recommande', weight: 1.25 },
  Modéré: { code: 'modere', weight: 1 },
};

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return '';
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return v.result == null ? '' : String(v.result);
    if ('text' in v) return String(v.text);
    return '';
  }
  return String(v);
}

const clean = (s: string) =>
  s
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/^\s*•\s*/gm, '- ')
    .trim();

export async function buildRgesn(): Promise<Referential> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await readSource('rgesn', FILE)) as unknown as ArrayBuffer);
  const [summary, ...themeSheets] = wb.worksheets;

  // Titres officiels des thématiques et dénominateur total, depuis la feuille de synthèse.
  const themes: Referential['themes'] = [];
  let expectedDenominator = 0;
  summary.eachRow((row) => {
    const label = cellText(row.getCell(2).value);
    const m = label.match(/^(\d+)\s*[–-]\s*(.+?)\s*(\(détails.*)?$/s);
    if (m) themes.push({ id: m[1], number: m[1], title: m[2].trim() });
    if (label.trim() === 'Date de l’évaluation') expectedDenominator = Number(cellText(row.getCell(6).value));
  });

  const criteria: Criterion[] = [];
  for (const ws of themeSheets) {
    const rows: ExcelJS.Row[] = [];
    ws.eachRow((r) => rows.push(r));
    rows.forEach((row, i) => {
      const id = cellText(row.getCell(2).value).trim();
      const title = clean(cellText(row.getCell(3).value));
      if (!/^\d+\.\d+$/.test(id) || !title) return;
      const priorityLabel = cellText(row.getCell(4).value).trim();
      const priority = PRIORITIES[priorityLabel];
      if (!priority) throw new Error(`RGESN ${id} : priorité inconnue « ${priorityLabel} »`);
      const next = rows[i + 1];
      const template =
        next && cellText(next.getCell(2).value).trim() === id ? clean(cellText(next.getCell(8).value)) : '';

      criteria.push({
        id,
        number: id,
        themeId: id.split('.')[0],
        title,
        priority: { code: priority.code, label: priorityLabel, weight: priority.weight },
        scope: 'service',
        tests: [],
        particularCases: [],
        technicalNotes: [],
        applicability: clean(cellText(row.getCell(14).value)) || undefined,
        verification: clean(cellText(row.getCell(15).value)) || undefined,
        declarationTemplate: template || undefined,
        references: { wcag: [], en301549: [], techniques: [] },
        glossaryRefs: [],
        obsolete: false,
      });
    });
  }

  // Contrôle de cohérence avec le tableur officiel : la somme des pondérations
  // doit égaler le dénominateur total calculé par l'Arcep.
  const total = criteria.reduce((s, c) => s + c.priority!.weight, 0);
  if (expectedDenominator && Math.abs(total - expectedDenominator) > 1e-9) {
    throw new Error(`RGESN : pondération totale ${total} ≠ dénominateur officiel ${expectedDenominator}`);
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'rgesn',
    version: RGESN_VERSION,
    name: "Référentiel général de l'écoconception des services numériques",
    shortName: 'RGESN',
    publisher: 'Arcep / Arcom',
    domain: 'ecodesign',
    lang: 'fr',
    homepage:
      'https://www.arcep.fr/mes-demarches-et-services/entreprises/fiches-pratiques/referentiel-general-ecoconception-services-numeriques.html',
    license: { name: 'Licence Ouverte 2.0', url: 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/' },
    sources: await sourceFiles('rgesn'),
    defaultScope: 'service',
    statuses: [
      { code: 'valide', label: 'Validé', kind: 'pass' },
      { code: 'en-cours', label: 'En cours', kind: 'partial' },
      { code: 'non-valide', label: 'Non validé', kind: 'fail' },
      { code: 'non-applicable', label: 'Non applicable', kind: 'inapplicable' },
      { code: 'a-evaluer', label: 'À évaluer', kind: 'untested' },
    ],
    scoring: {
      method: 'rgesn',
      description:
        "Score d'avancement = Σ pondérations des critères validés / Σ pondérations des critères applicables (Prioritaire 1,5 · Recommandé 1,25 · Modéré 1). « En cours » compte 0.",
    },
    themes,
    criteria,
    glossary: [],
  };
}
