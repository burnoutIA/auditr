import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AuditError, Evidence, Severity, type AuditService } from '@auditr/core';
import { listReferentials } from '@auditr/referentiels';
import { z } from 'zod';
import type { ScanJobs } from './scans.ts';
import type { InspectSessions } from './inspect.ts';
import { COLLECTORS } from '@auditr/scan';
import { criterionDetail, glossaryEntry, isReferentialId, searchCriteria } from './knowledge.ts';

const RefId = z.enum(['rgaa', 'wcag', 'raam', 'rgesn']);

const INSTRUCTIONS = `auditr : audits d'accessibilité (RGAA, WCAG, RAAM) et d'écoconception (RGESN). Tu travailles en duo avec un auditeur humain.

Règles
- Ce que tu enregistres est une PROPOSITION : elle ne compte qu'après validation humaine dans l'interface.
- Appuie chaque proposition sur des preuves (sélecteur, extrait, zone de capture, mesure) et donne une confiance honnête (0 à 1).
- Lis le texte officiel avant de statuer (get_criterion : tests, méthodologie, cas particuliers). N'invente ni critère ni test.
- Utilise les codes de statut du référentiel (get_criterion les liste), y compris « non applicable » quand le contenu visé est absent, preuve à l'appui.

Démarche : une passe par critère restant
1. start_scan : axe-core fait les vérifications mécaniques. Elles ne couvrent qu'une petite part du référentiel.
2. inspect_open sur la page, puis inspect_save_capture pour pouvoir citer des zones (captureId + box) dans tes preuves.
3. next_to_evaluate (avec ton nom d'agent). Pour chaque critère : get_criterion, puis demande-toi honnêtement
   « Puis-je tester ce critère avec mes instruments ? »
   - Oui : teste-le et propose_results.
   - En partie : propose ce que tu as établi, puis defer_to_human (coverage "partial") pour le reste.
   - Non : defer_to_human (coverage "none") avec la raison et ce que l'humain doit vérifier, concrètement.
   Quand tu passes la main, demande-toi aussi « Quel outil me permettrait de le tester si je l'avais ? » et décris-le dans missingTool.
4. Continue jusqu'à ce que next_to_evaluate soit vide.

Instruments (inspect_*) : la page réellement rendue, JavaScript exécuté (Angular, React…).
- inspect_collect : inventaires (images avec vignettes, liens, formulaires, titres, structure, tableaux, cadres, langues, médias), chacun avec ce que le navigateur expose aux technologies d'assistance (ax).
- inspect_accessibility_tree : l'arbre d'accessibilité calculé par le navigateur (rôles, noms, états), c'est-à-dire ce que reçoivent les lecteurs d'écran. À partir de lui et du code, prédis la restitution par NVDA, JAWS, VoiceOver et TalkBack, et signale les écarts connus entre lecteurs. Si la prédiction est incertaine (composant riche, région live, comportement propre à un lecteur), dis-le et passe la main.
- inspect_keyboard : ordre de tabulation, visibilité du focus, pièges.
- inspect_variant : 320 px, zoom 200 %, espacements du texte, sans feuilles de style.
- inspect_query, inspect_evaluate (JavaScript dans la page), inspect_act (cliquer, survoler, remplir…), inspect_screenshot.
Les instruments montrent ce que la page expose ; c'est toi qui juges, et l'humain qui valide.`;

function text(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

function notFound(message: string): never {
  throw new AuditError('not_found', message);
}

/** Exécute un outil et convertit les erreurs métier en réponses lisibles par l'agent. */
async function run(fn: () => Promise<unknown> | unknown) {
  try {
    return text(await fn());
  } catch (e) {
    if (e instanceof AuditError || e instanceof z.ZodError) return fail(e.message);
    throw e;
  }
}

/**
 * Serveur MCP. Il est volontairement limité : l'IA consulte, propose et
 * documente ; elle ne valide pas et ne supprime pas.
 */
export function buildMcpServer(service: AuditService, scans?: ScanJobs, inspect?: InspectSessions): McpServer {
  const server = new McpServer({ name: 'auditr', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  // ── Référentiels ───────────────────────────────────────────────────────

  server.registerTool(
    'list_referentials',
    { title: 'Lister les référentiels', description: 'Référentiels disponibles, versions et portée.', inputSchema: {} },
    () => run(() => listReferentials()),
  );

  server.registerTool(
    'get_criterion',
    {
      title: 'Lire un critère',
      description:
        "Texte officiel d'un critère : tests, méthodologie, cas particuliers, glossaire, correspondances WCAG et règles axe-core candidates, statuts autorisés.",
      inputSchema: { referential: RefId, criterionId: z.string().describe('ex. "1.1" (RGAA), "1.4.3" (WCAG)') },
    },
    ({ referential, criterionId }) =>
      run(() => criterionDetail(referential, criterionId) ?? notFound(`Critère ${referential} ${criterionId} introuvable`)),
  );

  server.registerTool(
    'search_criteria',
    {
      title: 'Chercher des critères',
      description: 'Recherche plein texte (insensible aux accents) dans les titres et tests.',
      inputSchema: { query: z.string().min(2), referential: RefId.optional(), limit: z.number().int().max(50).optional() },
    },
    ({ query, referential, limit }) => run(() => searchCriteria(referential, query, limit)),
  );

  server.registerTool(
    'get_glossary_term',
    {
      title: 'Définition du glossaire',
      description: 'Définition officielle d’un terme (les liens `glossary:<id>` des critères).',
      inputSchema: { referential: RefId, termId: z.string() },
    },
    ({ referential, termId }) =>
      run(() => (isReferentialId(referential) && glossaryEntry(referential, termId)) || notFound(`Terme introuvable : ${termId}`)),
  );

  // ── Audits ─────────────────────────────────────────────────────────────

  server.registerTool(
    'list_audits',
    { title: 'Lister les audits', description: 'Audits existants avec scores et propositions en attente.', inputSchema: {} },
    () => run(() => service.listAudits()),
  );

  server.registerTool(
    'get_audit',
    {
      title: "État d'un audit",
      description: "Échantillon, scores, propositions en attente et non-conformités d'un audit.",
      inputSchema: { auditId: z.string() },
    },
    ({ auditId }) =>
      run(async () => {
        const audit = await service.getAudit(auditId);
        const summary = await service.getSummary(auditId);
        return {
          ...summary,
          targetLevel: audit.targetLevel,
          sample: audit.sample,
          captures: audit.captures.map(({ id, sampleId, url, title, takenAt, toReview, metrics }) => ({
            id,
            sampleId,
            url,
            title,
            takenAt,
            toReview: toReview.length,
            requests: metrics.requests,
            transferBytes: metrics.transferBytes,
          })),
          findings: audit.findings.map(({ id, title, criterionIds, sampleIds, severity, review, state }) => ({
            id,
            title,
            criterionIds,
            sampleIds,
            severity,
            review: review.state,
            state,
          })),
        };
      }),
  );

  server.registerTool(
    'create_audit',
    {
      title: 'Créer un audit',
      description: "Crée un audit. Pour le RGESN, l'échantillon est le service entier (pas de pages).",
      inputSchema: {
        name: z.string(),
        referential: RefId,
        description: z.string().optional(),
        targetLevel: z.enum(['A', 'AA', 'AAA']).optional(),
        sample: z.array(z.object({ name: z.string(), url: z.string().optional() })).optional(),
      },
    },
    (input) => run(() => service.createAudit(input)),
  );

  server.registerTool(
    'add_sample_item',
    {
      title: "Ajouter à l'échantillon",
      description: "Ajoute une page (RGAA, WCAG) ou un écran (RAAM) à l'échantillon.",
      inputSchema: {
        auditId: z.string(),
        name: z.string(),
        url: z.string().optional(),
        platform: z.enum(['ios', 'android', 'web']).optional(),
        description: z.string().optional(),
      },
    },
    ({ auditId, ...item }) => run(() => service.addSample(auditId, item)),
  );

  server.registerTool(
    'next_to_evaluate',
    {
      title: 'Prochains points à évaluer',
      description:
        "Critères encore non évalués, dans l'ordre du référentiel. Avec `agent`, exclut ce que cet agent a déjà examiné (proposition en attente ou passage de main).",
      inputSchema: {
        auditId: z.string(),
        agent: z.string().optional().describe('Ton nom d’agent, ex. "claude"'),
        sampleId: z.string().optional(),
        limit: z.number().int().max(100).optional(),
      },
    },
    ({ auditId, agent, sampleId, limit }) => run(() => service.remaining(auditId, { agent, sampleId, limit: limit ?? 10 })),
  );

  server.registerTool(
    'get_audit_criterion',
    {
      title: "Critère dans l'audit",
      description: 'Statut effectif par élément et par test, historique des résultats et non-conformités liées.',
      inputSchema: { auditId: z.string(), criterionId: z.string() },
    },
    ({ auditId, criterionId }) => run(() => service.getCriterion(auditId, criterionId)),
  );

  server.registerTool(
    'propose_results',
    {
      title: 'Proposer des résultats',
      description:
        'Enregistre des propositions de statut (sur un critère ou un test). Elles restent « en attente » jusqu’à validation humaine. Le lot est refusé en entier si un élément est invalide.',
      inputSchema: {
        auditId: z.string(),
        agent: z.string().describe('Nom de l’agent, ex. "claude" ou "copilot"'),
        results: z
          .array(
            z.object({
              criterionId: z.string(),
              testId: z.string().optional(),
              sampleId: z.string(),
              status: z.string(),
              confidence: z.number().min(0).max(1),
              comment: z.string().optional(),
              evidence: z.array(Evidence).min(1, 'Au moins une preuve est requise'),
            }),
          )
          .min(1)
          .max(200),
      },
    },
    ({ auditId, agent, results }) =>
      run(async () => {
        const created = await service.recordResults(
          auditId,
          results.map((r) => ({ ...r, author: { origin: 'ai' as const, name: agent } })),
        );
        return { proposed: created.length, ids: created.map((r) => r.id) };
      }),
  );

  server.registerTool(
    'propose_finding',
    {
      title: 'Proposer une non-conformité',
      description:
        'Documente une non-conformité (constat, impact pour les personnes, recommandation) liée à des critères et des éléments de l’échantillon. Elle reste à valider.',
      inputSchema: {
        auditId: z.string(),
        agent: z.string(),
        title: z.string(),
        description: z.string(),
        impact: z.string(),
        recommendation: z.string(),
        severity: Severity.optional(),
        effort: z.enum(['low', 'medium', 'high']).optional(),
        criterionIds: z.array(z.string()).min(1),
        testIds: z.array(z.string()).optional(),
        sampleIds: z.array(z.string()).min(1),
        evidence: z.array(Evidence).optional(),
      },
    },
    ({ auditId, agent, ...finding }) =>
      run(() => service.addFinding(auditId, { ...finding, author: { origin: 'ai', name: agent } })),
  );

  // ── Scan automatique ───────────────────────────────────────────────────

  if (scans) {
    server.registerTool(
      'start_scan',
      {
        title: 'Lancer un scan',
        description:
          "Scanne les pages de l'échantillon (Playwright + axe-core) : capture, mesures et propositions de non-conformité. Tâche de fond ; suivre avec get_scan.",
        inputSchema: { auditId: z.string(), sampleIds: z.array(z.string()).optional() },
      },
      ({ auditId, sampleIds }) => run(() => scans.start(auditId, sampleIds)),
    );

    server.registerTool(
      'get_scan',
      { title: 'Avancement d’un scan', description: 'État et bilan par page d’un scan lancé avec start_scan.', inputSchema: { scanId: z.string() } },
      ({ scanId }) => run(() => scans.get(scanId)),
    );
  }

  server.registerTool(
    'defer_to_human',
    {
      title: 'Passer la main à un humain',
      description:
        "À utiliser quand tu ne peux pas tester un critère (coverage « none ») ou seulement en partie (« partial », après avoir proposé ce que tu as établi). Dis pourquoi, ce que l'humain doit vérifier concrètement et, si tu en vois un, l'outil qui te permettrait de le tester.",
      inputSchema: {
        auditId: z.string(),
        agent: z.string(),
        criterionId: z.string(),
        testId: z.string().optional(),
        sampleId: z.string().optional().describe('Absent : vaut pour tout l’échantillon'),
        coverage: z.enum(['none', 'partial']),
        reason: z.string().min(1),
        humanCheck: z.string().min(1),
        missingTool: z.object({ name: z.string().min(1), description: z.string().min(1) }).optional(),
        evidence: z.array(Evidence).optional(),
      },
    },
    ({ auditId, agent, ...h }) => run(() => service.addHandoff(auditId, { ...h, author: { origin: 'ai', name: agent } })),
  );

  server.registerTool(
    'list_missing_tools',
    {
      title: 'Outils manquants',
      description: "Outils que les agents ont dit leur manquer, tous audits confondus, du plus utile au moins utile (nombre de critères qu'ils débloqueraient).",
      inputSchema: {},
    },
    () => run(() => service.missingTools()),
  );

  server.registerTool(
    'get_capture',
    {
      title: 'Voir une capture',
      description:
        "Image d'une page capturée lors d'un scan, avec les mesures et les points qu'axe n'a pas su trancher. Les preuves des propositions donnent leur position (box) sur cette image.",
      inputSchema: { auditId: z.string(), captureId: z.string(), includeImage: z.boolean().optional().describe('défaut : true') },
    },
    async ({ auditId, captureId, includeImage }) => {
      try {
        const audit = await service.getAudit(auditId);
        const capture = audit.captures.find((c) => c.id === captureId) ?? notFound(`Capture introuvable : ${captureId}`);
        const meta = text(capture).content;
        if (includeImage === false || !capture.image) return { content: meta };
        const png = await service.getCaptureImage(auditId, captureId);
        return { content: [...meta, { type: 'image' as const, data: Buffer.from(png).toString('base64'), mimeType: 'image/png' }] };
      } catch (e) {
        if (e instanceof AuditError) return fail(e.message);
        throw e;
      }
    },
  );

  if (inspect) registerInspectTools(server, service, inspect);

  return server;
}

const png = (data: Uint8Array, mimeType = 'image/png') => ({ type: 'image' as const, data: Buffer.from(data).toString('base64'), mimeType });

async function guard(fn: () => Promise<{ content: any[] }>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AuditError || e instanceof z.ZodError) return fail(e.message);
    // Erreur du navigateur (sélecteur invalide, délai dépassé…) : l'agent peut corriger et réessayer.
    if (e instanceof Error) return fail(e.message.split('\n').slice(0, 3).join('\n'));
    throw e;
  }
}

function registerInspectTools(server: McpServer, service: AuditService, inspect: InspectSessions) {
  const sid = { sessionId: z.string() };

  server.registerTool(
    'inspect_open',
    {
      title: 'Ouvrir une page à inspecter',
      description: "Ouvre une page dans un vrai navigateur et la garde ouverte (15 min d'inactivité). Donne soit auditId + sampleId (l'URL de l'élément), soit une url.",
      inputSchema: {
        auditId: z.string().optional(),
        sampleId: z.string().optional(),
        url: z.string().optional(),
        width: z.number().int().min(240).max(2560).optional(),
        height: z.number().int().min(240).max(2000).optional(),
      },
    },
    ({ auditId, sampleId, url, width, height }) =>
      run(async () => {
        let target = url;
        if (!target && auditId && sampleId) {
          const audit = await service.getAudit(auditId);
          target = audit.sample.find((s) => s.id === sampleId)?.url ?? notFound(`Élément sans URL ou introuvable : ${sampleId}`);
        }
        if (!target) throw new AuditError('invalid', 'Donne une url, ou auditId + sampleId');
        return inspect.open(target, { auditId, sampleId, viewport: width && height ? { width, height } : undefined });
      }),
  );

  server.registerTool(
    'inspect_close',
    { title: 'Fermer une page inspectée', description: 'Libère la session.', inputSchema: sid },
    ({ sessionId }) => run(async () => (await inspect.close(sessionId), { closed: sessionId })),
  );

  server.registerTool(
    'inspect_goto',
    { title: 'Naviguer', description: 'Charge une autre URL dans la session.', inputSchema: { ...sid, url: z.string() } },
    ({ sessionId, url }) => guard(async () => text(await inspect.get(sessionId).session.goto(url))),
  );

  server.registerTool(
    'inspect_collect',
    {
      title: 'Inventaire de la page',
      description:
        "Relevé structuré d'un type de contenu sur la page rendue : page (titre, langue, doctype, documents…), images, headings, structure (régions, liens d'évitement, listes, tabindex), links, forms, tables, frames, media. Chaque élément porte sa position (box) et ce que reçoivent les technologies d'assistance (ax). Pour les images, withImages joint une vignette de chacune.",
      inputSchema: { ...sid, what: z.enum(COLLECTORS as [string, ...string[]]), withImages: z.boolean().optional() },
    },
    ({ sessionId, what, withImages }) =>
      guard(async () => {
        const { session } = inspect.get(sessionId);
        const data = (await session.collect(what as never)) as any;
        const content: any[] = text(data).content;
        if (what === 'images' && withImages) {
          const crops = await session.crops(data.map((d: any) => d.box));
          crops.forEach((c, k) => {
            if (c?.length) content.push({ type: 'text', text: `Vignette de l'image n° ${k + 1} (${data[k].selector})` }, png(c, 'image/jpeg'));
          });
        }
        return { content };
      }),
  );

  server.registerTool(
    'inspect_accessibility_tree',
    {
      title: "Arbre d'accessibilité",
      description:
        "Arbre d'accessibilité calculé par Chromium, dans l'ordre de lecture : rôle, nom accessible, description, valeur, états (level, checked, expanded, required, invalid…) et position de chaque nœud exposé. C'est ce que le navigateur transmet aux lecteurs d'écran ; à toi de prédire l'annonce de NVDA, JAWS, VoiceOver ou TalkBack, et leurs écarts.",
      inputSchema: {
        ...sid,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(800).optional(),
        textNodes: z.boolean().optional().describe('false : seulement les nœuds porteurs de rôle (plus compact)'),
      },
    },
    ({ sessionId, offset, limit, textNodes }) => guard(async () => text(await inspect.get(sessionId).session.accessibilityTree({ offset, limit, textNodes }))),
  );

  server.registerTool(
    'inspect_keyboard',
    {
      title: 'Parcours clavier',
      description:
        "Appuie sur Tab de proche en proche : ordre de tabulation, nom de chaque élément, focus visible ou non (la zone change-t-elle à l'écran ?), retours en arrière, pièges. withCrops joint l'image de chaque élément focalisé.",
      inputSchema: { ...sid, max: z.number().int().min(1).max(200).optional(), withCrops: z.boolean().optional() },
    },
    ({ sessionId, max, withCrops }) =>
      guard(async () => {
        const { steps, ended, focusLost, crops } = await inspect.get(sessionId).session.keyboard({ max, withCrops });
        const content: any[] = text({ ended, focusLost, steps }).content;
        crops.forEach((c, k) => c && content.push({ type: 'text', text: `Focus n° ${k + 1}` }, png(c)));
        return { content };
      }),
  );

  server.registerTool(
    'inspect_variant',
    {
      title: 'Page dans une condition d’usage',
      description:
        "reflow-320 (320 px de large), zoom-200, text-spacing (espacements WCAG 1.4.12), no-css (feuilles de style désactivées, texte linéarisé). Renvoie ce qui casse et une capture ; la page est remise en état ensuite.",
      inputSchema: { ...sid, variant: z.enum(['reflow-320', 'zoom-200', 'text-spacing', 'no-css']) },
    },
    ({ sessionId, variant }) =>
      guard(async () => {
        const { report, screenshot } = await inspect.get(sessionId).session.variant(variant);
        return { content: [...text(report).content, png(screenshot)] };
      }),
  );

  server.registerTool(
    'inspect_query',
    {
      title: 'Examiner des éléments',
      description: 'Code rendu, styles calculés, position et nœud d’accessibilité des éléments qui correspondent au sélecteur CSS.',
      inputSchema: { ...sid, selector: z.string(), limit: z.number().int().min(1).max(50).optional() },
    },
    ({ sessionId, selector, limit }) => guard(async () => text(await inspect.get(sessionId).session.query(selector, limit))),
  );

  server.registerTool(
    'inspect_evaluate',
    {
      title: 'Exécuter du JavaScript dans la page',
      description: "Comme la console du navigateur. Le code est le corps d'une fonction asynchrone : utilise return pour renvoyer une valeur (sérialisable en JSON).",
      inputSchema: { ...sid, code: z.string().min(1) },
    },
    ({ sessionId, code }) => guard(async () => text(await inspect.get(sessionId).session.evaluate(code))),
  );

  server.registerTool(
    'inspect_act',
    {
      title: 'Agir sur la page',
      description:
        "Pour atteindre un état à tester : click, hover, focus, fill (value), select (value), check, press (value = touche, ex. Escape, Enter, ArrowDown), scroll. Renvoie l'URL, le titre et l'élément focalisé après l'action.",
      inputSchema: {
        ...sid,
        action: z.enum(['click', 'hover', 'focus', 'fill', 'press', 'select', 'check', 'scroll']),
        selector: z.string().optional(),
        value: z.string().optional(),
      },
    },
    ({ sessionId, ...a }) => guard(async () => text(await inspect.get(sessionId).session.act(a))),
  );

  server.registerTool(
    'inspect_screenshot',
    {
      title: 'Capture d’écran',
      description: 'La fenêtre visible, la page entière (fullPage) ou un élément (selector).',
      inputSchema: { ...sid, selector: z.string().optional(), fullPage: z.boolean().optional() },
    },
    ({ sessionId, selector, fullPage }) => guard(async () => ({ content: [png(await inspect.get(sessionId).session.screenshot({ selector, fullPage }))] })),
  );

  server.registerTool(
    'inspect_save_capture',
    {
      title: 'Enregistrer la capture dans l’audit',
      description:
        "Enregistre la page dans son état actuel comme capture de l'audit. Cite ensuite des zones en preuve : evidence { kind: 'selector', value, captureId, box }. Les box des inventaires sont dans le repère de cette capture.",
      inputSchema: { ...sid, auditId: z.string().optional(), sampleId: z.string().optional() },
    },
    ({ sessionId, auditId, sampleId }) =>
      run(async () => {
        const entry = inspect.get(sessionId);
        const a = auditId ?? entry.auditId;
        const s = sampleId ?? entry.sampleId;
        if (!a || !s) throw new AuditError('invalid', 'Indique auditId et sampleId (ou ouvre la session depuis un élément de l’échantillon)');
        const c = await entry.session.capture();
        const saved = await service.recordScan(
          a,
          {
            sampleId: s,
            capture: { url: c.url, finalUrl: c.url, title: c.title, viewport: c.viewport, size: c.size, tool: { origin: 'tool', name: 'auditr-inspect' }, takenAt: new Date().toISOString() },
          },
          c.png,
        );
        return { captureId: saved.capture.id, size: c.size };
      }),
  );
}
