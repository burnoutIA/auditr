import { z } from 'zod';

/**
 * Modèle commun des référentiels.
 *
 * Principes :
 * - Chaque norme garde sa propre hiérarchie (thématiques imbriquées si besoin)
 *   au lieu d'être forcée dans une structure fixe.
 * - Le **critère** est l'unité d'évaluation (c'est lui qui reçoit un statut).
 *   Les **tests** sont les points de contrôle concrets à vérifier pour statuer
 *   sur un critère ; ils sont facultatifs (WCAG n'en a pas, le RAAM pas toujours).
 * - Chaque norme déclare son propre vocabulaire de statuts, rattaché à un
 *   `kind` commun pour permettre des traitements transverses.
 * - Chaque norme déclare sa portée d'évaluation (page, écran, service) et sa
 *   méthode de calcul de score.
 * - Les textes sont en Markdown. Les liens vers le glossaire sont réécrits en
 *   `glossary:<id>` et les liens vers d'autres critères en `criterion:<id>`.
 */

export const SCHEMA_VERSION = 1;

export const StatusKind = z.enum(['pass', 'fail', 'partial', 'inapplicable', 'untested']);
export type StatusKind = z.infer<typeof StatusKind>;

export const Status = z.object({
  code: z.string(),
  label: z.string(),
  kind: StatusKind,
});

export const Scope = z.enum(['page', 'screen', 'service']);
export type Scope = z.infer<typeof Scope>;

export const Level = z.enum(['A', 'AA', 'AAA']);

export const SourceFile = z.object({
  name: z.string(),
  url: z.url(),
  sha256: z.string().length(64),
  retrievedAt: z.iso.datetime(),
});

export const Theme = z.object({
  id: z.string(),
  number: z.string(),
  title: z.string(),
  parentId: z.string().optional(),
  description: z.string().optional(),
});

export const Test = z.object({
  id: z.string(),
  number: z.string(),
  /** Question / énoncé du test. */
  statement: z.string(),
  /** Conditions énumérées sous l'énoncé (« vérifie-t-elle ces conditions ? »). */
  conditions: z.array(z.string()).default([]),
  /** Méthodologie officielle pas à pas. */
  methodology: z.string().optional(),
  glossaryRefs: z.array(z.string()).default([]),
});
export type Test = z.infer<typeof Test>;

export const Priority = z.object({
  code: z.string(),
  label: z.string(),
  weight: z.number().positive(),
});

export const Criterion = z.object({
  id: z.string(),
  number: z.string(),
  themeId: z.string(),
  title: z.string(),
  /** Texte normatif complet quand il diffère du titre (WCAG). */
  description: z.string().optional(),
  level: Level.optional(),
  priority: Priority.optional(),
  scope: Scope,
  tests: z.array(Test).default([]),
  /** Méthodologie au niveau du critère (quand il n'y a pas de tests dédiés). */
  methodology: z.string().optional(),
  particularCases: z.array(z.string()).default([]),
  technicalNotes: z.array(z.string()).default([]),
  /** Conditions d'applicabilité (RGESN). */
  applicability: z.string().optional(),
  /** Synthèse du moyen de test / contrôle (RGESN). */
  verification: z.string().optional(),
  /**
   * Document « Understanding » du W3C (WCAG), en Markdown : comment le W3C lit le critère.
   * Informatif, pas normatif : la norme reste `description`.
   */
  understanding: z
    .object({
      url: z.url(),
      brief: z.string().optional(),
      intent: z.string().optional(),
      benefits: z.string().optional(),
      examples: z.string().optional(),
      /** Techniques suffisantes (par situation) et conseillées. */
      techniques: z.string().optional(),
      /** Échecs documentés : erreurs courantes que le groupe de travail tient pour non conformes. */
      failures: z.string().optional(),
      /** Règles de test ACT approuvées. */
      testRules: z.array(z.object({ title: z.string(), url: z.url() })).default([]),
    })
    .optional(),
  /** Modèle de rédaction pour la déclaration (RGESN). */
  declarationTemplate: z.string().optional(),
  references: z
    .object({
      wcag: z.array(z.string()).default([]),
      en301549: z.array(z.string()).default([]),
      techniques: z.array(z.string()).default([]),
    })
    .default({ wcag: [], en301549: [], techniques: [] }),
  glossaryRefs: z.array(z.string()).default([]),
  url: z.url().optional(),
  /** Retiré de la version courante mais conservé pour les correspondances (ex. WCAG 4.1.1). */
  obsolete: z.boolean().default(false),
});
export type Criterion = z.infer<typeof Criterion>;

export const GlossaryEntry = z.object({
  id: z.string(),
  term: z.string(),
  definition: z.string(),
});

export const Referential = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string(),
  version: z.string(),
  name: z.string(),
  shortName: z.string(),
  publisher: z.string(),
  domain: z.enum(['accessibility', 'ecodesign']),
  lang: z.string(),
  homepage: z.url(),
  license: z.object({ name: z.string(), url: z.url() }),
  sources: z.array(SourceFile).min(1),
  defaultScope: Scope,
  statuses: z.array(Status).min(2),
  scoring: z.object({
    method: z.enum(['rgaa', 'wcag-em', 'raam', 'rgesn']),
    description: z.string(),
  }),
  themes: z.array(Theme),
  criteria: z.array(Criterion),
  glossary: z.array(GlossaryEntry).default([]),
});
export type Referential = z.infer<typeof Referential>;

export const CrosswalkEdge = z.object({
  from: z.string(),
  to: z.string(),
  relation: z.enum(['implements', 'related', 'automatable-by']),
  /** Origine de la correspondance : officielle (dans la source) ou dérivée. */
  origin: z.enum(['official', 'derived']),
  via: z.string().optional(),
});
export type CrosswalkEdge = z.infer<typeof CrosswalkEdge>;

export const Crosswalk = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  generatedFrom: z.array(z.string()),
  tools: z.record(z.string(), z.string()),
  edges: z.array(CrosswalkEdge),
});
export type Crosswalk = z.infer<typeof Crosswalk>;
