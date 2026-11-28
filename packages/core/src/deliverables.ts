import { getReferential, type Referential, type StatusKind } from '@auditr/referentiels';
import { counts as resultCounts, type Evaluation } from './evaluate.ts';
import { EXPECTED_PAGE_TYPES, type Audit, type DeclarationInfo, type Finding, type PageType } from './model.ts';
import type { ConformityScores, Scores } from './scoring.ts';

/**
 * Livrables d'un audit finalisé : rapport de restitution (avec les quick wins)
 * et déclaration d'accessibilité (modèle DINUM).
 *
 * Ils ne sont produits que pour un audit finalisé : plus aucun point non
 * testé, plus aucune proposition en attente de revue. Tant que ce n'est pas
 * le cas, `readiness` dit ce qui manque.
 */

export interface Readiness {
  ready: boolean;
  /** Points critère × page encore non testés. */
  untested: number;
  /** Propositions d'outil ou d'IA en attente de revue. */
  pending: number;
  /** Raisons lisibles, vides quand l'audit est prêt. */
  blockers: string[];
  /** Les points non testés eux-mêmes (100 au plus), pour y mener l'auditeur. */
  missing: { sampleId: string; criterionId: string }[];
}

export function readiness(ev: Evaluation): Readiness {
  let untested = 0;
  const missing: Readiness['missing'] = [];
  for (const [sampleId, statuses] of ev.bySample) {
    for (const [criterionId, k] of statuses) {
      if (k !== 'untested') continue;
      untested++;
      if (missing.length < 100) missing.push({ sampleId, criterionId });
    }
  }
  const pending = ev.pending.length;
  const blockers: string[] = [];
  if (untested) blockers.push(`${untested} point${untested > 1 ? 's' : ''} critère × page encore non testé${untested > 1 ? 's' : ''}`);
  if (pending) blockers.push(`${pending} proposition${pending > 1 ? 's' : ''} d’outil ou d’IA en attente de revue`);
  return { ready: !blockers.length, untested, pending, blockers, missing };
}

/** Texte brut d'un titre de critère (liens du glossaire retirés). */
export const plainText = (md: string) => md.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/`([^`]+)`/g, '$1');

export interface NonConformity {
  criterionId: string;
  number: string;
  title: string;
  level?: string;
  themeId: string;
  /** Pages où le critère est non conforme. */
  failingPages: { sampleId: string; name: string; url?: string; comment?: string }[];
  /** Pages où il s'applique (C ou NC). */
  applicablePages: number;
  /** Non-conformités documentées (constat, impact, recommandation), validées ou posées par un humain. */
  findings: Pick<Finding, 'id' | 'title' | 'description' | 'impact' | 'recommendation' | 'severity' | 'effort' | 'sampleIds'>[];
}

export interface QuickWin extends NonConformity {
  /**
   * `template` : NC sur toutes les pages où le critère s'applique (au moins deux) ;
   * probablement un gabarit commun, une correction vaut pour tout le site.
   * `one-page` : une seule page en cause.
   */
  kind: 'template' | 'one-page';
  /** Sélecteurs cités en preuve sur toutes les pages en défaut : signe d'un même élément. */
  sameElement: string[];
  /** Gain en points de pourcentage si le critère devient conforme. */
  gain: { global: number; average: number };
}

function nonConformities(audit: Audit, ref: Referential, ev: Evaluation): NonConformity[] {
  const counting = audit.results.filter(resultCounts);
  return ev.criteria
    .filter((c) => ev.overall.get(c.id) === 'fail')
    .map((c) => {
      const kinds = audit.sample.map((s) => ({ s, k: ev.bySample.get(s.id)!.get(c.id)! }));
      return {
        criterionId: c.id,
        number: c.number,
        title: plainText(c.title),
        level: c.level,
        themeId: c.themeId,
        applicablePages: kinds.filter(({ k }) => k === 'pass' || k === 'fail' || k === 'partial').length,
        findings: audit.findings
          .filter((f) => f.criterionIds.includes(c.id) && f.review.state !== 'rejected' && (f.review.state === 'validated' || f.author.origin === 'human'))
          .map(({ id, title, description, impact, recommendation, severity, effort, sampleIds }) => ({ id, title, description, impact, recommendation, severity, effort, sampleIds })),
        failingPages: kinds
          .filter(({ k }) => k === 'fail')
          .map(({ s }) => {
            const last = counting
              .filter((r) => r.sampleId === s.id && r.criterionId === c.id && ref.statuses.find((x) => x.code === r.status)?.kind === 'fail')
              .sort((a, b) => (b.review.at ?? b.createdAt).localeCompare(a.review.at ?? a.createdAt))[0];
            return { sampleId: s.id, name: s.name, url: s.url, comment: last?.comment?.split('\n')[0] };
          }),
      };
    });
}

const rateOf = (k: StatusKind[]) => {
  const pass = k.filter((x) => x === 'pass').length;
  const fail = k.filter((x) => x === 'fail' || x === 'partial').length;
  return pass + fail ? pass / (pass + fail) : null;
};

function quickWins(audit: Audit, ev: Evaluation, ncs: NonConformity[]): QuickWin[] {
  const counting = audit.results.filter(resultCounts);
  const globalNow = rateOf([...ev.overall.values()]) ?? 0;
  const pageRates = (fixed?: string) =>
    audit.sample.map((s) => rateOf(ev.criteria.map((c) => (c.id === fixed && ev.bySample.get(s.id)!.get(c.id) === 'fail' ? 'pass' : ev.bySample.get(s.id)!.get(c.id)!))));
  const mean = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
  };
  const averageNow = mean(pageRates());

  const out: QuickWin[] = [];
  for (const nc of ncs) {
    const n = nc.failingPages.length;
    const kind = n === 1 ? 'one-page' : n >= 2 && n === nc.applicablePages ? 'template' : null;
    if (!kind) continue;
    // Sélecteurs cités sur chaque page en défaut : leur intersection désigne un même élément.
    const perPage = nc.failingPages.map(
      (p) =>
        new Set(
          counting
            .filter((r) => r.sampleId === p.sampleId && r.criterionId === nc.criterionId)
            .flatMap((r) => r.evidence.filter((e) => e.kind === 'selector').map((e) => e.value)),
        ),
    );
    const sameElement = kind === 'template' && perPage.length ? [...perPage[0]].filter((sel) => perPage.every((set) => set.has(sel))) : [];
    const globalAfter = rateOf([...ev.overall.entries()].map(([id, k]) => (id === nc.criterionId ? 'pass' : k))) ?? 0;
    out.push({
      ...nc,
      kind,
      sameElement,
      gain: { global: (globalAfter - globalNow) * 100, average: (mean(pageRates(nc.criterionId)) - averageNow) * 100 },
    });
  }
  // Le gabarit d'abord (une correction, toutes les pages) ; parmi eux, ceux où le même élément
  // est cité partout (preuve la plus solide), puis niveau A avant AA, puis gain sur le taux moyen.
  const level = (w: QuickWin) => (w.level === 'A' ? 0 : w.level === 'AA' ? 1 : 2);
  return out.sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'template' ? -1 : 1) ||
      Number(b.sameElement.length > 0) - Number(a.sameElement.length > 0) ||
      level(a) - level(b) ||
      b.gain.average - a.gain.average,
  );
}

/** L'audit d'origine d'un contre-audit : ses statuts par critère et ses taux. */
export interface PreviousRun {
  name: string;
  date: string;
  overall: Map<string, StatusKind>;
  scores: Scores;
}

/** Évolution entre l'audit d'origine et le contre-audit. */
export interface Evolution {
  previous: { name: string; date: string; rate: number | null; average: number | null };
  /** Non conformes avant, conformes ou non applicables maintenant. */
  fixed: { number: string; title: string }[];
  /** Conformes ou non applicables avant, non conformes maintenant. */
  regressed: { number: string; title: string }[];
  /** Non conformes avant et après. */
  remaining: { number: string; title: string }[];
}

/**
 * Critère de succès WCAG déduit d'un audit RGAA, par les références WCAG que
 * le RGAA donne lui-même pour chaque critère (correspondance officielle).
 */
export interface WcagLine {
  id: string;
  title: string;
  level: string;
  /** `not-covered` : aucun critère RGAA ne renvoie à ce critère de succès. */
  status: 'pass' | 'fail' | 'inapplicable' | 'not-covered';
  /** Critères RGAA qui y renvoient. */
  from: string[];
}

function wcagFromRgaa(ref: Referential, ev: Evaluation, target: 'A' | 'AA' | 'AAA'): WcagLine[] {
  if (ref.id !== 'rgaa') return [];
  const wcag = getReferential('wcag');
  const levels = target === 'A' ? ['A'] : target === 'AA' ? ['A', 'AA'] : ['A', 'AA', 'AAA'];
  const bySc = new Map<string, string[]>();
  for (const c of ev.criteria) for (const sc of c.references.wcag) bySc.set(sc, [...(bySc.get(sc) ?? []), c.id]);
  return wcag.criteria
    .filter((sc) => !sc.obsolete && sc.level && levels.includes(sc.level))
    .map((sc) => {
      const from = bySc.get(sc.id) ?? [];
      const kinds = from.map((id) => ev.overall.get(id)!);
      const status: WcagLine['status'] = !from.length
        ? 'not-covered'
        : kinds.some((k) => k === 'fail' || k === 'partial')
          ? 'fail'
          : kinds.some((k) => k === 'pass')
            ? 'pass'
            : 'inapplicable';
      return { id: sc.id, title: sc.title, level: sc.level!, status, from: from.map((id) => ref.criteria.find((c) => c.id === id)!.number) };
    });
}

export interface Deliverables {
  /** Statut des critères de succès WCAG déduit de l'audit RGAA (références officielles du RGAA). */
  wcag: WcagLine[];
  /** Contre-audit seulement. */
  evolution?: Evolution;
  readiness: Readiness;
  conformity: 'totale' | 'partielle' | 'non conforme';
  scores: ConformityScores;
  nonConformities: NonConformity[];
  quickWins: QuickWin[];
  /** Types de pages attendus par la méthode RGAA ni présents dans l'échantillon ni déclarés absents du site. */
  sampleGaps: { type: PageType; label: string }[];
  /** Non-conformités sans recommandation documentée. */
  withoutRecommendation: string[];
  /** Qui a validé quoi : traçabilité des décisions humaines. */
  reviewers: { name: string; decisions: number }[];
  report: string;
  declaration: string;
}

/** Types de pages attendus absents de l'échantillon, sauf s'ils sont déclarés inexistants sur le site. */
export function sampleGaps(audit: Audit): Deliverables['sampleGaps'] {
  const present = new Set(audit.sample.map((s) => s.pageType).filter(Boolean));
  const absent = new Set(audit.absentPageTypes);
  return EXPECTED_PAGE_TYPES.filter((t) => !present.has(t.type) && !absent.has(t.type));
}

function reviewers(audit: Audit): Deliverables['reviewers'] {
  const n = new Map<string, number>();
  for (const r of audit.results) {
    const who = r.author.origin === 'human' ? r.author.name : r.review.state === 'validated' || r.review.state === 'rejected' ? r.review.by?.name : undefined;
    if (who) n.set(who, (n.get(who) ?? 0) + 1);
  }
  return [...n].map(([name, decisions]) => ({ name, decisions })).sort((a, b) => b.decisions - a.decisions);
}

/** État de conformité au sens de la déclaration : 100 % totale, ≥ 50 % partielle, sinon non conforme. */
export function conformityState(rate: number | null): Deliverables['conformity'] {
  if (rate === 1) return 'totale';
  if (rate !== null && rate >= 0.5) return 'partielle';
  return 'non conforme';
}

const pct = (v: number | null, digits = 1) => (v == null ? '—' : `${(v * 100).toLocaleString('fr-FR', { maximumFractionDigits: digits })} %`);
const frDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const blank = (v: string | undefined, label: string) => (v && v.trim() ? v.trim() : `[${label}]`);

/** Outils connus de l'audit (auteurs des résultats d'outil et des captures). */
function toolsUsed(audit: Audit, extra: string[]): string[] {
  const tools = new Set<string>();
  for (const c of audit.captures) tools.add(`${c.tool.name}${c.tool.version ? ` ${c.tool.version}` : ''}`);
  for (const r of audit.results) if (r.author.origin === 'tool') tools.add(`${r.author.name}${r.author.version ? ` ${r.author.version}` : ''}`);
  if (audit.captures.length) tools.add('Chromium (Playwright), pour les captures et l’inspection de la page rendue');
  if (audit.results.some((r) => r.author.origin === 'ai')) tools.add('auditr, avec un agent IA dont chaque proposition a été validée par un humain');
  return [...tools, ...extra];
}

function lastResultDate(audit: Audit): string {
  return audit.results.reduce((m, r) => ((r.review.at ?? r.createdAt) > m ? (r.review.at ?? r.createdAt) : m), audit.createdAt);
}

function evolution(ref: Referential, ev: Evaluation, prev: PreviousRun): Evolution {
  const item = (id: string) => {
    const c = ref.criteria.find((x) => x.id === id)!;
    return { number: c.number, title: plainText(c.title) };
  };
  const bad = (k?: StatusKind) => k === 'fail' || k === 'partial';
  const fixed: Evolution['fixed'] = [];
  const regressed: Evolution['regressed'] = [];
  const remaining: Evolution['remaining'] = [];
  for (const c of ev.criteria) {
    const before = prev.overall.get(c.id);
    const now = ev.overall.get(c.id);
    if (bad(before) && !bad(now)) fixed.push(item(c.id));
    else if (!bad(before) && before !== undefined && before !== 'untested' && bad(now)) regressed.push(item(c.id));
    else if (bad(before) && bad(now)) remaining.push(item(c.id));
  }
  const s = prev.scores;
  const conf = s.method === 'rgaa' || s.method === 'raam' ? s : undefined;
  return { previous: { name: prev.name, date: prev.date, rate: conf?.global.rate ?? null, average: conf?.average ?? null }, fixed, regressed, remaining };
}

export function buildDeliverables(audit: Audit, ref: Referential, ev: Evaluation, scores: Scores, previous?: PreviousRun): Deliverables {
  if (scores.method !== 'rgaa' && scores.method !== 'raam') {
    throw new Error(`Livrables disponibles pour le RGAA et le RAAM ; ${ref.shortName} viendra ensuite`);
  }
  const ready = readiness(ev);
  const ncs = nonConformities(audit, ref, ev);
  const wins = quickWins(audit, ev, ncs);
  const conformity = conformityState(scores.global.rate);
  const info: DeclarationInfo = audit.declaration ?? { technologies: [], testEnvironment: [], extraTools: [], derogations: [], exemptions: [] };
  const gaps = sampleGaps(audit);
  const who = reviewers(audit);
  const evo = previous ? evolution(ref, ev, previous) : undefined;
  const wcag = wcagFromRgaa(ref, ev, audit.targetLevel ?? 'AA');
  const report = renderReport(audit, ref, scores, conformity, ncs, wins, info, gaps, who, evo, wcag);
  const declaration = renderDeclaration(audit, ref, scores, conformity, ncs, info);
  return {
    wcag,
    evolution: evo,
    readiness: ready,
    conformity,
    scores,
    nonConformities: ncs,
    quickWins: wins,
    sampleGaps: gaps,
    withoutRecommendation: ncs.filter((n) => !n.findings.some((f) => f.recommendation.trim())).map((n) => n.number),
    reviewers: who,
    report,
    declaration,
  };
}

const themeTitle = (ref: Referential, id: string) => {
  const byId = new Map(ref.themes.map((t) => [t.id, t]));
  let t = byId.get(id);
  while (t?.parentId && byId.has(t.parentId)) t = byId.get(t.parentId);
  return t ? `${t.number}. ${t.title}` : '';
};

const pages = (p: NonConformity['failingPages']) => p.map((x) => x.name).join(', ');

function renderReport(
  audit: Audit,
  ref: Referential,
  s: ConformityScores,
  conformity: Deliverables['conformity'],
  ncs: NonConformity[],
  wins: QuickWin[],
  info: DeclarationInfo,
  gaps: Deliverables['sampleGaps'],
  who: Deliverables['reviewers'],
  evo?: Evolution,
  wcag: WcagLine[] = [],
): string {
  const L: string[] = [];
  const service = info.service || audit.name;
  const recommendation = (nc: NonConformity) => nc.findings.find((f) => f.recommendation.trim())?.recommendation.trim();
  L.push(`# Rapport d’audit d’accessibilité : ${service}`, '');
  L.push(`Référentiel : ${ref.name} (${ref.shortName} ${ref.version}), niveau ${audit.targetLevel ?? 'AA'}. Audit du ${frDate(audit.createdAt)} au ${frDate(lastResultDate(audit))}.`, '');
  L.push('## Résultats', '');
  L.push(`- **Taux de conformité global** : ${pct(s.global.rate)} (${s.global.counts.pass} critères conformes, ${s.global.counts.fail} non conformes, ${s.global.counts.inapplicable} non applicables).`);
  L.push(`- **Taux moyen** : ${pct(s.average)} (moyenne des taux par page).`);
  L.push(`- **État de conformité** : ${conformity === 'non conforme' ? 'non conforme' : `conformité ${conformity}`}.`, '');
  L.push('| Page | Taux | Conformes | Non conformes | Non applicables |', '|---|---|---|---|---|');
  for (const p of s.bySample) {
    const item = audit.sample.find((x) => x.id === p.sampleId)!;
    L.push(`| ${item.name} | ${pct(p.rate)} | ${p.counts.pass} | ${p.counts.fail} | ${p.counts.inapplicable} |`);
  }
  L.push('');

  if (evo) {
    L.push(`## Évolution depuis l’audit du ${frDate(evo.previous.date)}`, '');
    L.push(`- **Taux global** : ${pct(evo.previous.rate)} → ${pct(s.global.rate)}.`);
    L.push(`- **Taux moyen** : ${pct(evo.previous.average)} → ${pct(s.average)}.`, '');
    const block = (title: string, items: Evolution['fixed']) => {
      L.push(`### ${title} (${items.length})`, '');
      if (!items.length) L.push('- Aucun.');
      for (const x of items) L.push(`- **${x.number}** ${x.title}`);
      L.push('');
    };
    block('Non-conformités corrigées', evo.fixed);
    block('Nouvelles non-conformités', evo.regressed);
    block('Non-conformités toujours présentes', evo.remaining);
  }

  const tpl = wins.filter((w) => w.kind === 'template');
  const one = wins.filter((w) => w.kind === 'one-page');
  L.push('## Quick wins', '');
  L.push('Critères qu’une correction ciblée rend conformes. Chacun ajoute environ ' + `${(wins[0]?.gain.global ?? 0).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} point au taux global.`, '');
  if (tpl.length) {
    L.push('### Corriger une fois, gagner partout', '', 'Même non-conformité sur toutes les pages où le critère s’applique : elle vient très probablement d’un gabarit commun (en-tête, menu, pied de page, formulaire).', '');
    for (const w of tpl) {
      L.push(`- **${w.number}** ${w.title} (niveau ${w.level ?? '—'}) : ${w.failingPages.length} pages. Gain sur le taux moyen : +${w.gain.average.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} pt.`);
      if (w.sameElement.length) L.push(`  - Même élément sur toutes les pages : \`${w.sameElement.slice(0, 3).join('`, `')}\``);
      if (recommendation(w)) L.push(`  - À faire : ${recommendation(w)}`);
      else if (w.failingPages[0]?.comment) L.push(`  - ${w.failingPages[0].comment}`);
    }
    L.push('');
  }
  if (one.length) {
    L.push('### Une seule page en cause', '');
    for (const w of one) {
      L.push(`- **${w.number}** ${w.title} : page « ${w.failingPages[0].name} ». Gain sur le taux moyen : +${w.gain.average.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} pt.`);
      if (recommendation(w)) L.push(`  - À faire : ${recommendation(w)}`);
      else if (w.failingPages[0].comment) L.push(`  - ${w.failingPages[0].comment}`);
    }
    L.push('');
  }
  if (!wins.length) L.push('Aucun quick win : les non-conformités touchent plusieurs pages sans être communes à toutes.', '');

  L.push('## Toutes les non-conformités', '');
  let theme = '';
  for (const nc of ncs) {
    const t = themeTitle(ref, nc.themeId);
    if (t !== theme) {
      L.push(`### ${t}`, '');
      theme = t;
    }
    L.push(`- **${nc.number}** ${nc.title} : ${pages(nc.failingPages)}.`);
    if (nc.findings.length) {
      for (const f of nc.findings) {
        const sev = f.severity ? ` (${{ blocking: 'bloquant', major: 'majeur', minor: 'mineur' }[f.severity]})` : '';
        L.push(`  - **${f.title}**${sev}${f.description ? ` : ${f.description}` : ''}`);
        if (f.impact) L.push(`  - Impact : ${f.impact}`);
        if (f.recommendation) L.push(`  - Recommandation : ${f.recommendation}`);
      }
    } else for (const p of nc.failingPages) if (p.comment) L.push(`  - ${p.name} : ${p.comment}`);
  }
  if (wcag.length) {
    const n = (st: WcagLine['status']) => wcag.filter((w) => w.status === st).length;
    L.push('', '## Correspondance WCAG', '');
    L.push(
      `Déduite des références WCAG que le RGAA donne pour chacun de ses critères (niveau ${audit.targetLevel ?? 'AA'}) : ${n('pass')} critères de succès satisfaits, ${n('fail')} non satisfaits, ${n('inapplicable')} non applicables, ${n('not-covered')} non couverts par le RGAA (à évaluer à part pour une conformité WCAG).`,
      '',
    );
    L.push('| Critère de succès | Niveau | Statut | Critères RGAA |', '|---|---|---|---|');
    const label = { pass: 'Satisfait', fail: 'Non satisfait', inapplicable: 'Non applicable', 'not-covered': 'Non couvert' } as const;
    for (const w of wcag) L.push(`| ${w.id} ${w.title} | ${w.level} | ${label[w.status]} | ${w.from.join(', ') || '—'} |`);
  }
  L.push('', '## Pages auditées', '');
  for (const p of audit.sample) L.push(`- ${p.name}${p.url ? ` : ${p.url}` : ''}`);
  if (gaps.length) {
    L.push('', `Pages attendues par la méthode RGAA dont on n’a pas indiqué si elles existent sur le site : ${gaps.map((g) => g.label).join(', ')}. Si elles existent, elles devraient faire partie de l’échantillon.`);
  }
  L.push('', '## Méthode', '');
  L.push('Les vérifications automatiques (axe-core) et les propositions d’un agent IA n’ont compté qu’après validation humaine. Décisions humaines enregistrées :', '');
  for (const r of who) L.push(`- ${r.name} : ${r.decisions} décision${r.decisions > 1 ? 's' : ''}`);
  L.push('', info.testEnvironment.length
    ? `Restitution par les technologies d’assistance vérifiée avec : ${info.testEnvironment.join(' ; ')}.`
    : 'Restitution par les technologies d’assistance estimée à partir de l’arbre d’accessibilité calculé par le navigateur, sans test avec un lecteur d’écran.');
  return L.join('\n') + '\n';
}

function renderDeclaration(
  audit: Audit,
  ref: Referential,
  s: ConformityScores,
  conformity: Deliverables['conformity'],
  ncs: NonConformity[],
  info: DeclarationInfo,
): string {
  const org = blank(info.organisation, 'Nom de l’organisme');
  const service = info.service || audit.name;
  const L: string[] = [];
  const list = (items: string[], empty: string) => (items.length ? items.map((x) => `- ${x}`) : [`- [${empty}]`]);

  L.push('# Déclaration d’accessibilité', '');
  L.push(`${org} s’engage à rendre ${service} accessible conformément à l’article 47 de la loi n° 2005-102 du 11 février 2005.`, '');
  L.push('À cette fin, elle met en œuvre la stratégie et les actions suivantes :', '');
  L.push(`- Schéma pluriannuel de mise en accessibilité : ${blank(info.multiYearPlanUrl, 'lien vers le schéma pluriannuel')}`);
  L.push(`- Plan d’action de l’année en cours : ${blank(info.actionPlanUrl, 'lien vers le plan d’action')}`, '');
  L.push(`Cette déclaration d’accessibilité s’applique à ${service}${info.url ? ` (${info.url})` : ''}.`, '');

  L.push('## État de conformité', '');
  const state = conformity === 'totale' ? 'totalement conforme' : conformity === 'partielle' ? 'partiellement conforme' : 'non conforme';
  L.push(`${service} est **${state}** avec le référentiel général d’amélioration de l’accessibilité (${ref.shortName}), version ${ref.version}${conformity === 'partielle' ? ', en raison des non-conformités énumérées ci-dessous' : ''}.`, '');
  L.push('### Résultats des tests', '');
  L.push(`L’audit de conformité réalisé par ${blank(info.auditor, 'auteur de l’audit : interne ou nom du prestataire')} révèle que :`, '');
  L.push(`- ${pct(s.global.rate)} des critères du ${ref.shortName} sont respectés ;`);
  L.push(`- le taux moyen de conformité du service s’élève à ${pct(s.average)}.`, '');

  L.push('## Contenus non accessibles', '');
  L.push('### Non-conformité', '');
  L.push('Les contenus listés ci-dessous ne sont pas accessibles pour les raisons suivantes :', '');
  for (const nc of ncs) L.push(`- Critère ${nc.number} : ${nc.title} (${pages(nc.failingPages)})`);
  if (!ncs.length) L.push('- Aucune non-conformité relevée.');
  L.push('', '### Dérogations pour charge disproportionnée', '');
  L.push(...(info.derogations.length ? info.derogations.map((x) => `- ${x}`) : ['- Aucune.']));
  L.push('', '### Contenus non soumis à l’obligation d’accessibilité', '');
  L.push(...(info.exemptions.length ? info.exemptions.map((x) => `- ${x}`) : ['- Aucun.']));

  L.push('', '## Établissement de cette déclaration', '');
  L.push(`Cette déclaration a été établie le ${info.establishedOn ? frDate(info.establishedOn) : frDate(lastResultDate(audit))}.`);
  if (info.updatedOn) L.push(`Elle a été mise à jour le ${frDate(info.updatedOn)}.`);
  else if (audit.previous) L.push(`Elle a été mise à jour le ${frDate(lastResultDate(audit))}.`);
  L.push('', '### Technologies utilisées pour la réalisation du site', '');
  L.push(...list(info.technologies, 'technologies : HTML5, CSS, JavaScript…'));
  L.push('', '### Environnement de test', '');
  if (info.testEnvironment.length) {
    // L'auditeur a testé avec de vraies technologies d'assistance : formule du modèle.
    L.push('Les vérifications de restitution de contenus ont été réalisées sur la base de la combinaison fournie par la base de référence du RGAA, avec les versions suivantes :', '');
    L.push(...info.testEnvironment.map((x) => `- ${x}`));
  } else {
    // Par défaut, rien n'a été testé avec un lecteur d'écran : le dire, sans reprendre la formule du modèle.
    L.push('La restitution des contenus par les technologies d’assistance a été estimée à partir de l’arbre d’accessibilité calculé par le navigateur (Chromium), sans test avec un lecteur d’écran.');
  }
  L.push('', '### Outils pour évaluer l’accessibilité', '');
  L.push(...toolsUsed(audit, info.extraTools).map((t) => `- ${t}`));
  L.push('', '### Pages du site ayant fait l’objet de la vérification de conformité', '');
  for (const p of audit.sample) L.push(`- ${p.name}${p.url ? ` : ${p.url}` : ''}`);

  L.push('', '## Retour d’information et contact', '');
  L.push(`Si vous n’arrivez pas à accéder à un contenu ou à un service, vous pouvez contacter le responsable de ${service} pour être orienté vers une alternative accessible ou obtenir le contenu sous une autre forme.`, '');
  if (info.contactFormUrl) L.push(`- Envoyer un message : ${info.contactFormUrl}`);
  if (info.contactEmail) L.push(`- Écrire à : ${info.contactEmail}`);
  if (info.contactPageUrl) L.push(`- Contacter ${org} : ${info.contactPageUrl}`);
  if (!info.contactFormUrl && !info.contactEmail && !info.contactPageUrl) L.push('- [formulaire de contact, adresse e-mail ou page de coordonnées]');

  L.push('', '## Voies de recours', '');
  L.push('Cette procédure est à utiliser dans le cas suivant : vous avez signalé au responsable du site internet un défaut d’accessibilité qui vous empêche d’accéder à un contenu ou à un des services du portail et vous n’avez pas obtenu de réponse satisfaisante.', '');
  L.push('- Écrire un message au Défenseur des droits : https://formulaire.defenseurdesdroits.fr/');
  L.push('- Contacter le délégué du Défenseur des droits dans votre région : https://www.defenseurdesdroits.fr/saisir/delegues');
  L.push('- Envoyer un courrier par la poste (gratuit, ne pas mettre de timbre) : Défenseur des droits, Libre réponse 71120, 75342 Paris CEDEX 07');
  return L.join('\n') + '\n';
}

