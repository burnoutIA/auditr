import type { Box } from '@auditr/core';

/**
 * Comparaison des pages d'un ensemble : régions de navigation (position,
 * ordre dans le code, liens), liens identiques nommés différemment, et
 * place des moyens d'aide. Des faits pour RGAA 12.2 (WCAG 3.2.3), WCAG 3.2.4
 * et 3.2.6 ; décider si un écart est un défaut (changement voulu par
 * l'utilisateur, processus, page d'accueil) reste le travail de l'agent.
 */

export interface NavLink {
  name?: string;
  path: string;
}

export interface NavRegion {
  n: number;
  kind: string;
  selector: string;
  label?: string;
  nestedIn?: string;
  box?: Box;
  visible: boolean;
  links: NavLink[];
}

export interface PageNavigation {
  url: string;
  title: string;
  docHeight: number;
  regions: NavRegion[];
  help: { name?: string; path?: string; selector: string; box?: Box; inMain: boolean; focusIndex: number }[];
  links: NavLink[];
}

export interface ComparedPage {
  sampleId: string;
  name: string;
  nav: PageNavigation;
  captureId?: string;
}

/** Une région de la page de référence, retrouvée (ou non) sur chaque autre page. */
export interface RegionComparison {
  reference: { kind: string; label?: string; selector: string; box?: Box; links: number };
  pages: {
    name: string;
    found: boolean;
    selector?: string;
    box?: Box;
    /** Écart de position et de taille avec la référence, en px. */
    delta?: { x: number; y: number; width: number; height: number };
    /** Même place à 8 px près : même position, ou même distance au bas de la page (pied de page sous un contenu de hauteur variable). */
    samePlace?: boolean;
    /** Écart de distance au bas de la page, en px. */
    fromBottom?: number;
    /** Mêmes liens, dans le même ordre. */
    sameLinks?: boolean;
    missingLinks?: string[];
    extraLinks?: string[];
    reordered?: boolean;
    /** Ressemblance des liens avec la référence (0 à 1). */
    similarity?: number;
  }[];
}

export interface NavigationComparison {
  reference: string;
  pages: { name: string; url: string; title: string; regions: number; captureId?: string }[];
  regions: RegionComparison[];
  /** Sur chaque page : les régions de la référence dans l'ordre du code ; false si l'ordre relatif change. */
  relativeOrder: { name: string; order: number[]; same: boolean }[];
  /** Régions présentes sur une page et absentes de la référence. */
  onlyOn: { name: string; kind: string; label?: string; selector: string; links: number }[];
  /** Même destination, noms différents selon la page ou la région (WCAG 3.2.4). */
  inconsistentNames: { path: string; names: { name: string; pages: string[] }[] }[];
  /** Moyens d'aide (contact, aide, FAQ) : présents partout, dans le même ordre relatif ? (WCAG 3.2.6) */
  help: { name: string; items: string[] }[];
  helpSameOrder: boolean;
  note: string;
}

const norm = (s?: string) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Destination d'un lien ; une ancre ou un script n'en est pas une : on les distingue par leur nom. */
const linkKey = (l: NavLink) => (l.path.startsWith('#') || l.path.startsWith('javascript:') ? `${l.path}|${norm(l.name)}` : l.path);

function similarity(a: NavRegion, b: NavRegion): number {
  const A = new Set(a.links.map(linkKey));
  const B = new Set(b.links.map(linkKey));
  if (!A.size && !B.size) return a.kind === b.kind && norm(a.label) === norm(b.label) ? 1 : 0;
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / (A.size + B.size - inter);
}

/** Apparie chaque région de la référence à la région la plus ressemblante d'une autre page. */
function match(ref: NavRegion[], other: NavRegion[]): Map<number, { region: NavRegion; score: number }> {
  const pairs: { i: number; j: number; score: number }[] = [];
  ref.forEach((r, i) =>
    other.forEach((o, j) => {
      const sim = similarity(r, o);
      const score = sim * 3 + (r.kind === o.kind ? 1 : 0) + (r.label && norm(r.label) === norm(o.label) ? 1 : 0);
      if (sim >= 0.4 || (r.kind === o.kind && r.label && norm(r.label) === norm(o.label))) pairs.push({ i, j, score });
    }),
  );
  pairs.sort((a, b) => b.score - a.score);
  const out = new Map<number, { region: NavRegion; score: number }>();
  const used = new Set<number>();
  for (const p of pairs) {
    if (out.has(p.i) || used.has(p.j)) continue;
    out.set(p.i, { region: other[p.j]!, score: similarity(ref[p.i]!, other[p.j]!) });
    used.add(p.j);
  }
  return out;
}

const linkName = (l: NavLink) => l.name || l.path;

export function compareNavigation(pages: ComparedPage[], referenceIndex = 0): NavigationComparison {
  const ref = pages[referenceIndex]!;
  // Seules les régions de premier niveau se comparent : un menu dans l'en-tête se compare avec l'en-tête.
  const top = (p: ComparedPage) => p.nav.regions.filter((r) => !r.nestedIn);
  const refRegions = top(ref);
  const matches = new Map(pages.map((p, k) => [k, k === referenceIndex ? new Map(refRegions.map((r, i) => [i, { region: r, score: 1 }])) : match(refRegions, top(p))]));

  const regions: RegionComparison[] = refRegions.map((r, i) => ({
    reference: { kind: r.kind, label: r.label, selector: r.selector, box: r.box, links: r.links.length },
    pages: pages
      .map((p, k) => ({ p, k }))
      .filter(({ k }) => k !== referenceIndex)
      .map(({ p, k }) => {
        const m = matches.get(k)!.get(i);
        if (!m) return { name: p.name, found: false };
        const o = m.region;
        const delta = r.box && o.box ? { x: o.box.x - r.box.x, y: o.box.y - r.box.y, width: o.box.width - r.box.width, height: o.box.height - r.box.height } : undefined;
        const fromBottom = r.box && o.box ? p.nav.docHeight - (o.box.y + o.box.height) - (ref.nav.docHeight - (r.box.y + r.box.height)) : undefined;
        const near = (v: number) => Math.abs(v) <= 8;
        const refKeys = [...new Set(r.links.map(linkKey))];
        const oKeys = [...new Set(o.links.map(linkKey))];
        const missing = [...new Set(r.links.filter((l) => !oKeys.includes(linkKey(l))).map(linkName))];
        const extra = [...new Set(o.links.filter((l) => !refKeys.includes(linkKey(l))).map(linkName))];
        const common = refKeys.filter((x) => oKeys.includes(x));
        const commonInOther = oKeys.filter((x) => refKeys.includes(x));
        const reordered = common.join('\n') !== commonInOther.join('\n');
        return {
          name: p.name,
          found: true,
          selector: o.selector,
          box: o.box,
          delta,
          samePlace: delta ? near(delta.x) && near(delta.width) && (near(delta.y) || (fromBottom !== undefined && near(fromBottom))) : undefined,
          fromBottom,
          sameLinks: !missing.length && !extra.length && !reordered,
          missingLinks: missing.slice(0, 20),
          extraLinks: extra.slice(0, 20),
          reordered,
          similarity: Math.round(m.score * 100) / 100,
        };
      }),
  }));

  const relativeOrder = pages.map((p, k) => {
    const m = matches.get(k)!;
    const regs = top(p);
    const order = [...m.entries()].sort((a, b) => regs.indexOf(a[1].region) - regs.indexOf(b[1].region)).map(([i]) => i + 1);
    return { name: p.name, order, same: order.every((v, x) => x === 0 || v > order[x - 1]!) };
  });

  const onlyOn = pages.flatMap((p, k) => {
    if (k === referenceIndex) return [];
    const used = new Set([...matches.get(k)!.values()].map((m) => m.region));
    return top(p)
      .filter((r) => !used.has(r))
      .map((r) => ({ name: p.name, kind: r.kind, label: r.label, selector: r.selector, links: r.links.length }));
  });

  // Même destination, noms différents (hors liens d'ancre et noms vides).
  const byPath = new Map<string, Map<string, Set<string>>>();
  for (const p of pages) {
    for (const l of p.nav.links) {
      // Hors ancres, scripts, courriel et téléphone : seules les vraies destinations comptent.
      if (!l.path || l.path.startsWith('#') || /^(javascript|mailto|tel):/i.test(l.path) || !norm(l.name)) continue;
      const names = byPath.get(l.path) ?? new Map<string, Set<string>>();
      const n = norm(l.name);
      names.set(n, (names.get(n) ?? new Set()).add(p.name));
      byPath.set(l.path, names);
    }
  }
  // Incohérent d'une page à l'autre : sur deux pages au moins qui ont ce lien, les noms employés diffèrent.
  // (Deux noms sur une même page, le titre d'un article et « Lire plus », ne relèvent pas de 3.2.4.)
  const namesOn = (names: Map<string, Set<string>>, page: string) => [...names].filter(([, ps]) => ps.has(page)).map(([n]) => n).sort().join('\n');
  const inconsistentNames = [...byPath]
    .filter(([, names]) => {
      const on = pages.map((p) => namesOn(names, p.name)).filter(Boolean);
      return on.length >= 2 && new Set(on).size > 1;
    })
    .slice(0, 40)
    .map(([path, names]) => ({ path, names: [...names].map(([name, ps]) => ({ name, pages: [...ps] })) }));

  const help = pages.map((p) => ({
    name: p.name,
    items: [...p.nav.help].sort((a, b) => a.focusIndex - b.focusIndex).map((h) => h.path ?? norm(h.name)),
  }));
  const common = help[0]!.items.filter((x) => help.every((h) => h.items.includes(x)));
  const helpSameOrder = help.every((h) => h.items.filter((x) => common.includes(x)).join('\n') === common.join('\n'));

  return {
    reference: ref.name,
    pages: pages.map((p) => ({ name: p.name, url: p.nav.url, title: p.nav.title, regions: p.nav.regions.length, captureId: p.captureId })),
    regions,
    relativeOrder,
    onlyOn,
    inconsistentNames,
    help,
    helpSameOrder,
    note: "Régions appariées par leurs liens (destinations communes), leur rôle et leur nom. Positions dans le repère de chaque capture, même largeur de fenêtre. Une différence de position verticale peut venir d'un contenu au-dessus (bandeau) : regarde les captures. RGAA 12.2 : non applicable sur la page d'accueil, pour un processus ou un site d'une seule page.",
  };
}

/**
 * Sortie compacte, pour rester sous la taille de réponse d'un client MCP :
 * par région, seules les pages qui s'écartent de la référence sont détaillées,
 * et les listes longues sont coupées (avec leur nombre total).
 */
export function compactComparison(c: NavigationComparison, max = 8) {
  const cut = <T>(xs: T[] | undefined) => (xs && xs.length > max ? { first: xs.slice(0, max), total: xs.length } : xs);
  return {
    ...c,
    regions: c.regions.map((r) => {
      const differs = r.pages.filter((p) => !p.found || p.samePlace === false || p.sameLinks === false);
      return {
        reference: r.reference,
        consistentOn: r.pages.length - differs.length,
        differs: differs.map((p) => ({ ...p, missingLinks: cut(p.missingLinks), extraLinks: cut(p.extraLinks) })),
      };
    }),
    relativeOrder: c.relativeOrder.filter((o) => !o.same),
    onlyOn: cut(c.onlyOn),
    inconsistentNames: cut(c.inconsistentNames),
    note: `${c.note} Sortie compacte : par région, seules les pages qui s'écartent de la référence sont détaillées, et seules les pages dont l'ordre relatif change figurent dans relativeOrder. detail: true donne tout.`,
  };
}
