import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  AddSampleInput,
  AddScreenInput,
  AnswerInput,
  AuditError,
  CreateAuditInput,
  DeclarationInfo,
  CorrectInput,
  EXPECTED_PAGE_TYPES,
  PageType,
  FindingInput,
  RecordResultInput,
  ReviewInput,
  UpdateFindingInput,
  type AuditEvent,
  type AuditService,
  type WcagDeliverables,
} from '@auditr/core';
import { getCrosswalk, linksFrom, linksTo, listReferentials } from '@auditr/referentiels';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { criterionDetail, glossaryEntry, isReferentialId, referentialOverview, searchCriteria } from './knowledge.ts';
import { buildMcpServer } from './mcp.ts';
import { ScanJobs } from './scans.ts';
import { InspectSessions } from './inspect.ts';

export interface AppOptions {
  service: AuditService;
  /** Abonnement aux changements (fourni par `createEventBus`). */
  events?: EventBus;
  /** Hôtes autorisés (protection contre le DNS rebinding). Vide = pas de contrôle. */
  allowedHosts?: string[];
  /** Scans en tâche de fond. Par défaut : Playwright + axe-core. */
  scans?: ScanJobs;
  /** Sessions d'inspection pilotées par l'agent (MCP). */
  inspect?: InspectSessions;
}

export interface EventBus {
  publish(e: AuditEvent): void;
  subscribe(fn: (e: AuditEvent) => void): () => void;
}

export function createEventBus(): EventBus {
  const listeners = new Set<(e: AuditEvent) => void>();
  return {
    publish: (e) => listeners.forEach((fn) => fn(e)),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const PatchAudit = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  targetLevel: z.enum(['A', 'AA', 'AAA']).optional(),
  criteriaSubset: z.array(z.string()).optional(),
  declaration: DeclarationInfo.optional(),
  absentPageTypes: z.array(PageType).optional(),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let json: unknown;
  try {
    json = await c.req.json();
  } catch {
    throw new AuditError('invalid', 'Corps JSON invalide');
  }
  return schema.parse(json);
}

function refParam(c: Context) {
  const id = c.req.param('ref')!;
  if (!isReferentialId(id)) throw new AuditError('not_found', `Référentiel inconnu : ${id}`);
  return id;
}

export function createApp({ service, events, allowedHosts = [], scans = new ScanJobs(service), inspect = new InspectSessions() }: AppOptions): Hono {
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof AuditError) {
      const status = err.code === 'not_found' ? 404 : err.code === 'conflict' ? 409 : 400;
      return c.json({ error: err.code, message: err.message }, status);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: 'invalid', message: 'Données invalides', issues: err.issues }, 400);
    }
    console.error(err);
    return c.json({ error: 'internal', message: 'Erreur interne' }, 500);
  });

  if (allowedHosts.length) {
    app.use('*', async (c, next) => {
      const host = new URL(c.req.url).hostname;
      if (!allowedHosts.includes(host)) return c.json({ error: 'forbidden', message: `Hôte non autorisé : ${host}` }, 403);
      await next();
    });
  }

  /**
   * Protection contre les requêtes forgées depuis une autre page du navigateur
   * (CSRF). Une page web peut envoyer à 127.0.0.1 un POST « simple » sans
   * requête de contrôle préalable ; elle ne lit pas la réponse, mais l'effet a
   * lieu. On exige donc, pour tout ce qui modifie :
   * - un corps JSON déclaré (Content-Type: application/json), qu'un formulaire
   *   ou un fetch no-cors ne peut pas envoyer sans contrôle préalable ;
   * - une origine absente (outil, agent, curl) ou locale.
   */
  app.use('*', async (c, next) => {
    const method = c.req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith('/api/') && path !== '/mcp') return next();
    const origin = c.req.header('origin');
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).hostname;
      } catch {
        // origine illisible : refusée ci-dessous
      }
      const local = allowedHosts.length ? allowedHosts.includes(host) : ['127.0.0.1', 'localhost'].includes(host);
      if (!local) return c.json({ error: 'forbidden', message: `Origine non autorisée : ${origin}` }, 403);
    }
    const type = c.req.header('content-type') ?? '';
    const hasBody = method === 'POST' || method === 'PATCH' || method === 'PUT';
    if (hasBody && !type.toLowerCase().startsWith('application/json')) {
      return c.json({ error: 'invalid', message: 'Corps attendu en JSON (Content-Type: application/json)' }, 415);
    }
    return next();
  });

  app.get('/api/health', (c) => c.json({ ok: true }));
  // Pages que la méthode RGAA demande d'inclure dans l'échantillon quand elles existent.
  app.get('/api/sample-guide', (c) => c.json({ expected: EXPECTED_PAGE_TYPES, types: PageType.options }));

  // ── Référentiels ───────────────────────────────────────────────────────
  app.get('/api/referentials', (c) => c.json(listReferentials()));
  app.get('/api/referentials/:ref', (c) => c.json(referentialOverview(refParam(c))));
  app.get('/api/referentials/:ref/criteria/:criterionId', (c) => {
    const detail = criterionDetail(refParam(c), c.req.param('criterionId'));
    if (!detail) throw new AuditError('not_found', 'Critère introuvable');
    return c.json(detail);
  });
  app.get('/api/referentials/:ref/glossary/:termId', (c) => {
    const entry = glossaryEntry(refParam(c), c.req.param('termId'));
    if (!entry) throw new AuditError('not_found', 'Terme introuvable');
    return c.json(entry);
  });
  app.get('/api/search', (c) => {
    const q = c.req.query('q') ?? '';
    const ref = c.req.query('referential');
    if (ref && !isReferentialId(ref)) throw new AuditError('not_found', `Référentiel inconnu : ${ref}`);
    return c.json(searchCriteria(ref as never, q, Number(c.req.query('limit') ?? 20)));
  });
  app.get('/api/crosswalk', (c) => {
    const from = c.req.query('from');
    const to = c.req.query('to');
    if (from) return c.json(linksFrom(from));
    if (to) return c.json(linksTo(to));
    const { edges, ...meta } = getCrosswalk();
    return c.json({ ...meta, edges: edges.length });
  });

  // ── Audits ─────────────────────────────────────────────────────────────
  app.get('/api/audits', async (c) => c.json(await service.listAudits()));
  app.post('/api/audits', async (c) => c.json(await service.createAudit(await body(c, CreateAuditInput)), 201));
  app.get('/api/audits/:id', async (c) => c.json(await service.getAudit(c.req.param('id'))));
  app.patch('/api/audits/:id', async (c) => c.json(await service.updateAudit(c.req.param('id'), await body(c, PatchAudit))));
  // Contre-audit : même échantillon, mêmes informations de déclaration, évolution dans les livrables.
  app.post('/api/audits/:id/counter-audit', async (c) => {
    const { name } = await body(c, z.object({ name: z.string().optional() }));
    return c.json(await service.createCounterAudit(c.req.param('id'), name), 201);
  });
  app.delete('/api/audits/:id', async (c) => {
    await service.deleteAudit(c.req.param('id'));
    return c.body(null, 204);
  });
  app.get('/api/audits/:id/summary', async (c) => c.json(await service.getSummary(c.req.param('id'))));
  app.get('/api/audits/:id/board', async (c) => c.json(await service.getBoard(c.req.param('id'))));
  // Livrables d'un audit finalisé (409 sinon, avec ce qui manque).
  app.get('/api/audits/:id/deliverables', async (c) => c.json(await service.getDeliverables(c.req.param('id'))));
  app.get('/api/audits/:id/deliverables/grille.ods', async (c) => {
    const id = c.req.param('id');
    const data = await service.getGrid(id);
    return c.body(data as Uint8Array<ArrayBuffer>, 200, {
      'content-type': 'application/vnd.oasis.opendocument.spreadsheet',
      'content-disposition': `attachment; filename="grille-audit-rgaa-${id}.ods"`,
    });
  });
  app.get('/api/audits/:id/deliverables/declaration-ecoconception.xlsx', async (c) => {
    const id = c.req.param('id');
    const data = await service.getRgesnTool(id);
    return c.body(data as Uint8Array<ArrayBuffer>, 200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="declaration-ecoconception-${id}.xlsx"`,
    });
  });
  app.get('/api/audits/:id/deliverables/evaluation-wcag-em.json', async (c) => {
    const id = c.req.param('id');
    const d = await service.getDeliverables(id);
    if (d.scores.method !== 'wcag-em') throw new AuditError('invalid', 'L’évaluation WCAG-EM ne concerne que les audits WCAG');
    return c.body(JSON.stringify((d as WcagDeliverables).evaluation, null, 2), 200, {
      'content-type': 'application/ld+json; charset=utf-8',
      'content-disposition': `attachment; filename="evaluation-wcag-em-${id}.json"`,
    });
  });
  app.get('/api/audits/:id/deliverables/:doc{(rapport|declaration)\\.md}', async (c) => {
    const id = c.req.param('id');
    const d = await service.getDeliverables(id);
    const doc = c.req.param('doc').replace(/\.md$/, '');
    if (!('declaration' in d) && doc === 'declaration') throw new AuditError('not_found', 'Pas de déclaration pour un audit WCAG : WCAG-EM produit un rapport et, si le site est conforme, une déclaration d’évaluation incluse dans le rapport');
    const declarationName = d.scores.method === 'rgesn' ? 'declaration-ecoconception' : 'declaration-accessibilite';
    return c.body(doc === 'rapport' || !('declaration' in d) ? d.report : d.declaration, 200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="${doc === 'rapport' ? 'rapport-audit' : declarationName}-${id}.md"`,
    });
  });
  app.get('/api/audits/:id/remaining', async (c) =>
    c.json(
      await service.remaining(c.req.param('id'), {
        sampleId: c.req.query('sampleId'),
        limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
      }),
    ),
  );
  app.get('/api/audits/:id/criteria/:criterionId', async (c) =>
    c.json(await service.getCriterion(c.req.param('id'), c.req.param('criterionId'))),
  );

  // Échantillon
  app.post('/api/audits/:id/sample', async (c) =>
    c.json(await service.addSample(c.req.param('id'), await body(c, AddSampleInput)), 201),
  );
  app.patch('/api/audits/:id/sample/:sampleId', async (c) =>
    c.json(await service.updateSample(c.req.param('id'), c.req.param('sampleId'), await body(c, AddSampleInput.partial()))),
  );
  app.delete('/api/audits/:id/sample/:sampleId', async (c) => {
    await service.removeSample(c.req.param('id'), c.req.param('sampleId'));
    return c.body(null, 204);
  });

  // Écrans mesurés du service (RGESN)
  app.post('/api/audits/:id/screens', async (c) =>
    c.json(await service.addScreen(c.req.param('id'), await body(c, AddScreenInput)), 201),
  );
  app.patch('/api/audits/:id/screens/:screenId', async (c) =>
    c.json(await service.updateScreen(c.req.param('id'), c.req.param('screenId'), await body(c, AddScreenInput.partial()))),
  );
  app.delete('/api/audits/:id/screens/:screenId', async (c) => {
    await service.removeScreen(c.req.param('id'), c.req.param('screenId'));
    return c.body(null, 204);
  });

  // Questions au commanditaire
  const AskBody = z.object({
    criterionIds: z.array(z.string()).min(1),
    question: z.string().min(1),
    expected: z.string().optional(),
    context: z.string().optional(),
    author: z.object({ origin: z.enum(['human', 'ai']), name: z.string().min(1) }),
  });
  app.post('/api/audits/:id/questions', async (c) => {
    const [q] = await service.askQuestions(c.req.param('id'), [await body(c, AskBody)]);
    return c.json(q, 201);
  });
  app.post('/api/audits/:id/questions/:questionId/answer', async (c) =>
    c.json(await service.answerQuestion(c.req.param('id'), c.req.param('questionId'), await body(c, AnswerInput))),
  );
  app.delete('/api/audits/:id/questions/:questionId', async (c) => {
    await service.removeQuestion(c.req.param('id'), c.req.param('questionId'));
    return c.body(null, 204);
  });
  app.get('/api/audits/:id/questionnaire.md', async (c) => {
    const md = await service.getQuestionnaire(c.req.param('id'));
    return c.body(md, 200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="questionnaire-${c.req.param('id')}.md"` });
  });

  // Résultats : un objet ou un tableau
  app.post('/api/audits/:id/results', async (c) => {
    const input = await body(c, z.union([RecordResultInput, z.array(RecordResultInput).min(1)]));
    const created = await service.recordResults(c.req.param('id'), Array.isArray(input) ? input : [input]);
    return c.json(Array.isArray(input) ? created : created[0], 201);
  });
  // Corriger une proposition : autre statut, mêmes preuves, signé par l'humain.
  app.post('/api/audits/:id/results/:resultId/correct', async (c) =>
    c.json(await service.correctResult(c.req.param('id'), c.req.param('resultId'), await body(c, CorrectInput)), 201),
  );
  // Revue par lot (« tout valider »), en une seule écriture.
  app.post('/api/audits/:id/results/review', async (c) => {
    const { ids, ...review } = await body(c, ReviewInput.extend({ ids: z.array(z.string()).min(1).max(1000) }));
    return c.json(await service.reviewResults(c.req.param('id'), ids, review));
  });
  app.post('/api/audits/:id/results/:resultId/review', async (c) =>
    c.json(await service.reviewResult(c.req.param('id'), c.req.param('resultId'), await body(c, ReviewInput))),
  );

  // Non-conformités
  app.post('/api/audits/:id/findings', async (c) =>
    c.json(await service.addFinding(c.req.param('id'), await body(c, FindingInput)), 201),
  );
  app.patch('/api/audits/:id/findings/:findingId', async (c) =>
    c.json(await service.updateFinding(c.req.param('id'), c.req.param('findingId'), await body(c, UpdateFindingInput))),
  );
  app.post('/api/audits/:id/findings/:findingId/review', async (c) =>
    c.json(await service.reviewFinding(c.req.param('id'), c.req.param('findingId'), await body(c, ReviewInput))),
  );
  app.delete('/api/audits/:id/findings/:findingId', async (c) => {
    await service.removeFinding(c.req.param('id'), c.req.param('findingId'));
    return c.body(null, 204);
  });

  // Passages de main de l'agent, et outils qui lui manquent
  app.post('/api/audits/:id/handoffs/:handoffId/close', async (c) => {
    const { by } = await body(c, z.object({ by: z.object({ origin: z.literal('human'), name: z.string().min(1) }) }));
    return c.json(await service.closeHandoff(c.req.param('id'), c.req.param('handoffId'), by));
  });
  app.get('/api/missing-tools', async (c) => c.json(await service.missingTools()));

  // Scans et captures
  const StartScan = z.object({ sampleIds: z.array(z.string()).optional(), screenIds: z.array(z.string()).optional() });
  app.post('/api/audits/:id/scans', async (c) => {
    const raw = await c.req.text();
    const input = raw.trim() ? StartScan.parse(JSON.parse(raw)) : {};
    return c.json(await scans.start(c.req.param('id'), input.sampleIds, input.screenIds), 202);
  });
  app.get('/api/audits/:id/scans', (c) => c.json(scans.list(c.req.param('id'))));
  app.get('/api/scans/:jobId', (c) => c.json(scans.get(c.req.param('jobId'))));
  app.get('/api/audits/:id/captures/:captureId/image', async (c) => {
    const data = await service.getCaptureImage(c.req.param('id'), c.req.param('captureId'));
    // Une capture ne change jamais : son identifiant est neuf à chaque scan.
    return c.body(data as Uint8Array<ArrayBuffer>, 200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable' });
  });

  // ── Temps réel : l'UI se met à jour quand l'IA propose ─────────────────
  app.get('/api/events', (c) => {
    if (!events) throw new AuditError('not_found', 'Flux indisponible');
    const only = c.req.query('auditId');
    return streamSSE(c, async (stream) => {
      const unsubscribe = events.subscribe((e) => {
        if (!only || e.auditId === only) void stream.writeSSE({ event: e.type, data: JSON.stringify(e) });
      });
      stream.onAbort(unsubscribe);
      while (!stream.aborted) {
        await stream.writeSSE({ event: 'ping', data: '' });
        await stream.sleep(25_000);
      }
      unsubscribe();
    });
  });

  // ── MCP (Streamable HTTP, sans session) ────────────────────────────────
  app.all('/mcp', async (c) => {
    const server = buildMcpServer(service, scans, inspect);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    const res = await transport.handleRequest(c.req.raw);
    // En mode sans session, chaque requête a son serveur : on libère après la réponse.
    void transport.close();
    void server.close();
    return res;
  });

  return app;
}
