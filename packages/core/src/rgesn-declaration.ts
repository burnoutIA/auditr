import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { Referential, StatusKind } from '@auditr/referentiels';
import type { Evaluation } from './evaluate.ts';
import { latestResults, resultKey } from './evaluate.ts';
import type { Audit, DeclarationInfo, Finding, Question, Result } from './model.ts';
import type { RgesnScores } from './scoring.ts';
import type { Readiness } from './deliverables.ts';

/**
 * Livrables RGESN d'un audit finalisé :
 * - le tableur officiel de déclaration de l'Arcep, rempli (le PDF à publier
 *   s'exporte depuis ce tableur, comme le prévoit son mode d'emploi) ;
 * - la déclaration d'écoconception en Markdown, avec les formules du tableur ;
 * - un rapport de restitution (scores, non-conformités, mesures, réponses).
 *
 * Les formules imposées par le modèle Arcep (présentation du référentiel,
 * calcul du score, plan d'avancement) sont reprises telles quelles ; seuls
 * les champs entre crochets sont remplis, et ce qui manque reste entre crochets.
 */

export const RGESN_TOOL_FILE = 'rgesn_2024_outil_declaration_ecoconception.xlsx';

/** Une ligne de la déclaration : un critère, son évaluation et ce qui est publié. */
export interface RgesnLine {
  id: string;
  themeId: string;
  title: string;
  priority: string;
  kind: StatusKind;
  /** Libellé officiel du statut (« Validé », « En cours »…). */
  status: string;
  /** Date de la décision humaine (AAAA-MM-JJ). */
  date?: string;
  /** Texte publié pour le critère : le commentaire validé, et les réponses du commanditaire. */
  text: string;
  /** Évolutions potentielles : recommandations des non-conformités liées. */
  evolutions: string;
}

export interface RgesnDeliverables {
  method: 'rgesn';
  readiness: Readiness;
  scores: RgesnScores;
  lines: RgesnLine[];
  /** Plan d'avancement : les non-conformités, des plus graves aux moins graves. */
  actions: { title: string; recommendation: string; severity?: Finding['severity']; effort?: Finding['effort']; criterionIds: string[] }[];
  /** Champs à compléter qui restent entre crochets dans la déclaration. */
  missing: string[];
  report: string;
  declaration: string;
}

const SEVERITY_ORDER = { blocking: 0, major: 1, minor: 2 } as const;
const frDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const pct = (v: number | null) => (v == null ? 'non applicable' : `${(v * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
const blank = (v: string | undefined, label: string) => (v && v.trim() ? v.trim() : `[${label}]`);

function infoOf(audit: Audit): DeclarationInfo {
  return audit.declaration ?? { technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] };
}

/** Le résultat qui fait foi pour un critère du service : le dernier validé ou posé par un humain. */
function decisive(audit: Audit, sampleId: string, criterionId: string): Result | undefined {
  return latestResults(audit).get(resultKey({ sampleId, criterionId }));
}

function answerText(q: Question): string {
  const a = q.answer!;
  const src = a.sources.length ? ` (sources : ${a.sources.join(' ; ')})` : '';
  return `${a.text}${src}`;
}

export function rgesnLines(audit: Audit, ref: Referential, ev: Evaluation): RgesnLine[] {
  const service = audit.sample[0];
  const label = (kind: StatusKind, code?: string) =>
    ref.statuses.find((s) => s.code === code)?.label ?? ref.statuses.find((s) => s.kind === kind)?.label ?? kind;
  return ev.criteria.map((c) => {
    const kind = ev.overall.get(c.id) ?? 'untested';
    const r = service ? decisive(audit, service.id, c.id) : undefined;
    const answers = audit.questions.filter((q) => q.answer && q.criterionIds.includes(c.id)).map(answerText);
    const parts = [r?.comment?.trim(), ...answers.map((a) => `Réponse du commanditaire : ${a}`)].filter(Boolean) as string[];
    const recos = audit.findings.filter((f) => f.criterionIds.includes(c.id) && f.recommendation.trim() && f.review.state !== 'rejected').map((f) => f.recommendation.trim());
    return {
      id: c.id,
      themeId: c.themeId,
      title: c.title,
      priority: c.priority?.label ?? '',
      kind,
      status: label(kind, r?.status),
      date: (r?.review.at ?? r?.createdAt)?.slice(0, 10),
      text: parts.join('\n'),
      evolutions: [...new Set(recos)].join('\n'),
    };
  });
}

function actionsOf(audit: Audit): RgesnDeliverables['actions'] {
  return audit.findings
    .filter((f) => f.review.state !== 'rejected' && f.state !== 'fixed')
    .sort((a, b) => (SEVERITY_ORDER[a.severity ?? 'minor'] ?? 3) - (SEVERITY_ORDER[b.severity ?? 'minor'] ?? 3))
    .map((f) => ({ title: f.title, recommendation: f.recommendation, severity: f.severity, effort: f.effort, criterionIds: f.criterionIds }));
}

function evaluationDate(audit: Audit): string {
  const info = infoOf(audit);
  if (info.establishedOn) return info.establishedOn;
  return audit.results.reduce((m, r) => ((r.review.at ?? r.createdAt) > m ? (r.review.at ?? r.createdAt) : m), audit.createdAt).slice(0, 10);
}

/** Les écrans mesurés, tels que la déclaration les présente (« Échantillons utilisés »). */
function sampleText(audit: Audit): string {
  const screens = audit.sample.flatMap((s) => s.screens);
  if (!screens.length) return 'Service entier, sans écran mesuré';
  return `Service entier ; écrans mesurés : ${screens.map((e) => `${e.name} (${e.url})`).join(' ; ')}`;
}

// ── Textes du modèle Arcep (onglet « Score d'avancement ») ──────────────────

const INTRO = (service: string) => `${service} s’inscrit dans une démarche d’écoconception visant à réduire les impacts environnementaux. À cette fin, cette déclaration a été rédigée dans le cadre de la mise en œuvre du référentiel général de l’écoconception des services numériques (version 2024).
Le référentiel général de l’écoconception des services numériques, document réalisé par l’Arcep et l’Arcom, en collaboration avec l’ADEME, la DINUM, la CNIL et l’Inria, est disponible sur le site web de l’Arcep :
https://www.arcep.fr/demarches-et-services/professionnels/referentiel-general-ecoconception-services-numeriques.html

Sa mise en œuvre poursuit quatre objectifs principaux :
1) Concevoir des services numériques plus durables permettant d’allonger la durée de vie des terminaux ;
2) Promouvoir une démarche de sobriété environnementale face aux stratégies de captation de l’attention de l’utilisateur pour des usages en ligne avec les objectifs environnementaux internationaux ;
3) Diminuer les ressources informatiques mobilisées, optimiser le trafic de données et la sollicitation des infrastructures numériques ;
4) Accroître le niveau de transparence sur l’empreinte environnementale du service numérique.`;

function previousText(audit: Audit, service: string, info: DeclarationInfo, previous?: { date: string; score: number | null }): string {
  const prev = previous ? `${frDate(previous.date)} ${pct(previous.score)} (RGESN ${audit.referential.version})` : '[date de l’évaluation] [score global] ([version du RGESN])';
  const target = info.targetScore != null ? pct(info.targetScore) : '[à compléter]';
  const when = info.targetDate ? frDate(info.targetDate) : '[date + 2 ans]';
  return `Score d’avancement des précédentes évaluations

${prev}

Le service numérique ${service} vise une amélioration de ce score d’avancement pour atteindre ${target} en ${when}.`;
}

function planText(actions: RgesnDeliverables['actions'], info: DeclarationInfo): string {
  const list = actions.length ? actions.map((a) => `- ${a.title} : ${a.recommendation}`).join('\n') : '[à compléter avec les pistes d’actions prioritaires envisagées]';
  return `Plan d’avancement dans la démarche d’écoconception du service numérique

D’autre part, les pistes d’actions suivantes sont ou seront mises en place :
${list}

Pour ce faire, des revues et audits sont réalisés tous les ${blank(info.reviewEvery, 'à compléter')}`;
}

// ── Tableur officiel ────────────────────────────────────────────────────────
//
// Le fichier est modifié au niveau du XML, cellule par cellule : styles,
// cellules fusionnées, listes de choix, zones d'impression et formules du
// modèle restent tels que l'Arcep les a publiés. Les cellules remplies passent
// en texte en ligne ; le tableur recalcule le score à l'ouverture.

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlText = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Textes partagés du classeur (sharedStrings.xml), dans l'ordre. */
function sharedStrings(xml: string): string[] {
  return (xml.match(/<si>[\s\S]*?<\/si>/g) ?? []).map((si) => xmlText((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, '')).join('')));
}

const colNum = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

/** Écrit un texte dans une cellule (en gardant son style), en la créant au bon endroit de sa ligne si besoin. */
function setCell(sheet: string, ref: string, text: string): string {
  const cell = (style?: string) =>
    `<c r="${ref}"${style ? ` s="${style}"` : ''} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(text)}</t></is></c>`;
  const existing = new RegExp(`<c r="${ref}"(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</c>)`);
  const m = existing.exec(sheet);
  if (m) return sheet.replace(m[0], cell(/\ss="(\d+)"/.exec(m[0])?.[1]));
  const rowN = ref.replace(/^[A-Z]+/, '');
  const rowRe = new RegExp(`(<row r="${rowN}"[^>]*?)(/>|>([\\s\\S]*?)</row>)`);
  const row = rowRe.exec(sheet);
  if (!row) throw new Error(`Ligne ${rowN} absente du modèle`);
  const inner = row[3] ?? '';
  const cells = inner.match(/<c r="[A-Z]+\d+"[\s\S]*?(?:\/>|<\/c>)/g) ?? [];
  const at = cells.findIndex((c) => colNum(/r="([A-Z]+\d+)"/.exec(c)![1]) > colNum(ref));
  const next = at < 0 ? [...cells, cell()] : [...cells.slice(0, at), cell(), ...cells.slice(at)];
  return sheet.replace(row[0], `${row[1]}>${next.join('')}</row>`);
}

/** Remplit le tableur officiel de déclaration de l'Arcep. */
export async function fillRgesnTool(
  source: Uint8Array,
  audit: Audit,
  ref: Referential,
  ev: Evaluation,
  previous?: { date: string; score: number | null },
): Promise<Uint8Array> {
  const files = unzipSync(source);
  const read = (name: string) => strFromU8(files[name]!);
  const info = infoOf(audit);
  const service = blank(info.service || audit.name, 'à compléter');
  const date = evaluationDate(audit);
  const lines = rgesnLines(audit, ref, ev);
  const actions = actionsOf(audit);

  // Feuilles dans l'ordre du classeur : la première est la synthèse, les suivantes les thématiques.
  const workbook = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  const target = (rid: string) => 'xl/' + new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels)!.slice(1).find(Boolean)!.replace(/^\/?xl\//, '');
  const sheets = [...workbook.matchAll(/<sheet [^>]*r:id="(rId\d+)"[^>]*\/>/g)].map((m) => target(m[1]!));
  const strings = sharedStrings(read('xl/sharedStrings.xml'));

  const summary: Record<string, string> = {
    A2: `Déclaration d’écoconception de\n${service}\n${frDate(date)}`,
    A3: INTRO(service),
    C5: service,
    C6: sampleText(audit),
    C7: blank(info.auditor || info.organisation, 'à compléter'),
    C8: blank(info.evaluationLead, 'à compléter'),
    C11: frDate(date),
    A24: previousText(audit, service, info, previous),
    A26: planText(actions, info),
  };
  let xml = read(sheets[0]!);
  for (const [cellRef, text] of Object.entries(summary)) xml = setCell(xml, cellRef, text);
  files[sheets[0]!] = strToU8(xml);

  const byId = new Map(lines.map((l) => [l.id, l]));
  for (const name of sheets.slice(1)) {
    let sheet = read(name);
    // La colonne B porte l'identifiant du critère ; la ligne suivante (C:G fusionnées), le texte publié.
    for (const m of [...sheet.matchAll(/<c r="B(\d+)"[^>]*?t="s"[^>]*><v>(\d+)<\/v><\/c>/g)]) {
      const line = byId.get(strings[Number(m[2])]?.trim() ?? '');
      if (!line) continue;
      const n = Number(m[1]);
      sheet = setCell(sheet, `E${n}`, line.status);
      if (line.date) sheet = setCell(sheet, `F${n}`, new Date(line.date).toLocaleDateString('fr-FR'));
      if (line.evolutions) sheet = setCell(sheet, `G${n}`, line.evolutions);
      if (line.text) sheet = setCell(sheet, `C${n + 1}`, line.text);
    }
    files[name] = strToU8(sheet);
  }
  // Recalcul complet à l'ouverture : les valeurs en cache des formules du score sont celles du modèle vide.
  files['xl/workbook.xml'] = strToU8(workbook.replace(/<calcPr\b([^>]*?)\/>/, (_, a: string) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"/>`));
  return zipSync(files as Zippable, { level: 6 });
}

// ── Markdown ────────────────────────────────────────────────────────────────

function renderDeclaration(audit: Audit, ref: Referential, scores: RgesnScores, lines: RgesnLine[], actions: RgesnDeliverables['actions'], previous?: { date: string; score: number | null }): string {
  const info = infoOf(audit);
  const service = blank(info.service || audit.name, 'à compléter');
  const date = evaluationDate(audit);
  const out = [
    `# Déclaration d’écoconception de ${service}`,
    '',
    frDate(date),
    '',
    INTRO(service),
    '',
    '| | |',
    '|---|---|',
    `| Nom du service évalué | ${service} |`,
    `| Échantillons utilisés pour établir ce diagnostic d’écoconception | ${sampleText(audit)} |`,
    `| Entité qui procède à l’évaluation | ${blank(info.auditor || info.organisation, 'à compléter')} |`,
    `| Nom du responsable de cette évaluation | ${blank(info.evaluationLead, 'à compléter')} |`,
    `| Score global | ${pct(scores.score)} |`,
    `| Date de l’évaluation | ${frDate(date)} |`,
    '',
    '## Score par thématique',
    '',
    '| Thématique | Score |',
    '|---|---|',
    ...scores.byTheme.map((t) => `| ${t.themeId} – ${t.title} | ${pct(t.score)} |`),
    '',
    `Le score d’avancement du référentiel est calculé de la manière suivante : somme des critères validés avec pondération / total des points des critères applicables avec pondération (Prioritaire 1,5 · Recommandé 1,25 · Modéré 1). Soit ${scores.numerator.toLocaleString('fr-FR')} / ${scores.denominator.toLocaleString('fr-FR')}.`,
    '',
    previousText(audit, service, info, previous),
    '',
    planText(actions, info).replace(/^Plan d’avancement[^\n]*\n/, '## Plan d’avancement dans la démarche d’écoconception du service numérique\n'),
    '',
  ];
  for (const th of ref.themes) {
    const ls = lines.filter((l) => l.themeId === th.id);
    if (!ls.length) continue;
    out.push(`## ${th.number} – ${th.title}`, '');
    for (const l of ls) {
      out.push(`### ${l.id} ${l.title}`, '', `*${l.priority}* · **${l.status}**${l.date ? ` (${new Date(l.date).toLocaleDateString('fr-FR')})` : ''}`, '');
      if (l.text) out.push(l.text, '');
      if (l.evolutions) out.push(`Évolutions potentielles : ${l.evolutions.replace(/\n/g, ' ')}`, '');
    }
  }
  return out.join('\n');
}

function renderReport(audit: Audit, scores: RgesnScores, lines: RgesnLine[], actions: RgesnDeliverables['actions']): string {
  const info = infoOf(audit);
  const service = blank(info.service || audit.name, 'à compléter');
  const screens = audit.sample.flatMap((s) => s.screens);
  const latest = (screenId: string) =>
    audit.captures.filter((c) => c.screenId === screenId).sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
  const mo = (n?: number) => (n == null ? '—' : `${(n / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} Mo`);
  const out = [
    `# Rapport d’audit d’écoconception : ${service}`,
    '',
    `Référentiel général de l’écoconception des services numériques (RGESN ${audit.referential.version}). Évaluation du ${frDate(evaluationDate(audit))}.`,
    '',
    `**Score d’avancement : ${pct(scores.score)}** (${scores.numerator.toLocaleString('fr-FR')} sur ${scores.denominator.toLocaleString('fr-FR')} points pondérés).`,
    '',
    '| Thématique | Score |',
    '|---|---|',
    ...scores.byTheme.map((t) => `| ${t.themeId} – ${t.title} | ${pct(t.score)} |`),
    '',
    '## Écrans mesurés',
    '',
    '| Écran | Poids | Requêtes | Domaines tiers |',
    '|---|---|---|---|',
    ...screens.map((e) => {
      const c = latest(e.id);
      const third = c?.sobriety?.hosts.filter((h) => h.party === 'third').length;
      return `| [${e.name}](${e.url}) | ${mo(c?.metrics.transferBytes)} | ${c?.metrics.requests ?? '—'} | ${third ?? '—'} |`;
    }),
    '',
    '## Actions recommandées',
    '',
  ];
  if (!actions.length) out.push('Aucune non-conformité documentée.', '');
  const SEV = { blocking: 'bloquante', major: 'majeure', minor: 'mineure' } as const;
  for (const a of actions) {
    const f = audit.findings.find((x) => x.title === a.title)!;
    out.push(`### ${a.title}`, '', `Critères ${a.criterionIds.join(', ')}${a.severity ? ` · gravité ${SEV[a.severity]}` : ''}${a.effort ? ` · effort ${{ low: 'faible', medium: 'moyen', high: 'élevé' }[a.effort]}` : ''}`, '');
    if (f.description) out.push(f.description, '');
    if (f.impact) out.push(`Impact : ${f.impact}`, '');
    out.push(`Recommandation : ${a.recommendation}`, '');
  }
  const answered = audit.questions.filter((q) => q.answer);
  if (answered.length) {
    out.push('## Informations fournies par le commanditaire', '');
    for (const q of answered) out.push(`- ${q.question} (critères ${q.criterionIds.join(', ')}) : ${answerText(q)}`);
    out.push('');
  }
  const counts = (k: StatusKind) => lines.filter((l) => l.kind === k).length;
  out.push(
    '## Méthode',
    '',
    `${lines.length} critères évalués sur le service entier : ${counts('pass')} validés, ${counts('partial')} en cours, ${counts('fail')} non validés, ${counts('inapplicable')} non applicables. Les mesures viennent d’un navigateur Chromium piloté par auditr (poids, requêtes, cache, compression, couverture du code, images, polices) ; chaque résultat proposé par un outil ou un agent IA a été validé par un humain.`,
    '',
  );
  return out.join('\n');
}

export function buildRgesnDeliverables(
  audit: Audit,
  ref: Referential,
  ev: Evaluation,
  scores: RgesnScores,
  ready: Readiness,
  previous?: { date: string; score: number | null },
): RgesnDeliverables {
  const lines = rgesnLines(audit, ref, ev);
  const actions = actionsOf(audit);
  const declaration = renderDeclaration(audit, ref, scores, lines, actions, previous);
  const missing = [...new Set(declaration.match(/\[[^\]\n]{2,60}\]/g) ?? [])];
  return { method: 'rgesn', readiness: ready, scores, lines, actions, missing, report: renderReport(audit, scores, lines, actions), declaration };
}
