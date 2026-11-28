/**
 * Parcours de bout en bout de l'interface : une vraie API (en mémoire), le
 * serveur Vite, Chromium. Chaque vue passe aussi par axe : auditr s'applique
 * ce qu'il demande aux autres.
 */
import { serve, type ServerType } from '@hono/node-server';
import { AuditService, MemoryStore, type Audit } from '@auditr/core';
import { getReferential } from '@auditr/referentiels';
import { createApp, createEventBus } from '@auditr/api';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const AXE_FR = readFileSync(require.resolve('axe-core/locales/fr.json'), 'utf8');

let api: ServerType;
let vite: ViteDevServer;
let browser: Browser;
let base: string;
let service: AuditService;
const alice = { origin: 'human' as const, name: 'Alice' };

beforeAll(async () => {
  const events = createEventBus();
  service = new AuditService(new MemoryStore(), { onChange: events.publish });
  const app = createApp({ service, events, allowedHosts: ['127.0.0.1', 'localhost'] });
  api = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
  });
  process.env.AUDITR_PORT = String((api.address() as AddressInfo).port);
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    server: { port: 0, strictPort: false },
    logLevel: 'error',
  });
  await vite.listen();
  base = vite.resolvedUrls!.local[0]!;
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  api?.close();
});

async function open(path: string, name = 'Alice', colorScheme: 'light' | 'dark' = 'light'): Promise<{ page: Page; errors: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme });
  await ctx.addInitScript((n) => localStorage.setItem('auditr.reviewer', n), name);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(base + path);
  return { page, errors };
}

/** Violations axe sérieuses ou critiques de la vue affichée. */
async function axe(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async (fr) => {
    const a = (window as any).axe;
    a.configure({ locale: JSON.parse(fr) });
    const r = await a.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations
      .filter((v: any) => v.impact === 'serious' || v.impact === 'critical')
      .map((v: any) => `${v.id} (${v.nodes.length}) : ${v.nodes.slice(0, 2).map((n: any) => `${n.target.join(' ')} ${n.any?.[0]?.message ?? ''}`).join(' | ')}`);
  }, AXE_FR);
}

async function auditWithProposals(): Promise<Audit> {
  const audit = await service.createAudit({ name: 'Mairie', referential: 'rgaa', sample: [{ name: 'Accueil', url: 'https://example.org/', pageType: 'home' }] });
  const sampleId = audit.sample[0]!.id;
  await service.recordResults(audit.id, [
    { criterionId: '8.1', sampleId, status: 'C', author: { origin: 'ai', name: 'claude' }, confidence: 0.95, evidence: [{ kind: 'snippet', value: '<!DOCTYPE html>' }] },
    { criterionId: '8.3', sampleId, status: 'NC', author: { origin: 'ai', name: 'claude' }, confidence: 0.5, evidence: [{ kind: 'snippet', value: '<html>' }] },
  ]);
  return audit;
}

describe('interface', () => {
  it('crée un audit RGAA guidé, sans erreur ni défaut d’accessibilité sérieux', async () => {
    const { page, errors } = await open('/#/');
    await page.getByRole('button', { name: 'Nouvel audit' }).first().click();
    await page.getByLabel('Nom', { exact: true }).fill('Site de test');
    await page.locator('#g-home').fill('https://example.org/');
    await page.getByRole('checkbox').nth(5).check(); // Aide : n'existe pas
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Créer' }).click();
    await page.waitForURL(/#\/a\//);
    const id = decodeURIComponent(page.url().split('#/a/')[1]!.split(/[/?]/)[0]!);
    const audit = await service.getAudit(id);
    expect(audit.sample).toMatchObject([{ name: 'Accueil', url: 'https://example.org/', pageType: 'home' }]);
    expect(audit.absentPageTypes).toEqual(['help']);
    expect(errors).toEqual([]);
  });

  it('revoit les propositions : V valide et met « Suivante » en avant, « Corriger » garde les preuves', async () => {
    const audit = await auditWithProposals();
    const { page, errors } = await open(`/#/a/${audit.id}/revue`);
    await page.locator('.review-panel h3').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.keyboard.press('v');
    await expect.poll(() => page.locator('.decision').innerText()).toContain('Validée par Alice');
    expect(await page.evaluate(() => document.activeElement?.className)).toContain('next');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Corriger…' }).click();
    await page.locator('[aria-label="Statut corrigé"] button', { hasText: /^C$/ }).click();
    await expect.poll(() => page.locator('.decision').innerText()).toContain('Corrigée en « Conforme »');
    const results = (await service.getAudit(audit.id)).results;
    expect(results.find((r) => r.correcting)).toMatchObject({ status: 'C', criterionId: '8.3', evidence: [{ value: '<html>' }] });
    expect(errors).toEqual([]);
  });

  it('planche et grille sans défaut d’accessibilité sérieux ; la grille se pilote au clavier', async () => {
    const audit = await auditWithProposals();
    const { page, errors } = await open(`/#/a/${audit.id}?c=8.1`);
    await page.locator('.inspect h3').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.goto(`${base}/#/a/${audit.id}/grille?c=1.1`);
    await page.locator('.matrix').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('1'); // premier statut du référentiel : C
    await expect.poll(async () => (await service.getAudit(audit.id)).results.some((r) => r.criterionId === '1.2' && r.status === 'C' && r.author.name === 'Alice')).toBe(true);
    expect(errors).toEqual([]);
  });

  it('thème sombre : revue, planche et grille sans défaut d’accessibilité sérieux', async () => {
    const audit = await auditWithProposals();
    const { page, errors } = await open(`/#/a/${audit.id}/revue`, 'Alice', 'dark');
    await page.locator('.review-panel h3').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.goto(`${base}/#/a/${audit.id}?c=8.3`);
    await page.locator('.inspect h3').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.goto(`${base}/#/a/${audit.id}/grille`);
    await page.locator('.matrix').waitFor();
    expect(await axe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('les livrables n’apparaissent qu’une fois l’audit finalisé', async () => {
    const audit = await auditWithProposals();
    const { page, errors } = await open(`/#/a/${audit.id}/livrables`);
    await page.getByText(/Encore \d+ points avant les livrables/).waitFor();
    expect(await axe(page)).toEqual([]);
    // On finalise : tout est posé par un humain, les propositions sont revues.
    const sampleId = audit.sample[0]!.id;
    const crits = getReferential('rgaa').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    await service.recordResults(audit.id, crits.map((c) => ({ criterionId: c.id, sampleId, status: c.id === '1.1' ? 'NC' : 'C', author: alice })));
    const pending = (await service.getAudit(audit.id)).results.filter((r) => r.review.state === 'proposed').map((r) => r.id);
    await service.reviewResults(audit.id, pending, { decision: 'rejected', by: alice });
    await page.locator('#qw-title').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Déclaration d’accessibilité' }).click();
    await page.getByRole('heading', { name: 'Déclaration d’accessibilité', level: 1 }).waitFor();
    expect(await axe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('contre-audit depuis les livrables, puis évolution affichée', async () => {
    const audit = await service.createAudit({ name: 'Mairie', referential: 'rgaa', sample: [{ name: 'Accueil', url: 'https://example.org/', pageType: 'home' }] });
    const crits = getReferential('rgaa').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    const finish = (a: Audit, nc: string[]) =>
      service.recordResults(a.id, crits.map((c) => ({ criterionId: c.id, sampleId: a.sample[0]!.id, status: nc.includes(c.id) ? 'NC' : 'C', author: alice })));
    await finish(audit, ['1.1', '3.2']);
    const { page, errors } = await open(`/#/a/${audit.id}/livrables`);
    await page.getByRole('button', { name: 'Contre-audit' }).click();
    await page.waitForURL((u) => !u.href.includes(audit.id) && u.href.includes('#/a/'));
    const counterId = decodeURIComponent(page.url().split('#/a/')[1]!.split(/[/?]/)[0]!);
    const counter = await service.getAudit(counterId);
    expect(counter.previous?.auditId).toBe(audit.id);
    await finish(counter, ['3.2', '8.1']);
    await page.goto(`${base}/#/a/${counterId}/livrables`);
    await page.locator('#evo-title').waitFor();
    expect(await page.locator('.evo-cols').innerText()).toMatch(/Corrigées\s+1\.1/);
    expect(await axe(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('retire une page de l’échantillon après confirmation', async () => {
    const audit = await service.createAudit({
      name: 'Mairie',
      referential: 'rgaa',
      sample: [
        { name: 'Accueil', url: 'https://example.org/', pageType: 'home' },
        { name: 'Contact', pageType: 'contact' },
      ],
    });
    const contact = audit.sample[1]!.id;
    await service.recordResult(audit.id, { criterionId: '1.1', sampleId: contact, status: 'C', author: alice });
    const { page, errors } = await open(`/#/a/${audit.id}?p=${contact}`);
    await page.getByRole('button', { name: 'Retirer de l’échantillon' }).click();
    await page.getByText('Retirer « Contact » et ses 1 résultat ? C’est définitif.').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Retirer', exact: true }).click();
    await expect.poll(async () => (await service.getAudit(audit.id)).sample.map((s) => s.name)).toEqual(['Accueil']);
    expect((await service.getAudit(audit.id)).results).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('retire une page depuis la croix de sa vignette', async () => {
    const audit = await service.createAudit({
      name: 'Mairie',
      referential: 'rgaa',
      sample: [{ name: 'Accueil', pageType: 'home' }, { name: 'Mentions légales', pageType: 'legal' }],
    });
    const { page, errors } = await open(`/#/a/${audit.id}`);
    await page.getByRole('button', { name: 'Retirer Mentions légales de l’échantillon' }).click();
    await page.getByRole('heading', { name: 'Retirer de l’échantillon' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.locator('dialog[open]').getByRole('button', { name: 'Retirer', exact: true }).click();
    await expect.poll(async () => (await service.getAudit(audit.id)).sample.map((s) => s.name)).toEqual(['Accueil']);
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
