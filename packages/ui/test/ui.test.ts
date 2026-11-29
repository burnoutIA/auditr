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
import { withMethods } from '../../core/test/method.ts';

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
  service = withMethods(new AuditService(new MemoryStore(), { onChange: events.publish }));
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

/** Inventaire de sobriété d'un écran, tel que le scan RGESN le relève. */
const SOBRIETY = {
  site: 'example.org',
  hosts: [
    { host: 'example.org', party: 'first' as const, requests: 30, bytes: 900_000, types: ['document', 'image'] },
    { host: 'www.googletagmanager.com', party: 'third' as const, requests: 4, bytes: 210_000, types: ['script'] },
  ],
  cache: { long: 10, short: 2, revalidate: 3, none: 5 },
  notCached: [{ url: 'https://example.org/app.js', type: 'script', bytes: 320_000, cache: 'none' as const }],
  uncompressed: [{ url: 'https://example.org/style.css', type: 'stylesheet', mime: 'text/css', bytes: 48_000 }],
  staticHosts: ['example.org'],
  heaviest: [],
  errors: [],
  coverage: { js: { total: 900_000, unused: 600_000 }, css: { total: 120_000, unused: 100_000 }, files: [{ url: 'https://example.org/app.js', kind: 'js' as const, total: 900_000, unused: 600_000 }] },
  images: {
    total: 12,
    vector: 3,
    responsive: 2,
    oversized: [{ src: 'https://example.org/hero.jpg', selector: 'main img', box: { x: 0, y: 0, width: 1, height: 1 }, natural: [2400, 1600] as [number, number], rendered: [600, 400] as [number, number], bytes: 640_000 }],
    formats: { jpeg: 8, png: 1 },
  },
  fonts: { families: ['Marianne', 'Spectral'], variants: 5, files: 5, bytes: 180_000 },
  media: [],
  runningAnimations: 2,
  iframes: [],
  scroll: { heights: [3000, 4200, 5400, 6600, 7800], steps: [{ requests: 3, bytes: 90_000 }, { requests: 3, bytes: 80_000 }, { requests: 3, bytes: 85_000 }, { requests: 3, bytes: 88_000 }], keepsGrowing: true },
  sensors: [{ api: 'geolocation.getCurrentPosition', atMs: 820 }],
  serviceWorker: false,
};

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

  it('RGESN : crée le service avec ses écrans, montre leurs mesures, ajoute et retire un écran', async () => {
    const { page, errors } = await open('/#/');
    await page.getByRole('button', { name: 'Nouvel audit' }).first().click();
    await page.getByLabel('Nom', { exact: true }).fill('Service sobre');
    await page.getByLabel('Référentiel').selectOption('rgesn');
    await page.getByLabel('Écrans à mesurer, un par ligne').fill('Accueil | https://example.org/\nArticles | https://example.org/articles');
    await page.getByRole('button', { name: 'Créer' }).click();
    await page.waitForURL(/#\/a\//);
    const id = decodeURIComponent(page.url().split('#/a/')[1]!.split(/[/?]/)[0]!);
    const audit = await service.getAudit(id);
    const [svc] = audit.sample;
    expect(svc!.screens.map((e) => e.name)).toEqual(['Accueil', 'Articles']);

    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    const measure = (transferBytes: number, requests: number) => ({
      url: 'https://example.org/',
      viewport: { width: 1280, height: 800 },
      size: { width: 1, height: 1 },
      tool: { origin: 'tool' as const, name: 'axe-core' },
      metrics: { transferBytes, requests, domNodes: 420, loadMs: 1300, 'requests.font': 3, 'bytes.font': 120_000, 'requests.image': 5, 'bytes.image': 800_000 },
      sobriety: SOBRIETY,
      takenAt: new Date().toISOString(),
    });
    await service.recordScan(id, { sampleId: svc!.id, screenId: svc!.screens[0]!.id, capture: measure(1_200_000, 40) }, png);
    await service.recordScan(id, { sampleId: svc!.id, screenId: svc!.screens[1]!.id, capture: measure(3_800_000, 90) }, png);

    await page.locator('.measures').waitFor();
    await expect.poll(() => page.locator('.measure-keys').innerText()).toContain('1,2 Mo');
    await expect.poll(() => page.locator('.measure-compare').innerText()).toContain('3,8 Mo');
    await expect.poll(() => page.locator('.sobriety').innerText()).toContain('défilement infini probable');
    expect(await axe(page)).toEqual([]);
    // Un repère de critère mène au critère, et une image trop définie s'encadre sur la capture.
    await page.locator('.sob-card', { hasText: 'Cache' }).getByRole('button', { name: '6.2' }).click();
    await expect.poll(() => page.url()).toContain('c=6.2');
    await page.getByRole('button', { name: '/hero.jpg' }).click();
    await page.locator('.hl-label', { hasText: '2400 × 1600' }).waitFor();
    const dark = await open(`/#/a/${id}`, 'Alice', 'dark');
    await dark.page.locator('.sobriety').waitFor();
    expect(await axe(dark.page)).toEqual([]);

    await page.getByRole('button', { name: 'Ajouter un écran' }).click();
    await page.getByLabel('Nom', { exact: true }).fill('Contact');
    await page.getByLabel('URL').fill('https://example.org/contact');
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.getByRole('button', { name: 'Mesurer cet écran' }).waitFor();
    await page.getByRole('button', { name: 'Retirer l’écran Contact' }).click();
    await page.getByRole('button', { name: 'Retirer', exact: true }).click();
    await expect.poll(async () => (await service.getAudit(id)).sample[0]!.screens.map((e) => e.name)).toEqual(['Accueil', 'Articles']);
    expect(errors).toEqual([]);
  });

  it('questions au commanditaire : répondre, retrouver la réponse sur le critère, sans défaut d’accessibilité', async () => {
    const audit = await service.createAudit({ name: 'Service questionné', referential: 'rgesn' });
    const claude = { origin: 'ai' as const, name: 'claude' };
    const [q1, q2] = await service.askQuestions(audit.id, [
      { criterionIds: ['8.1', '8.3'], question: 'Qui héberge le service, et l’hébergeur publie-t-il son PUE ?', expected: 'Contrat ou page de l’hébergeur', context: 'DNS : OVH', author: claude },
      { criterionIds: ['1.3'], question: 'Qui est le référent écoconception ?', author: claude },
    ]);
    await service.answerQuestion(audit.id, q2!.id, { text: 'Mme Durand', by: alice });

    const { page, errors } = await open(`/#/a/${audit.id}/questions`);
    await page.getByRole('heading', { name: 'Questions au commanditaire' }).waitFor();
    expect(await page.getByRole('link', { name: /Questions/ }).innerText()).toContain('1');
    expect(await axe(page)).toEqual([]);
    const card = page.locator('.q-card', { hasText: 'Qui héberge' });
    await card.getByLabel('Réponse').fill('OVHcloud, Roubaix');
    await card.getByLabel('Documents ou liens, un par ligne').fill('https://corporate.ovhcloud.com/fr/sustainability/');
    await card.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(async () => (await service.getAudit(audit.id)).questions.find((q) => q.id === q1!.id)?.answer?.text).toBe('OVHcloud, Roubaix');
    expect((await service.getAudit(audit.id)).questions.find((q) => q.id === q1!.id)?.answer?.by).toEqual(alice);

    await page.goto(`${base}/#/a/${audit.id}?c=8.3`);
    await page.locator('.inspect', { hasText: 'Question au commanditaire, avec réponse' }).waitFor();
    expect(await page.locator('.inspect').innerText()).toContain('OVHcloud, Roubaix');

    const dark = await open(`/#/a/${audit.id}/questions`, 'Alice', 'dark');
    await dark.page.getByRole('heading', { name: 'Questions au commanditaire' }).waitFor();
    expect(await axe(dark.page)).toEqual([]);
    expect([...errors, ...dark.errors]).toEqual([]);
  });

  it('livrables RGESN : restitution, déclaration d’écoconception et tableur Arcep, sans défaut d’accessibilité', async () => {
    const audit = await service.createAudit({ name: 'Commune sobre', referential: 'rgesn', sample: [{ name: 'Accueil', url: 'https://example.org/' }] });
    const sampleId = audit.sample[0]!.id;
    await service.recordResults(
      audit.id,
      getReferential('rgesn').criteria.map((c) => ({ criterionId: c.id, sampleId, status: c.themeId === '9' ? 'non-applicable' : c.themeId === '6' ? 'non-valide' : 'valide', author: alice })),
    );
    const { page, errors } = await open(`/#/a/${audit.id}/livrables`);
    await page.getByRole('heading', { name: 'Score par thématique' }).waitFor();
    expect(await page.locator('.theme-bars').innerText()).toContain('Frontend');
    expect(await axe(page)).toEqual([]);
    expect(await page.getByRole('link', { name: 'Tableur officiel Arcep (xlsx)' }).getAttribute('href')).toContain('declaration-ecoconception.xlsx');

    await page.getByRole('button', { name: 'Déclaration d’écoconception' }).click();
    await page.getByLabel('Nom du responsable de cette évaluation').fill('Alice Martin');
    await page.getByLabel('Score d’avancement visé (%)').fill('70');
    await page.getByRole('button', { name: /Enregistrer/ }).click();
    await expect.poll(async () => (await service.getAudit(audit.id)).declaration).toMatchObject({ evaluationLead: 'Alice Martin', targetScore: 0.7 });
    await expect.poll(() => page.locator('.paper').innerText()).toContain('pour atteindre 70 %');
    expect(await axe(page)).toEqual([]);

    const dark = await open(`/#/a/${audit.id}/livrables`, 'Alice', 'dark');
    await dark.page.getByRole('heading', { name: 'Score par thématique' }).waitFor();
    expect(await axe(dark.page)).toEqual([]);
    expect([...errors, ...dark.errors]).toEqual([]);
  });

  it('livrables WCAG : rapport WCAG-EM et évaluation pour l’outil du W3C, sans défaut d’accessibilité', async () => {
    const audit = await service.createAudit({
      name: 'Site WCAG',
      referential: 'wcag',
      targetLevel: 'AA',
      sample: [
        { name: 'Accueil', url: 'https://example.org/' },
        { name: 'Article', url: 'https://example.org/a' },
      ],
    });
    const crit = getReferential('wcag').criteria.filter((c) => !c.obsolete && c.level !== 'AAA');
    await service.recordResults(
      audit.id,
      audit.sample.flatMap((s) => crit.map((c) => ({ criterionId: c.id, sampleId: s.id, status: c.id === '1.4.3' ? 'failed' : 'passed', author: alice }))),
    );
    const { page, errors } = await open(`/#/a/${audit.id}/livrables`);
    await page.getByRole('heading', { name: 'Rapport complet' }).waitFor();
    expect(await page.locator('.paper').innerText()).toContain('Le site n’est pas conforme au niveau AA');
    expect(await page.getByRole('link', { name: 'Évaluation pour l’outil du W3C (JSON)' }).getAttribute('href')).toContain('evaluation-wcag-em.json');
    expect(await axe(page)).toEqual([]);

    // Aucune page tirée au hasard : on en désigne une.
    await page.getByLabel('Page de l’échantillon tirée au hasard').selectOption({ label: 'Article' });
    await expect.poll(async () => (await service.getAudit(audit.id)).sample[1]!.pageType).toBe('random');

    await page.getByRole('button', { name: 'Informations WCAG-EM' }).click();
    await page.getByLabel('Périmètre évalué').fill('Tout example.org');
    await page.getByRole('button', { name: /Enregistrer/ }).click();
    await expect.poll(() => page.locator('.paper').innerText()).toContain('Périmètre : Tout example.org');
    expect(await axe(page)).toEqual([]);

    const dark = await open(`/#/a/${audit.id}/livrables`, 'Alice', 'dark');
    await dark.page.getByRole('heading', { name: 'Rapport complet' }).waitFor();
    expect(await axe(dark.page)).toEqual([]);
    expect([...errors, ...dark.errors]).toEqual([]);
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
