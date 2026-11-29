import type { Referential, StatusKind } from '@auditr/referentiels';
import { evaluate, latestResults, resultKey } from './evaluate.ts';
import type { Audit, Result } from './model.ts';

/**
 * Comparaison d'un audit candidat (une passe purement automatique) à un audit
 * de référence (une grille humaine) sur le même échantillon : la mesure de
 * fiabilité d'auditr sans validation humaine.
 *
 * Le candidat est lu comme si toutes ses propositions en attente étaient
 * validées : c'est ce que donnerait un audit automatique. Les règles
 * d'agrégation (tests vers critère, pages vers site) sont celles d'auditr.
 * Les pages sont appariées par leur rang dans l'échantillon, puis vérifiées
 * par leur URL.
 */

export type Kind = StatusKind;

export interface Disagreement {
  criterionId: string;
  page: string;
  reference: Kind;
  candidate: Kind;
  confidence?: number;
  inferred: boolean;
  comment?: string;
}

export interface Rates {
  /** C / (C + NC) sur les critères agrégés de l'échantillon. */
  global: number | null;
  /** Moyenne des taux par page. */
  average: number | null;
}

export interface BenchmarkReport {
  reference: string;
  candidate: string;
  /** Points critère × page comparés (référence tranchée). */
  points: number;
  /** Points que le candidat a laissés non testés. */
  untested: number;
  /** Même statut, sur les points tranchés des deux côtés. */
  agreement: number | null;
  /** Lignes : référence ; colonnes : candidat. */
  confusion: Record<Kind, Record<Kind, number>>;
  /** Le candidat dit conforme, la référence non conforme : l'erreur qui fait passer un défaut. */
  falsePass: number;
  /** Le candidat dit non conforme, la référence conforme. */
  falseFail: number;
  /** Non-conformités de la référence retrouvées par le candidat. */
  ncRecall: number | null;
  /** Non-conformités du candidat confirmées par la référence. */
  ncPrecision: number | null;
  /** Justesse par tranche de confiance déclarée. */
  calibration: { band: string; points: number; agreement: number | null }[];
  byTheme: { themeId: string; title: string; points: number; agreement: number | null }[];
  /** Constats repris d'une autre page (inferredFrom) ou mesurés sur la page. */
  byOrigin: { inferred: { points: number; agreement: number | null }; measured: { points: number; agreement: number | null } };
  rates: { reference: Rates; candidate: Rates };
  disagreements: Disagreement[];
  warnings: string[];
}

const KINDS: Kind[] = ['pass', 'fail', 'partial', 'inapplicable', 'untested'];
const BANDS: [string, number, number][] = [
  ['moins de 0,5', 0, 0.5],
  ['0,5 à 0,7', 0.5, 0.7],
  ['0,7 à 0,85', 0.7, 0.85],
  ['0,85 et plus', 0.85, 1.01],
];
const ratio = (a: number, b: number) => (b ? a / b : null);

/** L'audit tel qu'une passe automatique le livrerait : toutes les propositions en attente comptent. */
function asAutomatic(audit: Audit): Audit {
  return {
    ...audit,
    results: audit.results.map((r) => (r.review.state === 'proposed' ? { ...r, review: { ...r.review, state: 'validated' as const } } : r)),
  };
}

function rates(ev: ReturnType<typeof evaluate>, sampleIds: string[]): Rates {
  const all = [...ev.overall.values()];
  const c = all.filter((k) => k === 'pass').length;
  const nc = all.filter((k) => k === 'fail' || k === 'partial').length;
  const perPage = sampleIds
    .map((id) => {
      const ks = [...ev.bySample.get(id)!.values()];
      return ratio(ks.filter((k) => k === 'pass').length, ks.filter((k) => k === 'pass' || k === 'fail' || k === 'partial').length);
    })
    .filter((r): r is number => r !== null);
  return { global: ratio(c, c + nc), average: perPage.length ? perPage.reduce((a, b) => a + b, 0) / perPage.length : null };
}

export function compareAudits(reference: Audit, candidate: Audit, ref: Referential): BenchmarkReport {
  const warnings: string[] = [];
  if (reference.referential.id !== candidate.referential.id || reference.referential.version !== candidate.referential.version) {
    throw new Error('Les deux audits doivent porter sur le même référentiel et la même version');
  }
  if (reference.sample.length !== candidate.sample.length) throw new Error("Les deux audits doivent avoir le même nombre de pages, dans le même ordre");
  reference.sample.forEach((s, i) => {
    if (s.url !== candidate.sample[i]!.url) warnings.push(`Page ${i + 1} : URL différente (${s.url} / ${candidate.sample[i]!.url})`);
  });

  const auto = asAutomatic(candidate);
  const evRef = evaluate(reference, ref);
  const evCand = evaluate(auto, ref);
  const latest = latestResults(auto);
  const themeOf = (cid: string) => {
    const t = ref.themes.find((th) => th.id === ref.criteria.find((c) => c.id === cid)?.themeId);
    return t ? { id: t.id, title: t.title } : { id: '?', title: '?' };
  };
  /** Le résultat du candidat qui décide le point : sur le critère, sinon le plus récent de ses tests. */
  const decisive = (sampleId: string, criterionId: string): Result | undefined => {
    const direct = latest.get(resultKey({ sampleId, criterionId }));
    if (direct) return direct;
    return [...latest.values()].filter((r) => r.sampleId === sampleId && r.criterionId === criterionId).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1))[0];
  };

  const confusion = Object.fromEntries(KINDS.map((k) => [k, Object.fromEntries(KINDS.map((j) => [j, 0]))])) as BenchmarkReport['confusion'];
  const bands = BANDS.map(([band]) => ({ band, points: 0, ok: 0 }));
  const themes = new Map<string, { title: string; points: number; ok: number }>();
  const origin = { inferred: { points: 0, ok: 0 }, measured: { points: 0, ok: 0 } };
  const disagreements: Disagreement[] = [];
  let points = 0;
  let untested = 0;
  let decided = 0;
  let same = 0;

  for (const c of evRef.criteria) {
    reference.sample.forEach((s, i) => {
      const r = evRef.bySample.get(s.id)!.get(c.id)!;
      if (r === 'untested') return;
      const candId = candidate.sample[i]!.id;
      const k = evCand.bySample.get(candId)?.get(c.id) ?? 'untested';
      points++;
      confusion[r][k]++;
      if (k === 'untested') {
        untested++;
        return;
      }
      decided++;
      const ok = r === k || ((r === 'fail' || r === 'partial') && (k === 'fail' || k === 'partial'));
      if (ok) same++;
      const res = decisive(candId, c.id);
      const conf = res?.confidence;
      if (conf !== undefined) {
        const b = BANDS.findIndex(([, lo, hi]) => conf >= lo && conf < hi);
        if (b >= 0) {
          bands[b]!.points++;
          if (ok) bands[b]!.ok++;
        }
      }
      const th = themeOf(c.id);
      const t = themes.get(th.id) ?? { title: th.title, points: 0, ok: 0 };
      t.points++;
      if (ok) t.ok++;
      themes.set(th.id, t);
      const inferred = !!res?.inferredFrom?.length;
      const o = inferred ? origin.inferred : origin.measured;
      o.points++;
      if (ok) o.ok++;
      if (!ok) disagreements.push({ criterionId: c.id, page: s.name, reference: r, candidate: k, confidence: conf, inferred, comment: res?.comment?.slice(0, 400) });
    });
  }

  const isFail = (k: Kind) => k === 'fail' || k === 'partial';
  let refFail = 0;
  let candFail = 0;
  let bothFail = 0;
  for (const r of KINDS) {
    for (const k of KINDS) {
      if (k === 'untested') continue;
      const n = confusion[r][k];
      if (isFail(r)) refFail += n;
      if (isFail(k)) candFail += n;
      if (isFail(r) && isFail(k)) bothFail += n;
    }
  }

  return {
    reference: reference.name,
    candidate: candidate.name,
    points,
    untested,
    agreement: ratio(same, decided),
    confusion,
    falsePass: confusion.fail.pass + confusion.partial.pass,
    falseFail: confusion.pass.fail + confusion.pass.partial,
    ncRecall: ratio(bothFail, refFail),
    ncPrecision: ratio(bothFail, candFail),
    calibration: bands.map((b) => ({ band: b.band, points: b.points, agreement: ratio(b.ok, b.points) })),
    byTheme: [...themes].map(([themeId, t]) => ({ themeId, title: t.title, points: t.points, agreement: ratio(t.ok, t.points) })).sort((a, b) => Number(a.themeId) - Number(b.themeId)),
    byOrigin: {
      inferred: { points: origin.inferred.points, agreement: ratio(origin.inferred.ok, origin.inferred.points) },
      measured: { points: origin.measured.points, agreement: ratio(origin.measured.ok, origin.measured.points) },
    },
    rates: { reference: rates(evRef, reference.sample.map((s) => s.id)), candidate: rates(evCand, candidate.sample.map((s) => s.id)) },
    disagreements,
    warnings,
  };
}

const LABEL: Record<Kind, string> = { pass: 'C', fail: 'NC', partial: 'Partiel', inapplicable: 'NA', untested: 'NT' };
const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);

export function benchmarkMarkdown(r: BenchmarkReport): string {
  const L: string[] = [];
  L.push(`# Fiabilité de la passe automatique`, '', `Référence : ${r.reference}  `, `Candidat : ${r.candidate}`, '');
  if (r.warnings.length) L.push(...r.warnings.map((w) => `> ${w}`), '');
  L.push('## Synthèse', '');
  L.push(`- Points comparés (critère × page) : ${r.points}, dont ${r.untested} laissés non testés par le candidat`);
  L.push(`- Accord sur les points tranchés : **${pct(r.agreement)}**`);
  L.push(`- Faux « conforme » (défaut manqué) : **${r.falsePass}** ; faux « non conforme » : ${r.falseFail}`);
  L.push(`- Non-conformités retrouvées (rappel) : ${pct(r.ncRecall)} ; confirmées (précision) : ${pct(r.ncPrecision)}`);
  L.push(`- Taux de conformité global : référence ${pct(r.rates.reference.global)}, candidat ${pct(r.rates.candidate.global)}`);
  L.push(`- Taux moyen : référence ${pct(r.rates.reference.average)}, candidat ${pct(r.rates.candidate.average)}`, '');
  L.push('## Confusions', '', '| Référence \\ Candidat | C | NC | NA | NT |', '|---|---|---|---|---|');
  for (const k of ['pass', 'fail', 'inapplicable'] as Kind[]) {
    const row = r.confusion[k];
    L.push(`| ${LABEL[k]} | ${row.pass} | ${row.fail + row.partial} | ${row.inapplicable} | ${row.untested} |`);
  }
  L.push('', '## Calibration de la confiance', '', '| Confiance déclarée | Points | Accord |', '|---|---|---|');
  for (const b of r.calibration) L.push(`| ${b.band} | ${b.points} | ${pct(b.agreement)} |`);
  L.push('', '## Par thème', '', '| Thème | Points | Accord |', '|---|---|---|');
  for (const t of r.byTheme) L.push(`| ${t.themeId}. ${t.title} | ${t.points} | ${pct(t.agreement)} |`);
  L.push('', `Constats repris du gabarit : ${r.byOrigin.inferred.points} points, accord ${pct(r.byOrigin.inferred.agreement)} ; mesurés sur la page : ${r.byOrigin.measured.points} points, accord ${pct(r.byOrigin.measured.agreement)}.`, '');
  L.push(`## Désaccords (${r.disagreements.length})`, '', '| Critère | Page | Référence | Candidat | Confiance | Commentaire du candidat |', '|---|---|---|---|---|---|');
  for (const d of r.disagreements) {
    L.push(`| ${d.criterionId} | ${d.page} | ${LABEL[d.reference]} | ${LABEL[d.candidate]}${d.inferred ? ' (repris)' : ''} | ${d.confidence ?? '—'} | ${(d.comment ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
  }
  return L.join('\n');
}
