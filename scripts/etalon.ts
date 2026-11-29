/**
 * Fiabilité d'une passe automatique : compare un audit candidat à un audit de
 * référence (même échantillon) et écrit le rapport en Markdown.
 *
 *   npm run etalon -- <référence.json> <candidat : id ou fichier .json> [rapport.md]
 *
 * La référence est un fichier d'audit gardé HORS du dépôt et du dossier des
 * audits : un agent connecté au MCP ne doit pas pouvoir la lire. Une passe
 * terminée s'archive avec l'étalon ; on la compare alors par son fichier.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { getReferential } from '@auditr/referentiels';
import { Audit, benchmarkMarkdown, compareAudits, FileStore } from '@auditr/core';

const [refPath, candId, out] = process.argv.slice(2);
if (!refPath || !candId) {
  console.error('Usage : npm run etalon -- <référence.json> <candidat : id ou fichier .json> [rapport.md]');
  process.exit(2);
}
const store = new FileStore(process.env.AUDITR_DATA ?? new URL('../audits', import.meta.url).pathname);
const reference = Audit.parse(JSON.parse(readFileSync(refPath, 'utf8')));
const candidate = candId.endsWith('.json') ? Audit.parse(JSON.parse(readFileSync(candId, 'utf8'))) : await store.get(candId);
if (!candidate) {
  console.error(`Audit introuvable : ${candId}`);
  process.exit(2);
}
const report = compareAudits(reference, candidate, getReferential(reference.referential.id));
const md = benchmarkMarkdown(report);
if (out) writeFileSync(out, md);
console.log(md.split('\n## Désaccords')[0]);
console.log(`\n${report.disagreements.length} désaccords${out ? `, détaillés dans ${out}` : ''}.`);
