import type { BrowserContext, Page, Route } from 'playwright';

/**
 * Réponse simulée à un envoi intercepté :
 * - `success` : 200, corps vide (`{}` pour une requête de script, page « Envoi simulé » pour une navigation) ;
 * - `failure` : 500, pour voir comment la page annonce une erreur du serveur ;
 * - `network-error` : la requête échoue comme sans connexion.
 */
export type SandboxResponse = 'success' | 'failure' | 'network-error';

export interface InterceptedRequest {
  n: number;
  method: string;
  url: string;
  type: string;
  /** Navigation de la page (envoi classique d'un formulaire), et non requête de script. */
  navigation: boolean;
  /** Noms des champs envoyés (formulaire encodé, multipart ou JSON). */
  fields?: string[];
  /** Début du corps, pour reconnaître ce qui serait parti. */
  body?: string;
  answered?: SandboxResponse;
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function fieldsOf(body: string | null, contentType: string): string[] | undefined {
  if (!body) return undefined;
  try {
    if (/json/.test(contentType)) {
      const v = JSON.parse(body);
      return v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).slice(0, 40) : undefined;
    }
    if (/multipart/.test(contentType)) return [...new Set([...body.matchAll(/name="([^"]+)"/g)].map((m) => m[1]))].slice(0, 40);
    if (/urlencoded/.test(contentType) || /^[^=&\s]+=/.test(body)) return [...new Set([...new URLSearchParams(body).keys()])].slice(0, 40);
  } catch {
    // Corps illisible : on garde seulement son début.
  }
  return undefined;
}

const STUB_PAGE =
  '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Envoi simulé</title></head><body><main><h1>Envoi simulé par auditr</h1><p>Le formulaire n’a pas été transmis : la vraie réponse du serveur n’est pas connue.</p></main></body></html>';

/**
 * Bac à sable : une fois actif, plus rien ne quitte le navigateur qui puisse
 * avoir un effet réel. Toute requête autre que GET, HEAD ou OPTIONS est
 * interceptée (fetch, XHR, envoi de formulaire, sendBeacon), dans la page et
 * ses fenêtres surgissantes, et reçoit une réponse simulée. Les messages
 * envoyés par WebSocket sont retenus. Pendant un envoi (`window`), la
 * navigation GET de la page l'est aussi, sauf si on l'autorise (recherche).
 *
 * Reste actif jusqu'à la fermeture de la session : un script qui réessaierait
 * plus tard ne passe pas non plus.
 */
export class FormSandbox {
  enabled = false;
  readonly intercepted: InterceptedRequest[] = [];
  /** Messages WebSocket du client retenus. */
  wsMessages = 0;
  private held: { route: Route; entry: InterceptedRequest }[] = [];
  private win?: { hold: boolean; allowGet: boolean; respond: SandboxResponse; body?: string };

  constructor(
    private readonly context: BrowserContext,
    private readonly page: Page,
  ) {}

  async enable(): Promise<void> {
    if (this.enabled) return;
    this.enabled = true;
    await this.context.route('**/*', (route) => this.handle(route));
    await this.context.routeWebSocket(/.*/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage(() => {
        this.wsMessages++;
      });
      server.onMessage((m) => ws.send(m));
    });
  }

  /** Ouvre une fenêtre d'envoi : les requêtes interceptées sont retenues (`hold`) jusqu'à `release`. */
  open(opts: { hold: boolean; allowGet: boolean; respond: SandboxResponse; body?: string }) {
    this.win = opts;
  }

  /** Répond aux requêtes retenues et ferme la fenêtre d'envoi. */
  async release(): Promise<void> {
    const held = this.held.splice(0);
    const w = this.win;
    this.win = undefined;
    await Promise.all(held.map(({ route, entry }) => this.answer(route, entry, w?.respond ?? 'network-error', w?.body)));
  }

  get holding(): number {
    return this.held.length;
  }

  private async handle(route: Route) {
    const req = route.request();
    const method = req.method();
    let navigation = false;
    try {
      navigation = req.isNavigationRequest() && req.frame() === this.page.mainFrame();
    } catch {
      // Requête d'un service worker : pas de cadre.
    }
    const blockGet = navigation && method === 'GET' && this.win && !this.win.allowGet;
    if (SAFE.has(method) && !blockGet) return route.fallback();

    const contentType = req.headers()['content-type'] ?? '';
    const body = req.postData();
    const entry: InterceptedRequest = {
      n: this.intercepted.length + 1,
      method,
      url: req.url().length > 300 ? `${req.url().slice(0, 300)}…` : req.url(),
      type: req.resourceType(),
      navigation,
      fields: fieldsOf(body, contentType) ?? (method === 'GET' ? [...new URL(req.url()).searchParams.keys()] : undefined),
      body: body ? (body.length > 300 ? `${body.slice(0, 300)}…` : body) : undefined,
    };
    if (this.intercepted.length < 200) this.intercepted.push(entry);
    if (this.win?.hold) {
      this.held.push({ route, entry });
      return;
    }
    await this.answer(route, entry, this.win?.respond ?? 'network-error', this.win?.body);
  }

  private async answer(route: Route, entry: InterceptedRequest, respond: SandboxResponse, body?: string) {
    entry.answered = respond;
    try {
      if (respond === 'network-error') return await route.abort('failed');
      const status = respond === 'success' ? 200 : 500;
      if (entry.navigation) return await route.fulfill({ status, contentType: 'text/html; charset=utf-8', body: respond === 'success' ? STUB_PAGE : STUB_PAGE.replace('Envoi simulé par auditr', 'Erreur serveur simulée par auditr') });
      // Un corps qui commence par « < » est du HTML (certains formulaires, comme Divi, attendent une page en réponse).
      const html = body?.trimStart().startsWith('<');
      await route.fulfill({ status, contentType: html ? 'text/html; charset=utf-8' : 'application/json', body: body ?? (respond === 'success' ? '{}' : '{"error":"Erreur simulée par auditr"}') });
    } catch {
      // Page fermée ou requête annulée entre-temps.
    }
  }
}
