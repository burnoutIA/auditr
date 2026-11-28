import { z } from 'zod';

/**
 * Modèle d'audit.
 *
 * Un audit porte sur UNE version d'UN référentiel, et sur un échantillon
 * (pages, écrans, ou le service entier selon la portée du référentiel).
 *
 * Les résultats ne s'écrasent jamais : chaque évaluation (outil, IA, humain)
 * est un nouvel enregistrement avec sa provenance. Le statut « effectif »
 * d'un point d'évaluation est calculé (voir evaluate.ts).
 */

export const Origin = z.enum(['tool', 'ai', 'human']);
export type Origin = z.infer<typeof Origin>;

export const Actor = z.object({
  origin: Origin,
  /** Nom de la personne, de l'agent (« claude », « copilot ») ou de l'outil (« axe-core »). */
  name: z.string().min(1),
  version: z.string().optional(),
});
export type Actor = z.infer<typeof Actor>;

/** Rectangle en pixels CSS, dans le repère de la capture (page entière). */
export const Box = z.object({ x: z.number(), y: z.number(), width: z.number().min(0), height: z.number().min(0) });
export type Box = z.infer<typeof Box>;

export const Evidence = z.object({
  kind: z.enum(['note', 'screenshot', 'selector', 'snippet', 'url', 'measure', 'tool-output']),
  /** Texte, sélecteur CSS, extrait HTML, URL, identifiant de capture… */
  value: z.string(),
  label: z.string().optional(),
  /** Capture sur laquelle la preuve se situe (l'interface encadre `box` dessus). */
  captureId: z.string().optional(),
  box: Box.optional(),
});
export type Evidence = z.infer<typeof Evidence>;

export const Review = z.object({
  /**
   * `superseded` : proposition d'outil remplacée par un scan plus récent avant
   * d'avoir été revue. Elle reste dans l'historique mais ne compte plus.
   */
  state: z.enum(['proposed', 'validated', 'rejected', 'superseded']),
  by: Actor.optional(),
  at: z.iso.datetime().optional(),
  comment: z.string().optional(),
});
export type Review = z.infer<typeof Review>;

/**
 * Types de pages que la méthode RGAA demande d'inclure dans l'échantillon
 * quand ils existent sur le site, plus les pages représentatives et les étapes
 * de processus (parcours complets).
 */
export const PageType = z.enum([
  'home',
  'contact',
  'legal',
  'accessibility',
  'sitemap',
  'help',
  'login',
  'search',
  'representative',
  'process',
]);
export type PageType = z.infer<typeof PageType>;

/** Types attendus quand ils existent sur le site (les deux derniers sont libres). */
export const EXPECTED_PAGE_TYPES: { type: PageType; label: string }[] = [
  { type: 'home', label: 'Accueil' },
  { type: 'contact', label: 'Contact' },
  { type: 'legal', label: 'Mentions légales' },
  { type: 'accessibility', label: 'Déclaration d’accessibilité' },
  { type: 'sitemap', label: 'Plan du site' },
  { type: 'help', label: 'Aide' },
  { type: 'login', label: 'Authentification' },
  { type: 'search', label: 'Résultats de recherche' },
];

export const SampleItem = z.object({
  id: z.string(),
  kind: z.enum(['page', 'screen', 'service']),
  name: z.string().min(1),
  url: z.string().optional(),
  /** Rôle de la page dans l'échantillon RGAA. */
  pageType: PageType.optional(),
  /** Plateforme pour les écrans d'application (RAAM). */
  platform: z.enum(['ios', 'android', 'web']).optional(),
  description: z.string().optional(),
});
export type SampleItem = z.infer<typeof SampleItem>;

export const Result = z.object({
  id: z.string(),
  criterionId: z.string(),
  /** Présent si le résultat porte sur un test précis du critère. */
  testId: z.string().optional(),
  sampleId: z.string(),
  /** Code de statut du référentiel (C, NC, valide…). */
  status: z.string(),
  author: Actor,
  /** Confiance déclarée par l'outil ou l'IA, entre 0 et 1. */
  confidence: z.number().min(0).max(1).optional(),
  comment: z.string().optional(),
  evidence: z.array(Evidence).default([]),
  /**
   * Pages dont le constat est repris sans avoir été refait sur celle-ci (même
   * composant de gabarit, par exemple). L'interface le signale à la revue.
   */
  inferredFrom: z.array(z.string()).default([]),
  /** Résultat humain qui corrige une proposition : l'identifiant de la proposition corrigée. */
  correcting: z.string().optional(),
  review: Review,
  createdAt: z.iso.datetime(),
});
export type Result = z.infer<typeof Result>;

/**
 * Ce qui empêche l'agent de conclure. « Ça demande un jugement » n'en fait
 * pas partie : juger est le travail de l'agent, valider celui de l'humain.
 */
export const Blocker = z.enum([
  /** Le test aurait un effet réel hors de la page (envoi d'un formulaire, achat, création de compte). */
  'side-effect',
  /** Il faut un accès que l'agent n'a pas (connexion, données de test). */
  'access',
  /** Le critère porte sur des pages pas encore examinées (comparaison entre pages). */
  'scope',
  /** La restitution réelle par un lecteur d'écran est en jeu et ne se prédit pas depuis l'arbre d'accessibilité. */
  'assistive-tech',
  /** Aucun instrument ne permet le test : `missingTool` dit lequel il faudrait. */
  'instrument',
]);
export type Blocker = z.infer<typeof Blocker>;

/** Une tentative de l'agent avant de passer la main. */
export const Attempt = z.object({
  /** L'instrument ou la démarche (inspect_screenshot, inspect_act hover + Échap, validateur HTML…). */
  instrument: z.string().min(1),
  /** Ce qu'il a donné, et pourquoi ça ne suffit pas. */
  outcome: z.string().min(1),
});
export type Attempt = z.infer<typeof Attempt>;

/**
 * Passage de main : l'agent a examiné un critère et déclare ce qu'il ne peut
 * pas trancher lui-même. C'est le résultat explicite de la question « puis-je
 * tester ce critère ? » quand la réponse est non, ou « en partie ».
 */
export const Handoff = z.object({
  id: z.string(),
  criterionId: z.string(),
  testId: z.string().optional(),
  /** Absent : vaut pour tout l'échantillon. */
  sampleId: z.string().optional(),
  author: Actor,
  /** `none` : rien de testable par l'agent ; `partial` : il a proposé ce qu'il pouvait. */
  coverage: z.enum(['none', 'partial']),
  /** Pourquoi l'agent ne peut pas conclure. */
  reason: z.string().min(1),
  /** Nature de l'obstacle (absent sur les passages de main enregistrés avant son introduction). */
  blocker: Blocker.optional(),
  /** Ce que l'agent a essayé avant de passer la main. */
  tried: z.array(Attempt).default([]),
  /** Ce que l'humain doit vérifier, concrètement. */
  humanCheck: z.string().min(1),
  /** L'outil qui lui permettrait de tester, s'il l'avait. */
  missingTool: z.object({ name: z.string().min(1), description: z.string().min(1) }).optional(),
  evidence: z.array(Evidence).default([]),
  /** Un humain a pris en charge la vérification. */
  closed: z.object({ by: Actor, at: z.iso.datetime() }).optional(),
  createdAt: z.iso.datetime(),
});
export type Handoff = z.infer<typeof Handoff>;

/** Capture d'un élément de l'échantillon par un outil (image + mesures). */
export const Capture = z.object({
  id: z.string(),
  sampleId: z.string(),
  /** URL demandée et URL finale (après redirections). */
  url: z.string(),
  finalUrl: z.string().optional(),
  title: z.string().optional(),
  /** Nom du fichier image dans les pièces jointes de l'audit. */
  image: z.string().optional(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  /** Dimensions de l'image (page entière, éventuellement tronquée). */
  size: z.object({ width: z.number(), height: z.number() }).optional(),
  tool: Actor,
  /** Mesures brutes (poids, requêtes, nœuds DOM…), utiles au RGESN. */
  metrics: z.record(z.string(), z.number()).default({}),
  /** Éléments masqués le temps de la capture (bandeau cookies…) ; ils restent audités dans la page. */
  hiddenOverlays: z.array(z.string()).default([]),
  /** Points qu'un outil n'a pas su trancher, à vérifier par un humain. */
  toReview: z
    .array(z.object({ rule: z.string(), description: z.string(), criterionIds: z.array(z.string()), evidence: z.array(Evidence) }))
    .default([]),
  takenAt: z.iso.datetime(),
});
export type Capture = z.infer<typeof Capture>;

export const Severity = z.enum(['blocking', 'major', 'minor']);

export const Finding = z.object({
  id: z.string(),
  title: z.string().min(1),
  /** Ce qui ne va pas, constaté. */
  description: z.string().default(''),
  /** Conséquence pour les personnes (accessibilité) ou pour l'environnement (RGESN). */
  impact: z.string().default(''),
  recommendation: z.string().default(''),
  severity: Severity.optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  criterionIds: z.array(z.string()).min(1),
  testIds: z.array(z.string()).default([]),
  sampleIds: z.array(z.string()).min(1),
  evidence: z.array(Evidence).default([]),
  author: Actor,
  review: Review,
  state: z.enum(['open', 'fixed', 'wontfix']).default('open'),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Finding = z.infer<typeof Finding>;

/**
 * Informations de la déclaration d'accessibilité que l'audit ne peut pas
 * calculer (modèle DINUM). Tout est facultatif : la déclaration générée
 * laisse un champ à compléter, entre crochets, pour ce qui manque.
 */
export const DeclarationInfo = z.object({
  /** Organisme responsable (« [Nom de l'organisme] s'engage à… »). */
  organisation: z.string().optional(),
  /** Nom du service déclaré (site, application). Par défaut, le nom de l'audit. */
  service: z.string().optional(),
  url: z.string().optional(),
  /** Qui a réalisé l'audit (interne, ou nom du prestataire). */
  auditor: z.string().optional(),
  /** Liens vers le schéma pluriannuel et le plan d'action de l'année. */
  multiYearPlanUrl: z.string().optional(),
  actionPlanUrl: z.string().optional(),
  technologies: z.array(z.string()).default([]),
  /** Combinaisons agent utilisateur + technologie d'assistance utilisées par l'humain. */
  testEnvironment: z.array(z.string()).default([]),
  /** Outils en plus de ceux que l'audit connaît (axe-core, Chromium…). */
  extraTools: z.array(z.string()).default([]),
  /** Dérogations pour charge disproportionnée, et contenus non soumis à l'obligation. */
  derogations: z.array(z.string()).default([]),
  exemptions: z.array(z.string()).default([]),
  contactEmail: z.string().optional(),
  contactFormUrl: z.string().optional(),
  contactPageUrl: z.string().optional(),
  /** Date d'établissement (AAAA-MM-JJ). Par défaut, la date du dernier résultat. */
  establishedOn: z.string().optional(),
  updatedOn: z.string().optional(),
});
export type DeclarationInfo = z.infer<typeof DeclarationInfo>;

export const Audit = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  name: z.string().min(1),
  description: z.string().optional(),
  referential: z.object({ id: z.enum(['rgaa', 'wcag', 'raam', 'rgesn']), version: z.string() }),
  /** Niveau visé (WCAG / RGAA / RAAM). */
  targetLevel: z.enum(['A', 'AA', 'AAA']).optional(),
  /** Sous-ensemble de critères audités (ex. audit rapide). Vide = tous. */
  criteriaSubset: z.array(z.string()).default([]),
  sample: z.array(SampleItem).default([]),
  results: z.array(Result).default([]),
  findings: z.array(Finding).default([]),
  captures: z.array(Capture).default([]),
  handoffs: z.array(Handoff).default([]),
  declaration: DeclarationInfo.optional(),
  /** Types de pages attendus déclarés absents du site (pas de page d'aide, pas d'authentification…). */
  absentPageTypes: z.array(PageType).default([]),
  /** Contre-audit : l'audit dont celui-ci reprend l'échantillon, pour mesurer l'évolution. */
  previous: z.object({ auditId: z.string(), name: z.string(), date: z.string() }).optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Audit = z.infer<typeof Audit>;

// ── Entrées des commandes (partagées par l'API, le MCP et l'UI) ─────────────

export const AddSampleInput = SampleItem.omit({ id: true, kind: true });
export type AddSampleInput = z.infer<typeof AddSampleInput>;

/** Corriger une proposition : un humain pose un autre statut en gardant ses preuves. */
export const CorrectInput = z.object({
  status: z.string(),
  by: Actor.refine((a) => a.origin === 'human', 'Seul un humain peut corriger une proposition'),
  comment: z.string().optional(),
});
export type CorrectInput = z.infer<typeof CorrectInput>;

export const CreateAuditInput = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  referential: z.enum(['rgaa', 'wcag', 'raam', 'rgesn']),
  targetLevel: z.enum(['A', 'AA', 'AAA']).optional(),
  criteriaSubset: z.array(z.string()).optional(),
  /** Ignoré pour un référentiel à portée « service » (un élément unique est créé). */
  sample: z.array(AddSampleInput).optional(),
  absentPageTypes: z.array(PageType).optional(),
});
export type CreateAuditInput = z.infer<typeof CreateAuditInput>;

export const RecordResultInput = z.object({
  criterionId: z.string(),
  testId: z.string().optional(),
  sampleId: z.string(),
  status: z.string(),
  author: Actor,
  confidence: z.number().min(0).max(1).optional(),
  comment: z.string().optional(),
  evidence: z.array(Evidence).optional(),
  inferredFrom: z.array(z.string()).optional(),
});
export type RecordResultInput = z.infer<typeof RecordResultInput>;

export const ScanInput = z.object({
  sampleId: z.string(),
  capture: Capture.omit({ id: true, sampleId: true }),
  /** Propositions de l'outil ; les preuves peuvent viser la capture avec `captureId: "$capture"`. */
  results: z.array(RecordResultInput).default([]),
});
export type ScanInput = z.input<typeof ScanInput>;

/**
 * Un passage de main est un dernier recours : l'agent doit dire ce qu'il a
 * essayé et ce qui l'arrête, et nommer l'outil manquant quand c'est un instrument.
 */
export const HandoffInput = Handoff.omit({ id: true, closed: true, createdAt: true })
  .partial({ evidence: true })
  .extend({
    blocker: Blocker,
    tried: z.array(Attempt).min(1, 'Dis ce que tu as essayé avant de passer la main (au moins un instrument)'),
  })
  .refine((h) => h.blocker !== 'instrument' || !!h.missingTool, {
    message: 'Un obstacle « instrument » doit nommer l’outil manquant (missingTool)',
    path: ['missingTool'],
  });
export type HandoffInput = z.input<typeof HandoffInput>;

export const ReviewInput = z.object({
  decision: z.enum(['validated', 'rejected']),
  by: Actor.refine((a) => a.origin === 'human', 'Seul un humain peut valider ou rejeter'),
  comment: z.string().optional(),
});
export type ReviewInput = z.infer<typeof ReviewInput>;

export const FindingInput = Finding.pick({
  title: true,
  description: true,
  impact: true,
  recommendation: true,
  severity: true,
  effort: true,
  criterionIds: true,
  testIds: true,
  sampleIds: true,
  evidence: true,
  author: true,
}).partial({ description: true, impact: true, recommendation: true, testIds: true, evidence: true });
export type FindingInput = z.input<typeof FindingInput>;

export const UpdateFindingInput = FindingInput.omit({ author: true })
  .partial()
  .extend({ state: Finding.shape.state.optional() });
export type UpdateFindingInput = z.input<typeof UpdateFindingInput>;
