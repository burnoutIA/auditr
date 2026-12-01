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
  /** Tirée au hasard (RGAA : au moins 10 % de l'échantillon ; WCAG-EM : échantillon aléatoire, étape 3.e). */
  'random',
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

/**
 * Écran mesuré d'un service (RGESN). Le RGESN se juge à l'échelle du service :
 * un écran ne porte pas de résultat, il fournit des mesures et des preuves
 * (poids, requêtes, polices… « par écran »).
 */
export const Screen = z.object({
  id: z.string(),
  name: z.string().min(1),
  url: z.string(),
  description: z.string().optional(),
});
export type Screen = z.infer<typeof Screen>;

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
  /** Écrans mesurés, pour l'élément « service » (RGESN). */
  screens: z.array(Screen).default([]),
  /**
   * Page figée : archive HAR de la page (fichier `.har` du dossier des pièces de
   * l'audit). Scan et inspection rejouent alors toutes les archives de l'audit,
   * sans réseau : la page reste la même d'un passage à l'autre.
   */
  archive: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}\.har$/, 'Archive : un nom de fichier .har, sans chemin').optional(),
});
export type SampleItem = z.infer<typeof SampleItem>;

/**
 * Comment une proposition d'IA a suivi la méthodologie officielle d'un test : ce qu'elle a
 * cherché (l'étape « Retrouver dans le document… », restrictions comprises), combien
 * d'éléments visés elle a trouvés, combien ne remplissent pas les conditions. Le statut du
 * test s'en déduit (voir `checkStatus` dans service.ts) : la proposition ne peut pas le contredire.
 */
export const TestCheck = z.object({
  testId: z.string(),
  /** Ce que la méthodologie dit de retrouver, tel que cherché sur la page (« images décoratives dépourvues de légende, élément <img> »). */
  searched: z.string().min(3, 'Dis ce que tu as cherché, selon la méthodologie du test'),
  /** Éléments visés trouvés sur la page ; 1 quand le test vise la page elle-même (titre de page, langue par défaut…). */
  found: z.number().int().min(0),
  /** Parmi eux, ceux qui ne remplissent pas les conditions du test. */
  failing: z.number().int().min(0).default(0),
  /** Cas particulier du critère qui rend le test non applicable malgré des éléments trouvés, cité. */
  particularCase: z.string().min(3).optional(),
});
export type TestCheck = z.infer<typeof TestCheck>;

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
  /** Méthodologie suivie, test par test (obligatoire pour une proposition d'IA sur un critère qui a des tests). */
  checks: z.array(TestCheck).default([]),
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

/**
 * Question au commanditaire : ce que ni la page ni une source publique ne
 * disent (stratégie, hébergement, contrats, données, algorithmes). L'agent la
 * pose en langage simple ; un humain y répond (l'auditeur, ou le commanditaire
 * par son intermédiaire) ; l'agent propose ensuite un résultat en citant la réponse.
 */
export const Question = z.object({
  id: z.string(),
  /** Critères que la réponse aide à juger (une question sur l'hébergeur sert à 8.1 à 8.7). */
  criterionIds: z.array(z.string()).min(1),
  /** La question, compréhensible par le commanditaire, sans jargon du référentiel. */
  question: z.string().min(1),
  /** Ce qui serait une preuve acceptable (document, lien, chiffre). */
  expected: z.string().optional(),
  /** Ce que l'agent a déjà trouvé ou essayé (sources publiques). */
  context: z.string().optional(),
  author: Actor,
  answer: z
    .object({
      text: z.string().min(1),
      /** Documents ou liens fournis à l'appui. */
      sources: z.array(z.string()).default([]),
      /** Qui a répondu, pour le commanditaire (« DSI, Mme X ») ; l'humain qui saisit signe dans `by`. */
      respondent: z.string().optional(),
      by: Actor,
      at: z.iso.datetime(),
    })
    .optional(),
  createdAt: z.iso.datetime(),
});
export type Question = z.infer<typeof Question>;

const Bytes = z.number().min(0);
const CacheLevel = z.enum(['long', 'short', 'revalidate', 'none']);

/**
 * Inventaire de sobriété d'un écran (RGESN), relevé par le scan : des faits,
 * sans jugement. Les listes sont tronquées aux éléments les plus lourds.
 */
export const Sobriety = z.object({
  /** Domaine enregistrable de la page (estimé sans la liste publique des suffixes). */
  site: z.string(),
  hosts: z.array(
    z.object({
      host: z.string(),
      party: z.enum(['first', 'third']),
      requests: z.number(),
      bytes: Bytes,
      types: z.array(z.string()),
      /** Protocoles des réponses (h2, h3, http/1.1). */
      protocols: z.array(z.string()).default([]),
    }),
  ),
  /** Ressources statiques par durée de cache lue dans les en-têtes. */
  cache: z.record(CacheLevel, z.number()),
  notCached: z.array(z.object({ url: z.string(), type: z.string(), bytes: Bytes, cache: CacheLevel, cacheControl: z.string().optional() })),
  uncompressed: z.array(z.object({ url: z.string(), type: z.string(), mime: z.string().optional(), bytes: Bytes })),
  staticHosts: z.array(z.string()),
  heaviest: z.array(z.object({ url: z.string(), type: z.string(), party: z.enum(['first', 'third']), bytes: Bytes })),
  errors: z.array(z.object({ url: z.string(), type: z.string(), status: z.number() })),
  /** Code chargé et part jamais exécutée (JS) ou appliquée (CSS) pendant la mesure, en caractères. */
  coverage: z.object({
    js: z.object({ total: z.number(), unused: z.number() }),
    css: z.object({ total: z.number(), unused: z.number() }),
    files: z.array(z.object({ url: z.string(), kind: z.enum(['js', 'css']), total: z.number(), unused: z.number() })),
  }),
  images: z.object({
    total: z.number(),
    /** Images SVG (fichier ou en ligne). */
    vector: z.number(),
    /** Images avec srcset ou dans <picture>. */
    responsive: z.number(),
    /** Images dont la définition d'origine dépasse nettement l'affichage (× densité de pixels). */
    oversized: z.array(
      z.object({
        src: z.string(),
        selector: z.string(),
        box: Box.optional(),
        natural: z.tuple([z.number(), z.number()]),
        rendered: z.tuple([z.number(), z.number()]),
        bytes: Bytes.optional(),
      }),
    ),
    /** Formats, d'après le type MIME reçu. */
    formats: z.record(z.string(), z.number()),
  }),
  fonts: z.object({
    families: z.array(z.string()),
    /** Variantes chargées : famille + graisse + style. */
    variants: z.number(),
    files: z.number(),
    bytes: Bytes,
  }),
  media: z.array(
    z.object({
      selector: z.string(),
      tag: z.string(),
      src: z.string().optional(),
      autoplay: z.boolean().optional(),
      muted: z.boolean().optional(),
      loop: z.boolean().optional(),
      paused: z.boolean().optional(),
      box: Box.optional(),
    }),
  ),
  runningAnimations: z.number().optional(),
  iframes: z.array(z.object({ src: z.string().optional(), host: z.string().optional(), loading: z.string().optional() })),
  /** Défilement jusqu'en bas, plusieurs fois : la page s'allonge-t-elle en chargeant ? */
  scroll: z.object({
    heights: z.array(z.number()),
    steps: z.array(z.object({ requests: z.number(), bytes: Bytes })),
    keepsGrowing: z.boolean(),
  }),
  /** Appels aux capteurs et permissions (géolocalisation, notifications, caméra…) pendant la mesure. */
  sensors: z.array(z.object({ api: z.string(), detail: z.string().optional(), atMs: z.number() })),
  serviceWorker: z.boolean(),
});
export type Sobriety = z.infer<typeof Sobriety>;

/** Capture d'un élément de l'échantillon par un outil (image + mesures). */
export const Capture = z.object({
  id: z.string(),
  sampleId: z.string(),
  /** Écran mesuré du service (RGESN), si la capture en vient. */
  screenId: z.string().optional(),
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
  /** Inventaire de sobriété (scan RGESN). */
  sobriety: Sobriety.optional(),
  /** Éléments masqués le temps de la capture (bandeau cookies…) ; ils restent audités dans la page. */
  hiddenOverlays: z.array(z.string()).default([]),
  /** Limites de l'analyse automatique à signaler (ex. contenu des cadres non audité par axe). */
  limits: z.array(z.string()).default([]),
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
  /** RGESN : nom du responsable de l'évaluation. */
  evaluationLead: z.string().optional(),
  /** RGESN : score d'avancement visé (0 à 1) et échéance (AAAA-MM-JJ). */
  targetScore: z.number().min(0).max(1).optional(),
  targetDate: z.string().optional(),
  /** RGESN : rythme des revues et audits (« 12 mois »). */
  reviewEvery: z.string().optional(),
  /** WCAG-EM 1.a : périmètre évalué (ce qui est inclus ou exclu du site). */
  scopeDescription: z.string().optional(),
  /** WCAG-EM 2.b et 2.c : fonctionnalités essentielles, variété des types de pages. */
  essentialFunctionality: z.string().optional(),
  pageTypeVariety: z.string().optional(),
  /** WCAG-EM 5 : synthèse de l'évaluation, rédigée par l'auditeur. */
  summary: z.string().optional(),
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
  questions: z.array(Question).default([]),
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

export const AddSampleInput = SampleItem.omit({ id: true, kind: true, screens: true });

export const AddScreenInput = Screen.omit({ id: true });
export type AddScreenInput = z.infer<typeof AddScreenInput>;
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
  /**
   * Pages ou écrans de l'échantillon. Pour un référentiel à portée « service »
   * (RGESN), un élément unique est créé et ces entrées deviennent ses écrans mesurés.
   */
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
  checks: z.array(TestCheck).optional(),
});
export type RecordResultInput = z.infer<typeof RecordResultInput>;

export const ScanInput = z.object({
  sampleId: z.string(),
  screenId: z.string().optional(),
  capture: Capture.omit({ id: true, sampleId: true, screenId: true }),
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

export const AskInput = Question.pick({ criterionIds: true, question: true, expected: true, context: true, author: true });
export type AskInput = z.input<typeof AskInput>;

export const AnswerInput = z.object({
  text: z.string().min(1),
  sources: z.array(z.string()).optional(),
  respondent: z.string().optional(),
  by: Actor.refine((a) => a.origin === 'human', 'Seul un humain enregistre une réponse du commanditaire'),
});
export type AnswerInput = z.input<typeof AnswerInput>;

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
