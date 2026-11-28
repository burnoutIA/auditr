import type { CDPSession } from 'playwright';
import type { Box } from '@auditr/core';

/**
 * Inventaire des écouteurs d'événements de la page, par le protocole
 * DevTools : qui écoute quoi, et dans quel script. Il cible les scripts à
 * examiner pour RGAA 7.3 (contrôle au clavier), 7.4 (changement de contexte),
 * 12.10 (raccourcis d'une seule touche, WCAG 2.1.4) et 10.13 (survol). Des
 * faits : un écouteur `keydown` sur le document n'est pas un défaut en soi ;
 * l'agent le confirme en agissant (inspect_act press).
 */

export interface ListenerElement {
  selector: string;
  tag: string;
  role?: string;
  name?: string;
  focusable?: boolean;
  visible?: boolean;
  box?: Box;
  type?: string;
}

export interface Listener {
  type: string;
  capture: boolean;
  passive: boolean;
  once: boolean;
  script?: string;
  line?: number;
  /** Début du code du gestionnaire. */
  handler?: string;
}

export interface ElementListeners {
  element: ListenerElement;
  listeners: Listener[];
}

export interface ListenerInventory {
  total: number;
  byType: Record<string, number>;
  /** Éléments et types écoutés (balises script exclues). */
  elements: { selector: string; tag: string; types: string[] }[];
  /** Détail des gestionnaires (script, ligne, code) des éléments demandés par `selector`. */
  details: ElementListeners[];
  /** Délégations jQuery (gestionnaires posés sur document pour un sélecteur). */
  jqueryDelegates: { on: string; type: string; selector?: string; namespace?: string; handler: string }[];
  /** Faits à vérifier, critère par critère. */
  flags: {
    /** Touches écoutées sur window, document ou body : raccourcis possibles (12.10, WCAG 2.1.4). */
    pageKeyListeners: { on: string; type: string; script?: string; line?: number }[];
    /** Clic écouté sur un élément qu'on ne peut pas atteindre au clavier (7.3). */
    clickNotFocusable: ListenerElement[];
    /** Survol écouté sans focus sur le même élément (7.3, 10.13). */
    hoverWithoutFocus: ListenerElement[];
    /** Changement écouté sur une liste, une case ou un bouton radio : changement de contexte possible (7.4). */
    changeOnControl: ListenerElement[];
    /** Prise de focus écoutée : changement de contexte au focus possible (7.4). */
    focusHandlers: ListenerElement[];
  };
  note: string;
}

const KEY = new Set(['keydown', 'keyup', 'keypress']);
const CLICK = new Set(['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']);
const HOVER = new Set(['mouseover', 'mouseenter', 'mouseout', 'mouseleave', 'pointerover', 'pointerenter']);
const FOCUS = new Set(['focus', 'focusin', 'blur', 'focusout']);
const CHANGE = new Set(['change', 'input']);
const PAGE_TARGETS = new Set(['window', 'document', 'body', 'html']);

/**
 * `describe` est l'appel de la bibliothèque injectée (`window.__auditr.describe`),
 * passé par la session pour ne pas dupliquer son chargement.
 */
export async function listenerInventory(
  cdp: CDPSession,
  opts: { limit?: number; detailsFor?: string[] } = {},
  jquery: () => Promise<ListenerInventory['jqueryDelegates']>,
): Promise<ListenerInventory> {
  const limit = opts.limit ?? 300;
  // Les scripts déjà chargés sont annoncés à l'activation du débogueur : de quoi nommer le script de chaque gestionnaire.
  const scripts = new Map<string, string>();
  const onScript = (e: { scriptId: string; url: string }) => scripts.set(e.scriptId, e.url);
  cdp.on('Debugger.scriptParsed', onScript);
  await cdp.send('Debugger.enable');
  await cdp.send('DOM.getDocument', { depth: 0 });

  const raw: { owner: 'window' | 'document'; backendNodeId?: number; l: any }[] = [];
  try {
    for (const owner of ['window', 'document'] as const) {
      const { result } = await cdp.send('Runtime.evaluate', { expression: owner, objectGroup: 'auditr-listeners' });
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', {
        objectId: result.objectId!,
        ...(owner === 'document' ? { depth: -1, pierce: true } : {}),
      });
      for (const l of listeners) raw.push({ owner, backendNodeId: (l as any).backendNodeId, l });
    }
  } finally {
    cdp.off('Debugger.scriptParsed', onScript);
    await cdp.send('Debugger.disable').catch(() => undefined);
  }

  // Un nœud par élément : on le décrit une fois.
  const describeCache = new Map<string, ListenerElement>();
  const describe = async (owner: 'window' | 'document', backendNodeId?: number): Promise<ListenerElement> => {
    const key = backendNodeId ? String(backendNodeId) : owner;
    const cached = describeCache.get(key);
    if (cached) return cached;
    let el: ListenerElement = { selector: owner, tag: owner };
    if (backendNodeId) {
      try {
        const { object } = await cdp.send('DOM.resolveNode', { backendNodeId, objectGroup: 'auditr-listeners' });
        const { result } = await cdp.send('Runtime.callFunctionOn', {
          objectId: object.objectId!,
          functionDeclaration: 'function () { return window.__auditr ? window.__auditr.describe(this) : { selector: "", tag: this.nodeName }; }',
          returnByValue: true,
        });
        el = result.value as ListenerElement;
      } catch {
        el = { selector: `nœud ${backendNodeId}`, tag: '?' };
      }
    }
    describeCache.set(key, el);
    return el;
  };

  const byElement = new Map<string, ElementListeners>();
  const byType: Record<string, number> = {};
  for (const { owner, backendNodeId, l } of raw) {
    // Sur document avec depth -1, les écouteurs de document lui-même n'ont pas de backendNodeId différent de la racine.
    const element = await describe(owner, backendNodeId);
    const key = element.selector || `${owner}-${backendNodeId}`;
    const entry = byElement.get(key) ?? { element, listeners: [] };
    entry.listeners.push({
      type: l.type,
      capture: !!l.useCapture,
      passive: !!l.passive,
      once: !!l.once,
      script: scripts.get(l.scriptId) || undefined,
      line: typeof l.lineNumber === 'number' ? l.lineNumber + 1 : undefined,
      handler: typeof l.handler?.description === 'string' ? l.handler.description.replace(/\s+/g, ' ').slice(0, 160) : undefined,
    });
    byElement.set(key, entry);
    byType[l.type] = (byType[l.type] ?? 0) + 1;
    if (byElement.size >= limit) break;
  }
  await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'auditr-listeners' }).catch(() => undefined);

  // Les balises script n'écoutent que leur propre chargement (load, error) : du bruit pour l'accessibilité.
  const elements = [...byElement.values()].filter((e) => e.element.tag !== 'script');
  const wanted = new Set(opts.detailsFor ?? []);
  const has = (e: ElementListeners, set: Set<string>) => e.listeners.some((l) => set.has(l.type));
  const isPage = (e: ElementListeners) => PAGE_TARGETS.has(e.element.tag);
  const isControl = (e: ElementListeners) => e.element.tag === 'select' || (e.element.tag === 'input' && ['checkbox', 'radio'].includes(e.element.type ?? ''));

  return {
    total: raw.length,
    byType,
    elements: elements.slice(0, 150).map((e) => ({ selector: e.element.selector, tag: e.element.tag, types: [...new Set(e.listeners.map((l) => l.type))] })),
    details: elements.filter((e) => wanted.has(e.element.selector)),
    jqueryDelegates: await jquery().catch(() => []),
    flags: {
      pageKeyListeners: elements
        .filter(isPage)
        .flatMap((e) => e.listeners.filter((l) => KEY.has(l.type)).map((l) => ({ on: e.element.selector, type: l.type, script: l.script, line: l.line }))),
      clickNotFocusable: elements
        .filter((e) => !isPage(e) && has(e, CLICK) && e.element.focusable === false && e.element.visible !== false && !['button', 'link'].includes(e.element.role ?? ''))
        .map((e) => e.element)
        .slice(0, 40),
      hoverWithoutFocus: elements
        .filter((e) => !isPage(e) && has(e, HOVER) && !has(e, FOCUS) && e.element.visible !== false)
        .map((e) => e.element)
        .slice(0, 40),
      changeOnControl: elements.filter((e) => isControl(e) && has(e, CHANGE)).map((e) => e.element),
      focusHandlers: elements.filter((e) => !isPage(e) && has(e, FOCUS)).map((e) => e.element).slice(0, 40),
    },
    note: "Écouteurs posés directement (addEventListener, attributs on…). Détail des gestionnaires : rappelle l'outil avec selector. Un gestionnaire délégué (jQuery, React) apparaît sur document ou la racine de l'application : voir jqueryDelegates. Un clic écouté sur un élément non focalisable peut être doublé ailleurs d'un équivalent clavier, et une touche écoutée sur la page n'est un raccourci que si elle agit : vérifie avec inspect_act press.",
  };
}
