import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AuditService, MemoryStore, type Audit, type AuditEvent } from '@auditr/core';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeSharedBrowser } from '@auditr/scan';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, createEventBus, InspectSessions, ScanJobs, type ScanRunner } from '../src/index.ts';
import { withMethods } from '../../core/test/method.ts';

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const axe = { origin: 'tool' as const, name: 'axe-core', version: '4.14.1' };

/** Remplace Playwright : enregistre une capture et une proposition par page. */
const fakeRunner: ScanRunner = async (service, auditId, opts) => {
  const reports = [];
  for (const sampleId of opts.sampleIds ?? []) {
    const saved = await service.recordScan(
      auditId,
      {
        sampleId,
        capture: { url: 'https://example.org/', viewport: { width: 1280, height: 800 }, tool: axe, metrics: { requests: 3 }, takenAt: new Date().toISOString() },
        results: [
          {
            criterionId: '1.1',
            testId: '1.1.1',
            sampleId,
            status: 'NC',
            author: axe,
            confidence: 0.75,
            evidence: [{ kind: 'selector', value: '#logo', captureId: '$capture', box: { x: 0, y: 0, width: 160, height: 40 } }],
          },
        ],
      },
      PNG,
    );
    const item = { sampleId, name: 'x', url: 'https://example.org/', ok: true, captureId: saved.capture.id, proposed: 1 };
    reports.push(item);
    opts.onProgress?.(item, reports.length, opts.sampleIds!.length);
  }
  return reports;
};

const alice = { origin: 'human', name: 'Alice' };

let app: ReturnType<typeof createApp>;
const inspect = new InspectSessions();
afterAll(async () => {
  await inspect.closeAll();
  await closeSharedBrowser();
});
let events: AuditEvent[];

beforeEach(() => {
  const bus = createEventBus();
  events = [];
  bus.subscribe((e) => events.push(e));
  const service = withMethods(new AuditService(new MemoryStore(), { onChange: bus.publish }));
  app = createApp({ service, events: bus, scans: new ScanJobs(service, fakeRunner), inspect });
});

const json = (method: string, body?: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function createRgaa(): Promise<Audit> {
  const res = await app.request('/api/audits', json('POST', { name: 'Mairie', referential: 'rgaa', sample: [{ name: 'Accueil' }] }));
  expect(res.status).toBe(201);
  return res.json();
}

describe('REST', () => {
  it('expose les référentiels et le détail enrichi d’un critère', async () => {
    const list = await (await app.request('/api/referentials')).json();
    expect(list.map((r: { id: string }) => r.id)).toEqual(['rgaa', 'wcag', 'raam', 'rgesn']);

    const detail = await (await app.request('/api/referentials/rgaa/criteria/1.1')).json();
    expect(detail.criterion.tests).toHaveLength(8);
    expect(detail.wcag).toEqual([{ id: '1.1.1', title: 'Non-text Content', level: 'A' }]);
    expect(detail.automation.some((a: { rule: string }) => a.rule === 'image-alt')).toBe(true);
    expect(detail.glossary.some((g: { id: string }) => g.id === 'image-porteuse-d-information')).toBe(true);
  });

  it('cherche sans tenir compte des accents', async () => {
    const hits = await (await app.request('/api/search?q=entete&referential=rgaa')).json();
    expect(hits.length).toBeGreaterThan(0);
  });

  it('déroule un audit : résultat, revue, résumé, événements', async () => {
    const audit = await createRgaa();
    const sampleId = audit.sample[0].id;

    const proposed = await (
      await app.request(
        `/api/audits/${audit.id}/results`,
        json('POST', { criterionId: '1.1', sampleId, status: 'NC', author: { origin: 'tool', name: 'axe-core' } }),
      )
    ).json();
    expect(proposed.review.state).toBe('proposed');

    const reviewed = await app.request(
      `/api/audits/${audit.id}/results/${proposed.id}/review`,
      json('POST', { decision: 'validated', by: alice }),
    );
    expect(reviewed.status).toBe(200);

    const summary = await (await app.request(`/api/audits/${audit.id}/summary`)).json();
    expect(summary.scores.global.counts.fail).toBe(1);
    expect(events.map((e) => e.type)).toEqual(['created', 'updated', 'updated']);
  });

  it('donne la planche : statut effectif et propositions en attente par critère et par page', async () => {
    const audit = await createRgaa();
    const sampleId = audit.sample[0].id;
    await app.request(
      `/api/audits/${audit.id}/results`,
      json('POST', [
        { criterionId: '1.1', sampleId, status: 'NC', author: { origin: 'ai', name: 'claude' }, confidence: 0.6 },
        { criterionId: '3.1', sampleId, status: 'C', author: alice },
      ]),
    );
    const board = await (await app.request(`/api/audits/${audit.id}/board`)).json();
    expect(board.referential.shortName).toBe('RGAA');
    expect(board.referential.themes.length).toBeGreaterThan(0);
    const byId = Object.fromEntries(board.criteria.map((c: { id: string }) => [c.id, c]));
    // La proposition de l'IA reste en attente : elle ne compte pas.
    expect(byId['1.1']).toMatchObject({ overall: 'untested', pending: 1, pendingBySample: { [sampleId]: 1 } });
    expect(byId['3.1']).toMatchObject({ overall: 'pass', bySample: { [sampleId]: 'pass' }, pending: 0 });
    expect(board.summary.pending).toBe(1);
  });

  it('valide un lot de propositions en une écriture et ignore celles déjà revues', async () => {
    const audit = await createRgaa();
    const sampleId = audit.sample[0].id;
    const ai = { origin: 'ai', name: 'claude' };
    const created = await (
      await app.request(
        `/api/audits/${audit.id}/results`,
        json('POST', [
          { criterionId: '8.1', sampleId, status: 'C', author: ai, confidence: 0.95 },
          { criterionId: '8.3', sampleId, status: 'C', author: ai, confidence: 0.9 },
        ]),
      )
    ).json();
    await app.request(`/api/audits/${audit.id}/results/${created[1].id}/review`, json('POST', { decision: 'rejected', by: alice }));
    events.length = 0;
    const res = await app.request(
      `/api/audits/${audit.id}/results/review`,
      json('POST', { ids: created.map((r: { id: string }) => r.id), decision: 'validated', by: alice }),
    );
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.reviewed.map((r: { id: string }) => r.id)).toEqual([created[0].id]);
    expect(out.skipped).toEqual([created[1].id]);
    expect(events).toHaveLength(1);
    // Un agent ne peut pas valider, même par lot.
    const bot = await app.request(`/api/audits/${audit.id}/results/review`, json('POST', { ids: [created[0].id], decision: 'validated', by: ai }));
    expect(bot.status).toBe(400);
  });

  it('ne sert les livrables qu’une fois l’audit finalisé, en JSON ou en Markdown à télécharger', async () => {
    const audit = await createRgaa();
    const sampleId = audit.sample[0].id;
    const refused = await app.request(`/api/audits/${audit.id}/deliverables`);
    expect(refused.status).toBe(409);
    expect((await refused.json()).message).toMatch(/non testé/);

    const ref = await (await app.request('/api/referentials/rgaa')).json();
    const crits = ref.criteria.filter((c: { obsolete: boolean; level?: string }) => !c.obsolete && c.level !== 'AAA');
    await app.request(
      `/api/audits/${audit.id}/results`,
      json('POST', crits.map((c: { id: string }) => ({ criterionId: c.id, sampleId, status: c.id === '1.1' ? 'NC' : 'C', author: alice }))),
    );
    const d = await (await app.request(`/api/audits/${audit.id}/deliverables`)).json();
    expect(d.conformity).toBe('partielle');
    expect(d.quickWins).toHaveLength(1);

    const md = await app.request(`/api/audits/${audit.id}/deliverables/declaration.md`);
    expect(md.headers.get('content-type')).toMatch(/markdown/);
    expect(md.headers.get('content-disposition')).toMatch(/attachment; filename="declaration-accessibilite-/);
    expect(await md.text()).toMatch(/^# Déclaration d’accessibilité/);
    expect((await app.request(`/api/audits/${audit.id}/deliverables/autre.md`)).status).toBe(404);
  });

  it('gère les écrans mesurés d’un service RGESN', async () => {
    const audit = await (await app.request('/api/audits', json('POST', { name: 'Service', referential: 'rgesn' }))).json();
    const created = await app.request(`/api/audits/${audit.id}/screens`, json('POST', { name: 'Accueil', url: 'https://example.org/' }));
    expect(created.status).toBe(201);
    const screen = await created.json();
    const renamed = await (await app.request(`/api/audits/${audit.id}/screens/${screen.id}`, json('PATCH', { name: 'Page d’accueil' }))).json();
    expect(renamed.name).toBe('Page d’accueil');
    expect((await app.request(`/api/audits/${audit.id}/screens/${screen.id}`, { method: 'DELETE' })).status).toBe(204);
    const after = await (await app.request(`/api/audits/${audit.id}`)).json();
    expect(after.sample[0].screens).toEqual([]);
  });

  it('traduit les erreurs métier en codes HTTP', async () => {
    const audit = await createRgaa();
    expect((await app.request('/api/audits/inconnu-0000')).status).toBe(404);
    expect((await app.request('/api/referentials/xyz')).status).toBe(404);
    const bad = await app.request(
      `/api/audits/${audit.id}/results`,
      json('POST', { criterionId: '1.1', sampleId: audit.sample[0].id, status: 'OK', author: alice }),
    );
    expect(bad.status).toBe(400);
    expect((await bad.json()).message).toMatch(/attendus/);
    expect((await app.request('/api/audits', json('POST', { referential: 'rgaa' }))).status).toBe(400);
    expect((await app.request('/api/audits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' })).status).toBe(400);
  });

  it('refuse les requêtes forgées depuis une autre page (CSRF)', async () => {
    const guarded = createApp({ service: new AuditService(new MemoryStore()), allowedHosts: ['127.0.0.1', 'localhost'] });
    const body = JSON.stringify({ name: 'x', referential: 'rgaa' });
    // fetch no-cors depuis un site quelconque : text/plain, origine étrangère.
    expect((await guarded.request('http://127.0.0.1:4318/api/audits', { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body })).status).toBe(403);
    // Même origine locale, mais pas de JSON déclaré : refusé.
    expect((await guarded.request('http://127.0.0.1:4318/api/audits', { method: 'POST', headers: { 'content-type': 'text/plain' }, body })).status).toBe(415);
    expect((await guarded.request('http://127.0.0.1:4318/mcp', { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body: '{}' })).status).toBe(403);
    // L'interface (proxy Vite) et un agent sans origine passent.
    expect((await guarded.request('http://127.0.0.1:4318/api/audits', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' }, body })).status).toBe(201);
    expect((await guarded.request('http://127.0.0.1:4318/api/audits', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status).toBe(201);
  });

  it('refuse un hôte non autorisé', async () => {
    const guarded = createApp({ service: new AuditService(new MemoryStore()), allowedHosts: ['127.0.0.1', 'localhost'] });
    expect((await guarded.request('http://evil.example/api/health')).status).toBe(403);
    expect((await guarded.request('http://localhost:4318/api/health')).status).toBe(200);
  });
});

async function waitScan(id: string) {
  for (let i = 0; i < 50; i++) {
    const job = await (await app.request(`/api/scans/${id}`)).json();
    if (job.state !== 'running') return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('scan bloqué');
}

describe('scans', () => {
  it('lance un scan en tâche de fond, puis sert la capture', async () => {
    const audit = await createRgaaWithUrl();
    const res = await app.request(`/api/audits/${audit.id}/scans`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(202);
    const job = await waitScan((await res.json()).id);
    expect(job).toMatchObject({ state: 'done', total: 1, done: 1 });

    const img = await app.request(`/api/audits/${audit.id}/captures/${job.items[0].captureId}/image`);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG);

    const summary = await (await app.request(`/api/audits/${audit.id}/summary`)).json();
    expect(summary.pending).toBe(1);
  });

  it('explique pourquoi un scan est impossible', async () => {
    const audit = await createRgaa(); // page sans URL
    const res = await app.request(`/api/audits/${audit.id}/scans`, json('POST', {}));
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/URL/);
  });
});

async function createRgaaWithUrl(): Promise<Audit> {
  const res = await app.request('/api/audits', json('POST', { name: 'Scan', referential: 'rgaa', sample: [{ name: 'Accueil', url: 'https://example.org/' }] }));
  return res.json();
}

describe('MCP', () => {
  async function connect() {
    const client = new Client({ name: 'test', version: '0' });
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: async (input, init) => app.fetch(new Request(input, init)),
    });
    await client.connect(transport);
    return client;
  }

  const parse = (r: Awaited<ReturnType<Client['callTool']>>) =>
    JSON.parse((r.content as { type: string; text: string }[])[0].text);

  it('expose les outils de consultation et de proposition, sans validation', async () => {
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'add_sample_item',
      'add_screen',
      'ask_sponsor',
      'compare_pages',
      'create_audit',
      'defer_to_human',
      'get_audit',
      'get_audit_criterion',
      'get_capture',
      'get_criterion',
      'get_deliverables',
      'get_glossary_term',
      'get_scan',
      'hosting_facts',
      'inspect_accessibility_tree',
      'inspect_act',
      'inspect_close',
      'inspect_collect',
      'inspect_evaluate',
      'inspect_goto',
      'inspect_keyboard',
      'inspect_listeners',
      'inspect_media',
      'inspect_network',
      'inspect_open',
      'inspect_query',
      'inspect_save_capture',
      'inspect_screenshot',
      'inspect_sobriety',
      'inspect_submit',
      'inspect_validate',
      'inspect_variant',
      'list_audits',
      'list_missing_tools',
      'list_referentials',
      'next_to_evaluate',
      'propose_finding',
      'propose_results',
      'search_criteria',
      'start_scan',
    ]);
    await client.close();
  });

  it("enregistre les résultats de l'IA comme propositions", async () => {
    const client = await connect();
    const audit = parse(
      await client.callTool({
        name: 'create_audit',
        arguments: { name: 'Via IA', referential: 'rgaa', sample: [{ name: 'Accueil', url: 'https://example.org' }] },
      }),
    );
    const sampleId = audit.sample[0].id;

    const next = parse(await client.callTool({ name: 'next_to_evaluate', arguments: { auditId: audit.id, limit: 1 } }));
    expect(next.items[0].criterionId).toBe('1.1');
    // La méthode officielle vient avec le critère : l'agent n'a pas à juger de mémoire.
    expect(next.methods['1.1'].tests[0].methodology).toMatch(/\S/);
    expect(next.methods['1.1'].tests).toHaveLength(8);
    expect(Object.keys(next.glossary).length).toBeGreaterThan(0);
    expect(next.statuses.map((s: { code: string }) => s.code)).toContain('NA');

    const proposed = parse(
      await client.callTool({
        name: 'propose_results',
        arguments: {
          auditId: audit.id,
          agent: 'claude',
          results: [
            {
              criterionId: '1.1',
              testId: '1.1.1',
              sampleId,
              status: 'NC',
              confidence: 0.8,
              comment: 'Le logo n’a pas d’alternative.',
              evidence: [{ kind: 'selector', value: 'header img' }],
              checks: [{ testId: '1.1.1', searched: 'images <img> porteuses d’information', found: 3, failing: 1 }],
            },
          ],
        },
      }),
    );
    expect(proposed.proposed).toBe(1);

    // Le statut doit découler de la méthodologie suivie : le refus dit le statut attendu.
    const contradicted = await client.callTool({
      name: 'propose_results',
      arguments: {
        auditId: audit.id,
        agent: 'claude',
        results: [
          {
            criterionId: '1.1',
            testId: '1.1.2',
            sampleId,
            status: 'C',
            confidence: 0.8,
            comment: 'Aucune zone cliquable.',
            evidence: [{ kind: 'note', value: 'aucun <area>' }],
            checks: [{ testId: '1.1.2', searched: 'zones <area> porteuses d’information', found: 0 }],
          },
        ],
      },
    });
    expect(contradicted.isError).toBe(true);
    expect(JSON.stringify(contradicted.content)).toMatch(/Statut attendu : « NA »/);

    const state = parse(await client.callTool({ name: 'get_audit', arguments: { auditId: audit.id } }));
    expect(state.pending).toBe(1);
    expect(state.scores.global.counts.fail).toBe(0); // pas encore validé
    await client.close();
  });

  it('pose une question au commanditaire ; la réponse, saisie par un humain, revient à l’agent', async () => {
    const client = await connect();
    const audit = parse(await client.callTool({ name: 'create_audit', arguments: { name: 'Service', referential: 'rgesn' } }));
    const asked = parse(
      await client.callTool({
        name: 'ask_sponsor',
        arguments: {
          auditId: audit.id,
          agent: 'claude',
          questions: [{ criterionIds: ['1.3'], question: 'Qui est le référent écoconception du service ?', expected: 'Nom et fonction' }],
        },
      }),
    );
    expect(asked.asked).toBe(1);
    const md = await app.request(`/api/audits/${audit.id}/questionnaire.md`);
    expect(md.headers.get('content-type')).toContain('text/markdown');
    expect(await md.text()).toContain('Qui est le référent écoconception du service ?');

    const answered = await app.request(
      `/api/audits/${audit.id}/questions/${asked.ids[0]}/answer`,
      json('POST', { text: 'Mme Durand, cheffe de produit', respondent: 'Direction du numérique', by: alice }),
    );
    expect(answered.status).toBe(200);
    const view = parse(await client.callTool({ name: 'get_audit_criterion', arguments: { auditId: audit.id, criterionId: '1.3' } }));
    expect(view.questions[0].answer.text).toBe('Mme Durand, cheffe de produit');
    const state = parse(await client.callTool({ name: 'get_audit', arguments: { auditId: audit.id } }));
    expect(state.questions).toEqual([expect.objectContaining({ answered: true })]);
    await client.close();
  });

  it("montre la capture d'un scan à l'IA", async () => {
    const client = await connect();
    const audit = await createRgaaWithUrl();
    const job = parse(await client.callTool({ name: 'start_scan', arguments: { auditId: audit.id } }));
    const done = await waitScan(job.id);
    const r = await client.callTool({ name: 'get_capture', arguments: { auditId: audit.id, captureId: done.items[0].captureId } });
    const content = r.content as { type: string; mimeType?: string }[];
    expect(content.map((c) => c.type)).toEqual(['text', 'image']);
    expect(content[1].mimeType).toBe('image/png');
    await client.close();
  });

  it("passe la main à l'humain et signale l'outil manquant", async () => {
    const client = await connect();
    const audit = await createRgaa();
    const h = parse(
      await client.callTool({
        name: 'defer_to_human',
        arguments: {
          auditId: audit.id,
          agent: 'claude',
          criterionId: '4.4',
          coverage: 'none',
          blocker: 'instrument',
          tried: [{ instrument: 'inspect_collect media', outcome: 'la vidéo est repérée, mais pas sa bande son' }],
          reason: 'Je ne peux pas écouter la bande son pour juger la pertinence des sous-titres.',
          humanCheck: 'Lire la vidéo et comparer les sous-titres au discours.',
          missingTool: { name: 'Transcription audio', description: 'Transcrire la piste son pour la comparer aux sous-titres' },
        },
      }),
    );
    expect(h.author).toEqual({ origin: 'ai', name: 'claude' });
    // Sans tentative ni obstacle, l'outil refuse et explique.
    const refused = await client.callTool({
      name: 'defer_to_human',
      arguments: { auditId: audit.id, agent: 'claude', criterionId: '9.1', coverage: 'none', reason: 'Juger la hiérarchie', humanCheck: 'Lire les titres' },
    });
    expect(refused.isError).toBe(true);
    const next = parse(await client.callTool({ name: 'next_to_evaluate', arguments: { auditId: audit.id, agent: 'claude', limit: 100 } }));
    expect(next.items.some((r: { criterionId: string }) => r.criterionId === '4.4')).toBe(false);
    // Plafond de taille : au-delà, les critères sont renvoyés vers get_criterion.
    expect(next.omitted.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.methods).length + JSON.stringify(next.glossary).length).toBeLessThan(60_000);
    const tools = parse(await client.callTool({ name: 'list_missing_tools', arguments: {} }));
    expect(tools[0]).toMatchObject({ name: 'Transcription audio', criteria: ['rgaa:4.4'] });
    await client.close();
  });

  it('inspecte une vraie page et enregistre une capture citable', async () => {
    const site = createServer((_, res) =>
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><html lang="fr"><title>Essai</title><h1>Bonjour</h1><a href="/x">Contact</a>'),
    );
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const res = await app.request('/api/audits', json('POST', { name: 'Inspect', referential: 'rgaa', sample: [{ name: 'Accueil', url }] }));
    const audit: Audit = await res.json();
    const client = await connect();
    const { sessionId } = parse(await client.callTool({ name: 'inspect_open', arguments: { auditId: audit.id, sampleId: audit.sample[0].id } }));
    const tree = parse(await client.callTool({ name: 'inspect_accessibility_tree', arguments: { sessionId, textNodes: false } }));
    expect(tree.nodes.map((n: { role: string; name?: string }) => `${n.role} ${n.name}`)).toEqual(expect.arrayContaining(['heading Bonjour', 'link Contact']));
    const bad = await client.callTool({ name: 'inspect_query', arguments: { sessionId, selector: '###' } });
    expect(bad.isError).toBe(true);
    const { captureId } = parse(await client.callTool({ name: 'inspect_save_capture', arguments: { sessionId } }));
    const saved = await (await app.request(`/api/audits/${audit.id}`)).json();
    expect(saved.captures[0]).toMatchObject({ id: captureId, tool: { name: 'auditr-inspect' } });
    await client.callTool({ name: 'inspect_close', arguments: { sessionId } });
    await client.close();
    site.close();
  }, 60_000);

  it('renvoie une erreur lisible plutôt que de planter', async () => {
    const client = await connect();
    const r = await client.callTool({ name: 'get_criterion', arguments: { referential: 'rgaa', criterionId: '99.9' } });
    expect(r.isError).toBe(true);
    const missingEvidence = await client.callTool({
      name: 'propose_results',
      arguments: {
        auditId: 'x-0000',
        agent: 'claude',
        results: [{ criterionId: '1.1', sampleId: 's', status: 'C', confidence: 1, evidence: [] }],
      },
    });
    expect(missingEvidence.isError).toBe(true);
    await client.close();
  });
});
