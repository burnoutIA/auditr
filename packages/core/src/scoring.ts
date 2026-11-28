import type { Referential, StatusKind } from '@auditr/referentiels';
import type { Evaluation } from './evaluate.ts';
import type { Audit } from './model.ts';

export type KindCounts = Record<StatusKind, number>;

const emptyCounts = (): KindCounts => ({ pass: 0, fail: 0, partial: 0, inapplicable: 0, untested: 0 });

function tally(kinds: Iterable<StatusKind>): KindCounts {
  const c = emptyCounts();
  for (const k of kinds) c[k]++;
  return c;
}

/** Taux de conformité RGAA / RAAM : C / (C + NC). `null` si rien d'applicable n'est évalué. */
const rate = (c: KindCounts): number | null => (c.pass + c.fail ? c.pass / (c.pass + c.fail) : null);

export interface Progress {
  /** Points (critère × élément) évalués, hors « non testé ». */
  evaluated: number;
  total: number;
}

/**
 * Taux RGAA / RAAM.
 *
 * Audit terminé : exactement la méthode officielle (taux global sur les
 * critères agrégés, taux moyen sur les pages).
 *
 * En cours d'audit, l'agrégation officielle est faussée vers le bas : un
 * critère conforme sur les pages déjà faites reste « non testé » (donc exclu)
 * tant qu'une page ne l'est pas, alors qu'un critère non conforme sur une
 * seule page compte déjà. Les taux provisoires (global et moyen) portent donc
 * sur le même ensemble : les critères évalués sur toutes les pages. Une fois
 * tout évalué, ils rejoignent les taux officiels.
 */
export interface ConformityScores {
  method: 'rgaa' | 'raam';
  progress: Progress;
  global: {
    /** C / (C + NC) sur les critères évalués sur toutes les pages. */
    rate: number | null;
    /** Agrégation officielle de tous les critères (un NC sur une page suffit). */
    counts: KindCounts;
    /** Critères évalués sur toutes les pages, sur le total audité. */
    criteria: { complete: number; total: number };
  };
  /** Moyenne des taux par page, chaque page étant notée sur les critères évalués partout. */
  average: number | null;
  /** Nombre de pages entrant dans le taux moyen (celles qui ont au moins un C ou NC sur ces critères). */
  averagePages: number;
  bySample: { sampleId: string; rate: number | null; counts: KindCounts; complete: boolean }[];
  /** Taux provisoires tant que des critères restent non testés. */
  provisional: boolean;
}

export interface WcagScores {
  method: 'wcag-em';
  progress: Progress;
  targetLevel: 'A' | 'AA' | 'AAA';
  counts: KindCounts;
  /** Conforme au niveau visé : tout est satisfait ou non applicable. `null` si incomplet. */
  conformant: boolean | null;
  failing: string[];
  byLevel: Record<'A' | 'AA' | 'AAA', KindCounts>;
}

export interface RgesnScores {
  method: 'rgesn';
  progress: Progress;
  /** Score d'avancement : Σ poids validés / Σ poids applicables. */
  score: number | null;
  numerator: number;
  denominator: number;
  byTheme: { themeId: string; title: string; score: number | null; numerator: number; denominator: number }[];
  counts: KindCounts;
}

export type Scores = ConformityScores | WcagScores | RgesnScores;

function progress(ev: Evaluation): Progress {
  let evaluated = 0;
  let total = 0;
  for (const statuses of ev.bySample.values()) {
    for (const k of statuses.values()) {
      total++;
      if (k !== 'untested') evaluated++;
    }
  }
  return { evaluated, total };
}

export function score(audit: Audit, ref: Referential, ev: Evaluation): Scores {
  switch (ref.scoring.method) {
    case 'rgaa':
    case 'raam': {
      const global = tally(ev.overall.values());
      // Critères évalués sur toutes les pages : seuls à entrer dans le taux global.
      const complete = ev.criteria.filter((c) => audit.sample.every((s) => ev.bySample.get(s.id)!.get(c.id) !== 'untested'));
      const completeCounts = tally(complete.map((c) => ev.overall.get(c.id)!));
      const bySample = audit.sample.map((s) => {
        const c = tally(ev.bySample.get(s.id)!.values());
        return { sampleId: s.id, rate: rate(c), counts: c, complete: c.untested === 0 };
      });
      // Taux moyen : chaque page notée sur les mêmes critères complets, puis moyenne.
      const rates = audit.sample
        .map((s) => rate(tally(complete.map((c) => ev.bySample.get(s.id)!.get(c.id)!))))
        .filter((r): r is number => r !== null);
      return {
        method: ref.scoring.method,
        progress: progress(ev),
        global: { rate: rate(completeCounts), counts: global, criteria: { complete: complete.length, total: ev.criteria.length } },
        average: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null,
        averagePages: rates.length,
        bySample,
        // Provisoire tant qu'un point critère × page n'est pas évalué (un NC sur une page masque les NT ailleurs).
        provisional: complete.length < ev.criteria.length,
      };
    }

    case 'wcag-em': {
      const target = audit.targetLevel ?? 'AA';
      const byLevel = { A: emptyCounts(), AA: emptyCounts(), AAA: emptyCounts() };
      for (const c of ev.criteria) byLevel[c.level ?? 'A'][ev.overall.get(c.id)!]++;
      const all = tally(ev.overall.values());
      const failing = ev.criteria.filter((c) => ['fail', 'partial'].includes(ev.overall.get(c.id)!)).map((c) => c.id);
      return {
        method: 'wcag-em',
        progress: progress(ev),
        targetLevel: target,
        counts: all,
        conformant: failing.length ? false : all.untested ? null : true,
        failing,
        byLevel,
      };
    }

    case 'rgesn': {
      // Conforme au tableur Arcep : « En cours » et « À évaluer » comptent au
      // dénominateur mais pas au numérateur ; « Non applicable » est exclu.
      const acc = new Map<string, { num: number; den: number }>();
      for (const c of ev.criteria) {
        const k = ev.overall.get(c.id)!;
        const w = c.priority?.weight ?? 1;
        const t = acc.get(c.themeId) ?? { num: 0, den: 0 };
        if (k !== 'inapplicable') t.den += w;
        if (k === 'pass') t.num += w;
        acc.set(c.themeId, t);
      }
      const byTheme = ref.themes.map((th) => {
        const t = acc.get(th.id) ?? { num: 0, den: 0 };
        return { themeId: th.id, title: th.title, numerator: t.num, denominator: t.den, score: t.den ? t.num / t.den : null };
      });
      const numerator = byTheme.reduce((s, t) => s + t.numerator, 0);
      const denominator = byTheme.reduce((s, t) => s + t.denominator, 0);
      return {
        method: 'rgesn',
        progress: progress(ev),
        score: denominator ? numerator / denominator : null,
        numerator,
        denominator,
        byTheme,
        counts: tally(ev.overall.values()),
      };
    }
  }
}
