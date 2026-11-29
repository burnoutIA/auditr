// Bibliothèque injectée dans la page inspectée (avant ses propres scripts).
// JavaScript simple, sans transpilation : elle tourne dans le navigateur.
// Les collecteurs EXTRAIENT des faits (attributs, textes, positions) ; ils ne
// jugent pas. Le jugement revient à l'IA puis à l'humain.
(() => {
  if (window.__auditr) return;

  const MARK = 'data-auditr-i';

  // ── Appels aux capteurs et permissions, notés dès le chargement ─────────
  // La bibliothèque est injectée avant les scripts de la page : on enveloppe
  // les API qui sollicitent l'appareil ou l'utilisateur, sans changer leur effet.
  const sensorCalls = [];
  const SENSOR_EVENTS = ['devicemotion', 'deviceorientation', 'deviceorientationabsolute'];
  const noteCall = (api, detail) => {
    // Seules les écoutes d'événements de capteurs comptent, pas les autres addEventListener.
    if (api === 'addEventListener' && !SENSOR_EVENTS.includes(detail)) return;
    if (sensorCalls.length < 100) sensorCalls.push({ api: api === 'addEventListener' ? `écoute ${detail}` : api, detail: api === 'addEventListener' ? undefined : detail, atMs: Math.round(performance.now()) });
  };
  const wrap = (obj, name, label, detail) => {
    try {
      const orig = obj && obj[name];
      if (typeof orig !== 'function') return;
      obj[name] = function (...args) {
        noteCall(label, detail ? detail(args) : undefined);
        return orig.apply(this, args);
      };
    } catch {
      // API figée par le navigateur : on renonce à l'observer.
    }
  };
  try {
    if (window.Notification) wrap(Notification, 'requestPermission', 'Notification.requestPermission');
    if (navigator.geolocation) {
      wrap(navigator.geolocation, 'getCurrentPosition', 'geolocation.getCurrentPosition');
      wrap(navigator.geolocation, 'watchPosition', 'geolocation.watchPosition');
    }
    if (navigator.mediaDevices) wrap(navigator.mediaDevices, 'getUserMedia', 'mediaDevices.getUserMedia', (a) => JSON.stringify(a[0] ?? {}).slice(0, 120));
    if (navigator.permissions) wrap(navigator.permissions, 'query', 'permissions.query', (a) => a[0] && a[0].name);
    if (navigator.vibrate) wrap(navigator, 'vibrate', 'navigator.vibrate');
    if (window.PushManager) wrap(PushManager.prototype, 'subscribe', 'PushManager.subscribe');
    for (const api of ['bluetooth', 'usb', 'hid', 'serial']) if (navigator[api]) wrap(navigator[api], 'requestDevice', `${api}.requestDevice`);
    if (window.EventTarget) wrap(EventTarget.prototype, 'addEventListener', 'addEventListener', (a) => a[0]);
    if (screen.orientation) wrap(screen.orientation, 'lock', 'screen.orientation.lock', (a) => a[0]);
    for (const S of ['Accelerometer', 'Gyroscope', 'Magnetometer', 'AmbientLightSensor', 'LinearAccelerationSensor', 'GravitySensor', 'AbsoluteOrientationSensor', 'RelativeOrientationSensor']) {
      if (window[S]) wrap(window[S].prototype, 'start', `${S}.start`);
    }
  } catch {
    // Observation impossible : l'inventaire le dira (aucun appel noté).
  }
  // ── Performances : tâches longues, plus grand affichage, décalages ──────
  const perfLog = { longTasks: [], lcp: undefined, cls: 0 };
  const observe = (type, fn) => {
    try {
      new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true });
    } catch {
      // Type non pris en charge par ce navigateur.
    }
  };
  observe('longtask', (e) => perfLog.longTasks.length < 1000 && perfLog.longTasks.push([Math.round(e.startTime), Math.round(e.duration)]));
  observe('largest-contentful-paint', (e) => (perfLog.lcp = Math.round(e.startTime)));
  observe('layout-shift', (e) => {
    if (!e.hadRecentInput) perfLog.cls += e.value;
  });

  const clean = (s, max = 300) => {
    if (s == null) return undefined;
    const t = String(s).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) + '…' : t;
  };
  const visible = (el) =>
    el.checkVisibility ? el.checkVisibility({ checkVisibilityCSS: true }) : !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return undefined;
    return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
  function selector(el) {
    if (!(el instanceof Element)) return '';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      if (cur.id && document.querySelectorAll('#' + esc(cur.id)).length === 1) {
        parts.unshift('#' + esc(cur.id));
        break;
      }
      let part = cur.localName;
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === cur.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ');
  }
  const idrefText = (el, attr) => {
    const ids = (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean);
    if (!ids.length) return undefined;
    return clean(ids.map((id) => document.getElementById(id)?.textContent || `[id introuvable : ${id}]`).join(' '));
  };
  const context = (el) => {
    const c = el.parentElement?.closest('p, li, td, th, dd, figcaption, h1, h2, h3, h4, h5, h6, label, legend, blockquote, section, article, nav');
    return clean(c?.innerText, 200);
  };
  const ariaHidden = (el) => !!el.closest('[aria-hidden="true"]');

  let counter = 0;
  function unmarkAll() {
    document.querySelectorAll(`[${MARK}]`).forEach((e) => e.removeAttribute(MARK));
    counter = 0;
  }
  /** Marque l'élément pour que Node retrouve son nœud d'accessibilité (CDP). */
  function mark(el) {
    const i = String(++counter);
    el.setAttribute(MARK, i);
    return i;
  }
  const base = (el) => ({ i: mark(el), tag: el.localName, selector: selector(el), visible: visible(el), box: box(el) });

  // ── Collecteurs ────────────────────────────────────────────────────────

  function page() {
    const metaViewport = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || undefined;
    const refresh = document.querySelector('meta[http-equiv="refresh" i]')?.getAttribute('content') || undefined;
    const DOC = /\.(pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|epub)(\?|#|$)/i;
    return {
      url: location.href,
      title: document.title,
      doctype: document.doctype ? `<!DOCTYPE ${document.doctype.name}${document.doctype.publicId ? ` PUBLIC "${document.doctype.publicId}"` : ''}>` : null,
      lang: document.documentElement.getAttribute('lang'),
      xmlLang: document.documentElement.getAttribute('xml:lang'),
      dir: document.documentElement.getAttribute('dir'),
      metaViewport,
      metaRefresh: refresh,
      langChanges: [...document.querySelectorAll('body [lang], body [xml\\:lang]')].slice(0, 80).map((el) => ({
        ...base(el),
        lang: el.getAttribute('lang') ?? el.getAttribute('xml:lang'),
        text: clean(el.innerText, 160),
      })),
      dirChanges: [...document.querySelectorAll('body [dir]')].slice(0, 40).map((el) => ({ selector: selector(el), dir: el.getAttribute('dir'), text: clean(el.innerText, 120) })),
      documents: [...document.querySelectorAll('a[href]')].filter((a) => DOC.test(a.getAttribute('href'))).slice(0, 60).map((a) => ({
        selector: selector(a),
        href: a.href,
        text: clean(a.innerText, 160),
        title: a.getAttribute('title') || undefined,
      })),
      newWindows: [...document.querySelectorAll('a[target="_blank"], form[target="_blank"]')].length,
      presentationalTags: Object.fromEntries(
        ['b', 'i', 'u', 's', 'center', 'font', 'big', 'small', 'br', 'strike', 'tt', 'blink', 'marquee']
          .map((t) => [t, document.getElementsByTagName(t).length])
          .filter(([, n]) => n),
      ),
      counts: { elements: document.getElementsByTagName('*').length, scripts: document.scripts.length, styleSheets: document.styleSheets.length },
    };
  }

  function images() {
    const list = [...document.querySelectorAll('img, svg, [role="img"], input[type="image"], area, canvas, object, embed')].filter(
      (el) => !(el.localName === 'svg' && el.parentElement?.closest('svg, [role="img"]')),
    );
    return list.slice(0, 300).map((el) => {
      const link = el.closest('a[href], button, [role="link"], [role="button"]');
      const figure = el.closest('figure, [role="figure"], [role="group"]');
      return {
        ...base(el),
        src: el.currentSrc || el.getAttribute('src') || el.getAttribute('data') || el.querySelector?.('use')?.getAttribute('href') || undefined,
        alt: el.hasAttribute('alt') ? el.getAttribute('alt') : null,
        role: el.getAttribute('role') || undefined,
        ariaHidden: ariaHidden(el),
        ariaLabel: el.getAttribute('aria-label') ?? undefined,
        ariaLabelledby: idrefText(el, 'aria-labelledby'),
        ariaDescribedby: idrefText(el, 'aria-describedby'),
        title: el.getAttribute('title') ?? undefined,
        svgTitle: el.localName === 'svg' ? clean(el.querySelector('title')?.textContent) : undefined,
        svgDesc: el.localName === 'svg' ? clean(el.querySelector('desc')?.textContent) : undefined,
        focusable: el.localName === 'svg' ? el.getAttribute('focusable') : undefined,
        size: el.naturalWidth ? { natural: [el.naturalWidth, el.naturalHeight] } : undefined,
        inControl: link ? { tag: link.localName, selector: selector(link), text: clean(link.innerText, 160), ariaLabel: link.getAttribute('aria-label') ?? undefined } : undefined,
        figure: figure
          ? {
              tag: figure.localName,
              role: figure.getAttribute('role') || undefined,
              ariaLabel: figure.getAttribute('aria-label') ?? undefined,
              ariaLabelledby: idrefText(figure, 'aria-labelledby'),
              caption: clean(figure.querySelector('figcaption')?.innerText, 200),
            }
          : undefined,
        context: context(el),
      };
    });
  }

  const headingLevel = (el) => Number(el.getAttribute('aria-level')) || Number(el.localName.slice(1)) || undefined;
  function headings() {
    const list = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')].map((el) => ({
      ...base(el),
      level: headingLevel(el),
      role: el.getAttribute('role') || undefined,
      text: clean(el.innerText, 200),
      ariaHidden: ariaHidden(el),
    }));
    // Textes qui ont l'air de titres sans en être (9.1.3).
    const bodySize = parseFloat(getComputedStyle(document.body).fontSize) || 16;
    const candidates = [];
    for (const el of document.querySelectorAll('body p, body div, body span, body strong, body b, body dt, body td, body li')) {
      if (candidates.length >= 30) break;
      if (el.closest('h1,h2,h3,h4,h5,h6,[role="heading"],a,button,label,legend,caption,th,nav')) continue;
      if ([...el.children].some((c) => getComputedStyle(c).display !== 'inline')) continue;
      const text = clean(el.innerText, 140);
      if (!text || text.length > 120 || !visible(el)) continue;
      const s = getComputedStyle(el);
      const size = parseFloat(s.fontSize);
      const weight = Number(s.fontWeight) || 400;
      const blockish = /block|flex|grid|table-cell|list-item/.test(s.display) || el.parentElement?.firstElementChild === el;
      if (size >= bodySize * 1.3 || (weight >= 600 && size >= bodySize * 1.15) || (weight >= 700 && blockish && text.length <= 80)) {
        candidates.push({ ...base(el), text, fontSize: Math.round(size), fontWeight: weight });
      }
    }
    return { headings: list, lookLikeHeadings: candidates };
  }

  const LANDMARKS = 'header, nav, main, footer, aside, search, form, section, [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"], [role="complementary"], [role="search"], [role="form"], [role="region"]';
  const FOCUSABLE = 'a[href], area[href], button, input:not([type="hidden"]), select, textarea, iframe, [tabindex], [contenteditable="true"], summary, audio[controls], video[controls]';
  function structure() {
    const landmarks = [...document.querySelectorAll(LANDMARKS)]
      .filter((el) => !(el.localName === 'section' || el.localName === 'form') || el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || el.getAttribute('role'))
      .map((el) => ({
        ...base(el),
        role: el.getAttribute('role') || undefined,
        name: el.getAttribute('aria-label') ?? idrefText(el, 'aria-labelledby'),
        nestedIn: selector(el.parentElement?.closest(LANDMARKS)) || undefined,
      }));
    const focusables = [...document.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled && el.tabIndex >= 0);
    const firstLinks = focusables.slice(0, 6).map((el) => {
      const href = el.getAttribute('href') || '';
      const target = href.startsWith('#') && href.length > 1 ? document.getElementById(decodeURIComponent(href.slice(1))) : null;
      return {
        selector: selector(el),
        text: clean(el.innerText || el.getAttribute('aria-label'), 120),
        href: href || undefined,
        anchorTarget: href.startsWith('#') ? (target ? { selector: selector(target), tag: target.localName, role: target.getAttribute('role') || undefined } : 'introuvable') : undefined,
        visibleAtRest: visible(el) && (el.getBoundingClientRect().width > 1),
      };
    });
    const positiveTabindex = [...document.querySelectorAll('[tabindex]')].filter((el) => el.tabIndex > 0).map((el) => ({ selector: selector(el), tabindex: el.tabIndex }));
    const lists = {
      ul: document.querySelectorAll('ul').length,
      ol: document.querySelectorAll('ol').length,
      dl: document.querySelectorAll('dl').length,
      roleList: document.querySelectorAll('[role="list"]').length,
    };
    // Suites de lignes qui ressemblent à une liste sans en être une (9.3).
    const BULLET = /^\s*([•·▪◦‣\-–—*]|\d+[.)])\s+\S/;
    const fakeLists = [];
    for (const parent of document.querySelectorAll('body div, body p, body td, body section, body article')) {
      if (fakeLists.length >= 15 || parent.closest('ul, ol, dl, [role="list"]')) continue;
      const lines = (parent.innerText || '').split('\n').filter((l) => l.trim());
      const own = [...parent.children].every((c) => ['br', 'span', 'a', 'strong', 'em', 'b', 'i', 'p', 'div'].includes(c.localName));
      const bullets = lines.filter((l) => BULLET.test(l)).length;
      if (own && bullets >= 2 && bullets >= lines.length / 2 && lines.length <= 30 && visible(parent)) {
        fakeLists.push({ ...base(parent), lines: lines.slice(0, 6).map((l) => clean(l, 80)) });
      }
    }
    return {
      landmarks,
      firstFocusables: firstLinks,
      positiveTabindex,
      lists,
      fakeLists,
      quotes: { blockquote: document.querySelectorAll('blockquote').length, q: document.querySelectorAll('q').length },
      ariaHiddenWithFocusable: [...document.querySelectorAll('[aria-hidden="true"]')]
        .filter((el) => el.matches(FOCUSABLE) || el.querySelector(FOCUSABLE))
        .slice(0, 20)
        .map((el) => selector(el)),
    };
  }

  function links() {
    return [...document.querySelectorAll('a[href], area[href], [role="link"]')].slice(0, 400).map((el) => ({
      ...base(el),
      text: clean(el.innerText, 200),
      href: el.href || el.getAttribute('href') || undefined,
      title: el.getAttribute('title') ?? undefined,
      ariaLabel: el.getAttribute('aria-label') ?? undefined,
      ariaLabelledby: idrefText(el, 'aria-labelledby'),
      ariaDescribedby: idrefText(el, 'aria-describedby'),
      images: [...el.querySelectorAll('img, svg, [role="img"]')].map((i) => (i.getAttribute('alt') ?? i.getAttribute('aria-label') ?? clean(i.querySelector?.('title')?.textContent)) ?? null),
      target: el.getAttribute('target') || undefined,
      context: context(el),
      heading: clean(
        (() => {
          // Titre le plus proche avant le lien (contexte 6.1).
          let n = el;
          while (n && n !== document.body) {
            let p = n.previousElementSibling;
            while (p) {
              if (/^h[1-6]$/.test(p.localName)) return p.innerText;
              const h = p.querySelector?.('h1,h2,h3,h4,h5,h6');
              if (h) return [...p.querySelectorAll('h1,h2,h3,h4,h5,h6')].pop().innerText;
              p = p.previousElementSibling;
            }
            n = n.parentElement;
          }
          return undefined;
        })(),
        120,
      ),
    }));
  }

  const FIELD = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), select, textarea, [role="textbox"], [role="combobox"], [role="listbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [role="spinbutton"], [role="searchbox"], [contenteditable="true"]';
  function forms() {
    const fields = [...document.querySelectorAll(FIELD)].slice(0, 200).map((el) => {
      const labels = el.labels ? [...el.labels] : [];
      const fieldset = el.closest('fieldset');
      const group = el.closest('[role="group"], [role="radiogroup"]');
      return {
        ...base(el),
        type: el.getAttribute('type') || undefined,
        role: el.getAttribute('role') || undefined,
        id: el.id || undefined,
        name: el.getAttribute('name') || undefined,
        labels: labels.map((l) => ({ text: clean(l.innerText, 160), box: box(l), selector: selector(l) })),
        ariaLabel: el.getAttribute('aria-label') ?? undefined,
        ariaLabelledby: idrefText(el, 'aria-labelledby'),
        ariaDescribedby: idrefText(el, 'aria-describedby'),
        placeholder: el.getAttribute('placeholder') ?? undefined,
        title: el.getAttribute('title') ?? undefined,
        required: el.required || el.getAttribute('aria-required') === 'true' || undefined,
        ariaInvalid: el.getAttribute('aria-invalid') ?? undefined,
        autocomplete: el.getAttribute('autocomplete') ?? undefined,
        fieldset: fieldset ? { selector: selector(fieldset), legend: clean(fieldset.querySelector('legend')?.innerText, 160) } : undefined,
        group: group ? { role: group.getAttribute('role'), name: group.getAttribute('aria-label') ?? idrefText(group, 'aria-labelledby') } : undefined,
        options: el.localName === 'select' ? { count: el.options.length, optgroups: el.querySelectorAll('optgroup').length } : undefined,
      };
    });
    const buttons = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="reset"], input[type="image"], [role="button"]')]
      .slice(0, 200)
      .map((el) => ({
        ...base(el),
        type: el.getAttribute('type') || undefined,
        text: clean(el.innerText, 160),
        value: el.localName === 'input' ? el.value : undefined,
        ariaLabel: el.getAttribute('aria-label') ?? undefined,
        ariaLabelledby: idrefText(el, 'aria-labelledby'),
        title: el.getAttribute('title') ?? undefined,
        inForm: !!el.closest('form'),
      }));
    return { forms: document.forms.length, fields, buttons };
  }

  function tables() {
    return [...document.querySelectorAll('table, [role="table"], [role="grid"], [role="treegrid"]')].slice(0, 50).map((t) => {
      const rows = [...t.querySelectorAll('tr, [role="row"]')].filter((r) => r.closest('table, [role="table"], [role="grid"], [role="treegrid"]') === t);
      const cells = (r) => [...r.children].filter((c) => /^(td|th)$/.test(c.localName) || /cell|header/.test(c.getAttribute('role') || ''));
      const ths = [...t.querySelectorAll('th, [role="columnheader"], [role="rowheader"]')];
      return {
        ...base(t),
        role: t.getAttribute('role') || undefined,
        caption: clean(t.querySelector('caption')?.innerText, 200),
        ariaLabel: t.getAttribute('aria-label') ?? undefined,
        ariaLabelledby: idrefText(t, 'aria-labelledby'),
        ariaDescribedby: idrefText(t, 'aria-describedby'),
        summary: t.getAttribute('summary') ?? undefined,
        rows: rows.length,
        cols: Math.max(0, ...rows.map((r) => cells(r).reduce((n, c) => n + (Number(c.getAttribute('colspan')) || 1), 0))),
        headers: { th: ths.length, withScope: ths.filter((h) => h.hasAttribute('scope')).map((h) => h.getAttribute('scope')), withId: ths.filter((h) => h.id).length },
        cellsWithHeadersAttr: t.querySelectorAll('td[headers], th[headers]').length,
        spans: t.querySelectorAll('[colspan], [rowspan]').length,
        thead: !!t.querySelector('thead'),
        nestedTables: t.querySelectorAll('table').length,
        preview: rows.slice(0, 4).map((r) => cells(r).slice(0, 6).map((c) => `${c.localName === 'th' ? '[th] ' : ''}${clean(c.innerText, 40) ?? ''}`)),
      };
    });
  }

  function frames() {
    return [...document.querySelectorAll('iframe, frame')].map((el) => ({
      ...base(el),
      title: el.getAttribute('title') ?? undefined,
      src: el.src || el.getAttribute('src') || undefined,
      ariaHidden: ariaHidden(el),
      ariaLabel: el.getAttribute('aria-label') ?? undefined,
    }));
  }

  function media() {
    const MEDIA_SRC = /youtube|youtu\.be|vimeo|dailymotion|soundcloud|spotify|podcast|\.mp4|\.mp3|\.webm|\.ogg/i;
    const items = [
      ...document.querySelectorAll('video, audio'),
      ...[...document.querySelectorAll('iframe, object, embed')].filter((el) => MEDIA_SRC.test(el.src || el.getAttribute('data') || '')),
    ];
    return {
      media: items.slice(0, 50).map((el) => ({
        ...base(el),
        src: el.currentSrc || el.src || el.getAttribute('data') || undefined,
        controls: el.controls ?? undefined,
        autoplay: el.autoplay || /autoplay=1/.test(el.src || '') || undefined,
        muted: el.muted ?? undefined,
        loop: el.loop ?? undefined,
        paused: el.paused ?? undefined,
        duration: Number.isFinite(el.duration) ? Math.round(el.duration) : undefined,
        tracks: el.textTracks ? [...el.querySelectorAll('track')].map((t) => ({ kind: t.kind, srclang: t.srclang, label: t.label })) : undefined,
        title: el.getAttribute('title') ?? el.getAttribute('aria-label') ?? undefined,
        context: context(el),
      })),
      motion: {
        runningAnimations: document.getAnimations ? document.getAnimations().filter((a) => a.playState === 'running').length : undefined,
        gifs: [...document.images].filter((i) => /\.gif(\?|$)/i.test(i.currentSrc || i.src)).length,
        marquee: document.querySelectorAll('marquee, blink').length,
        carousels: [...document.querySelectorAll('[aria-roledescription*="carousel" i], [class*="carousel" i], [class*="slider" i], [class*="swiper" i]')]
          .slice(0, 10)
          .map((el) => ({ selector: selector(el), box: box(el) })),
      },
    };
  }

  // ── Outils pour l'inspection dynamique ─────────────────────────────────

  function focused() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      selector: selector(el),
      tag: el.localName,
      role: el.getAttribute('role') || undefined,
      name: clean(idrefText(el, 'aria-labelledby') || el.getAttribute('aria-label') || (el.labels && el.labels[0]?.innerText) || el.innerText || el.value || el.getAttribute('alt') || el.getAttribute('title'), 120),
      tabindex: el.getAttribute('tabindex') ?? undefined,
      type: el.getAttribute('type') || undefined,
      box: box(el),
      viewportBox: { x: r.left, y: r.top, width: r.width, height: r.height },
      inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth,
      outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`,
      inIframe: el.localName === 'iframe',
    };
  }
  let lastFocus = null;
  function blurActive() {
    lastFocus = document.activeElement;
    lastFocus?.blur?.();
  }
  function refocus() {
    lastFocus?.focus?.({ preventScroll: true });
  }

  function overflow() {
    const w = document.documentElement.clientWidth;
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      if (offenders.length >= 20) break;
      const r = el.getBoundingClientRect();
      if (r.right > w + 1 && r.width > 0 && visible(el) && !el.closest('[aria-hidden="true"]')) {
        // Garde l'élément le plus haut dans l'arbre parmi les fautifs.
        if (!offenders.some((o) => o.el.contains(el))) offenders.push({ el, r });
      }
    }
    return {
      viewportWidth: w,
      scrollWidth: document.documentElement.scrollWidth,
      horizontalScroll: document.documentElement.scrollWidth > w + 1,
      offenders: offenders.map(({ el, r }) => ({ selector: selector(el), tag: el.localName, right: Math.round(r.right), width: Math.round(r.width), text: clean(el.innerText, 80) })),
    };
  }

  const SPACING_ID = 'auditr-text-spacing';
  function textSpacing(on) {
    document.getElementById(SPACING_ID)?.remove();
    if (!on) return;
    const st = document.createElement('style');
    st.id = SPACING_ID;
    // WCAG 1.4.12 / RGAA 10.12
    st.textContent = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
    document.head.appendChild(st);
  }
  function clipped() {
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      if (out.length >= 30) break;
      if (!el.innerText || !visible(el)) continue;
      const s = getComputedStyle(el);
      const hidesY = /hidden|clip/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2;
      const hidesX = /hidden|clip/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 2;
      const ellipsis = s.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 2;
      if (hidesY || hidesX || ellipsis) out.push({ selector: selector(el), text: clean(el.innerText, 80), box: box(el), how: ellipsis ? 'ellipsis' : hidesY ? 'vertical' : 'horizontal' });
    }
    return out;
  }

  let strippedStyles = null;
  function stripCss(on) {
    if (on && !strippedStyles) {
      strippedStyles = { sheets: [], attrs: [] };
      for (const sh of document.styleSheets) {
        if (!sh.disabled) {
          sh.disabled = true;
          strippedStyles.sheets.push(sh);
        }
      }
      for (const el of document.querySelectorAll('[style]')) {
        strippedStyles.attrs.push([el, el.getAttribute('style')]);
        el.removeAttribute('style');
      }
    } else if (!on && strippedStyles) {
      strippedStyles.sheets.forEach((sh) => (sh.disabled = false));
      strippedStyles.attrs.forEach(([el, v]) => el.setAttribute('style', v));
      strippedStyles = null;
    }
  }

  /**
   * Ce que la page doit au CSS (RGAA 10.3), relevé styles actifs :
   * - `reordered` : blocs de texte affichés au-dessus d'un bloc qui les précède
   *   dans le code, dans la même colonne (ordre visuel ≠ ordre de lecture sans CSS) ;
   * - `reorderingRules` : conteneurs à `order`, `*-reverse` ou placement de grille ;
   * - `generatedText` : texte produit par `::before` / `::after`, perdu sans CSS
   *   (`icon` : caractère d'une police d'icônes) ;
   * - `backgroundImages` : images de fond d'éléments sans texte, perdues sans CSS.
   */
  function cssDependence(limit = 30) {
    const shown = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.opacity !== '0';
    };
    // Blocs de texte : parents directs des nœuds texte non vides, dans l'ordre du code.
    const blocks = [];
    const seen = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || seen.has(el) || !n.textContent.trim() || el.closest('script,style,noscript,template')) continue;
      seen.add(el);
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      blocks.push({ el, top: r.top + scrollY, bottom: r.bottom + scrollY, left: r.left, right: r.right });
    }
    const reordered = [];
    let count = 0;
    for (let i = 0; i < blocks.length; i++) {
      const a = blocks[i];
      // Le bloc suivant dans le code qui remonte nettement au-dessus de a, dans la même colonne.
      for (let j = i + 1; j < Math.min(blocks.length, i + 60); j++) {
        const b = blocks[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const sameColumn = Math.min(a.right, b.right) - Math.max(a.left, b.left) > Math.min(a.right - a.left, b.right - b.left) * 0.5;
        if (sameColumn && b.bottom < a.top - 10) {
          count++;
          if (reordered.length < limit) reordered.push({ first: { selector: selector(a.el), text: a.el.textContent.trim().slice(0, 60), top: Math.round(a.top) }, shownAbove: { selector: selector(b.el), text: b.el.textContent.trim().slice(0, 60), top: Math.round(b.top) } });
          break;
        }
      }
    }
    const reorderingRules = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (reorderingRules.length >= limit) break;
      const cs = getComputedStyle(el);
      const why = [];
      if (/reverse/.test(cs.flexDirection) && cs.display.includes('flex')) why.push(`flex-direction: ${cs.flexDirection}`);
      if (cs.order !== '0' && el.parentElement && getComputedStyle(el.parentElement).display.match(/flex|grid/)) why.push(`order: ${cs.order}`);
      if (cs.display.includes('grid') && /dense/.test(cs.gridAutoFlow)) why.push(`grid-auto-flow: ${cs.gridAutoFlow}`);
      if (why.length && shown(el) && el.textContent.trim()) reorderingRules.push({ selector: selector(el), rules: why, text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 80) });
    }
    const generatedText = [];
    const backgroundImages = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (!shown(el)) continue;
      for (const pseudo of ['::before', '::after']) {
        if (generatedText.length >= limit) break;
        const c = getComputedStyle(el, pseudo).content;
        if (!c || c === 'none' || c === 'normal' || !/^["']/.test(c)) continue;
        const t = c.slice(1, -1).replace(/\\[0-9a-f]{1,6}\s?/gi, (m) => String.fromCodePoint(parseInt(m.slice(1), 16)));
        if (!t.trim()) continue;
        const icon = /^[\u{e000}-\u{f8ff}\u{f0000}-\u{ffffd}\s]+$/u.test(t);
        if (!icon && !/[\p{L}\p{N}]/u.test(t)) continue;
        generatedText.push({ selector: selector(el), pseudo, text: icon ? undefined : t.slice(0, 80), icon, elementText: el.textContent.trim().slice(0, 60) || undefined, name: el.getAttribute('aria-label') || undefined });
      }
      if (backgroundImages.length < limit && /url\(/.test(getComputedStyle(el).backgroundImage) && !el.textContent.trim() && !el.querySelector('img,svg')) {
        const r = el.getBoundingClientRect();
        if (r.width >= 16 && r.height >= 16) {
          const ctl = el.closest('a,button,[role=button],[role=link]');
          backgroundImages.push({ selector: selector(el), size: `${Math.round(r.width)}×${Math.round(r.height)}`, inControl: !!ctl, controlName: ctl ? (ctl.getAttribute('aria-label') || ctl.textContent.trim().slice(0, 60) || undefined) : undefined, role: el.getAttribute('role') || undefined, label: el.getAttribute('aria-label') || el.getAttribute('title') || undefined });
        }
      }
    }
    return { textBlocks: blocks.length, reorderedCount: count, reordered, reorderingRules, generatedText, backgroundImages };
  }

  /**
   * Faits utiles à l'écoconception : images (taille d'origine et affichée),
   * polices chargées, cadres, appels aux capteurs. Le poids de chaque fichier
   * vient du journal réseau, côté Node.
   */
  function sobriety() {
    const vw = innerWidth;
    const vh = innerHeight;
    const imgs = [...document.images].slice(0, 300).map((el) => {
      const r = el.getBoundingClientRect();
      return {
        selector: selector(el),
        box: box(el),
        src: el.currentSrc || el.src || undefined,
        natural: [el.naturalWidth, el.naturalHeight],
        rendered: [Math.round(r.width), Math.round(r.height)],
        responsive: !!el.getAttribute('srcset') || el.parentElement?.localName === 'picture',
        loading: el.getAttribute('loading') || undefined,
        visible: visible(el),
        firstScreen: r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw,
      };
    });
    const fonts = [];
    if (document.fonts) {
      document.fonts.forEach((f) => {
        if (f.status === 'loaded') fonts.push({ family: f.family.replace(/^["']|["']$/g, ''), weight: String(f.weight), style: f.style });
      });
    }
    return {
      dpr: devicePixelRatio || 1,
      viewport: [vw, vh],
      images: imgs,
      inlineSvg: document.querySelectorAll('svg').length,
      fonts,
      iframes: [...document.querySelectorAll('iframe')].slice(0, 30).map((f) => ({ selector: selector(f), src: f.src || undefined, loading: f.getAttribute('loading') || undefined, box: box(f) })),
      sensors: sensorCalls.slice(),
      serviceWorker: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
    };
  }


  // ── Performances du chargement ─────────────────────────────────────────

  function perf() {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    const tasks = perfLog.longTasks;
    const fcpAt = fcp ? fcp.startTime : 0;
    const r = (v) => (v == null ? undefined : Math.round(v));
    return {
      ttfbMs: r(nav && nav.responseStart),
      domContentLoadedMs: r(nav && nav.domContentLoadedEventEnd),
      loadMs: r(nav && nav.loadEventEnd),
      fcpMs: r(fcp && fcp.startTime),
      lcpMs: perfLog.lcp,
      cls: Math.round(perfLog.cls * 1000) / 1000,
      longTasks: {
        count: tasks.length,
        totalMs: tasks.reduce((a, [, d]) => a + d, 0),
        longestMs: tasks.reduce((a, [, d]) => Math.max(a, d), 0),
        // Temps de blocage total (TBT) : la part au-delà de 50 ms de chaque tâche après le premier affichage.
        blockingMs: tasks.filter(([s]) => s >= fcpAt).reduce((a, [, d]) => a + Math.max(0, d - 50), 0),
        lastEndMs: tasks.reduce((a, [s, d]) => Math.max(a, s + d), 0) || undefined,
      },
      jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e5) / 10 : undefined,
    };
  }

  // ── Textes visibles et état d'un formulaire ────────────────────────────

  const LIVE = '[aria-live]:not([aria-live="off"]), [role="alert"], [role="status"], [role="log"], output';
  /** Les textes visibles de la page, bloc par bloc : comparés avant et après une action, ils montrent ce qui apparaît. */
  function textSnapshot() {
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      if (out.length >= 3000) break;
      if (/^(script|style|noscript|template|svg)$/.test(el.localName)) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ');
      const text = clean(own, 200);
      if (!text || !visible(el)) continue;
      out.push({ selector: selector(el), text, box: box(el), live: !!el.closest(LIVE) || undefined });
    }
    // Valeurs des boutons (input type=submit) : leur libellé change parfois pendant l'envoi.
    for (const el of document.querySelectorAll('input[type="submit"], input[type="button"]')) {
      if (el.value && visible(el)) out.push({ selector: selector(el), text: clean(el.value, 200), box: box(el) });
    }
    return out;
  }

  function formState(sel) {
    const target = sel ? document.querySelector(sel) : null;
    const form = (target && (target.localName === 'form' ? target : target.form || target.closest('form'))) || null;
    const scope = form || document;
    const fields = [...scope.querySelectorAll('input:not([type="hidden"]), select, textarea')].slice(0, 60).map((el) => ({
      selector: selector(el),
      name: el.name || undefined,
      type: el.type || el.localName,
      label: clean((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.placeholder, 80),
      required: el.required || el.getAttribute('aria-required') === 'true' || undefined,
      valid: el.willValidate ? el.validity.valid : undefined,
      // Message de la bulle native du navigateur (hors DOM, non captée par l'image).
      validationMessage: el.validationMessage || undefined,
      ariaInvalid: el.getAttribute('aria-invalid') || undefined,
      describedBy: idrefText(el, 'aria-describedby'),
      errorMessage: idrefText(el, 'aria-errormessage'),
      value: el.type === 'password' ? (el.value ? '••••' : '') : clean(el.value, 60) || undefined,
    }));
    const busy = [];
    for (const el of scope.querySelectorAll('[aria-busy="true"], [role="progressbar"], progress, button:disabled, input[type="submit"]:disabled, [aria-disabled="true"]')) {
      if (busy.length < 20 && visible(el)) busy.push({ selector: selector(el), tag: el.localName, why: el.getAttribute('aria-busy') === 'true' ? 'aria-busy' : el.matches('[role="progressbar"], progress') ? 'progressbar' : 'désactivé', text: clean(el.innerText || el.value, 60) });
    }
    // Indice seulement : un nom de classe qui évoque une attente.
    for (const el of document.querySelectorAll('[class*="spin" i], [class*="loader" i], [class*="loading" i]')) {
      if (busy.length < 20 && visible(el)) busy.push({ selector: selector(el), tag: el.localName, why: 'classe', text: clean(el.innerText, 60) });
    }
    return {
      form: form ? { selector: selector(form), method: (form.getAttribute('method') || 'get').toLowerCase(), action: form.action || undefined, novalidate: form.noValidate || undefined } : undefined,
      fields,
      liveRegions: [...document.querySelectorAll(LIVE)].slice(0, 20).map((el) => ({ selector: selector(el), role: el.getAttribute('role') || undefined, live: el.getAttribute('aria-live') || undefined, text: clean(el.innerText, 200) })),
      busy,
      serviceWorker: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
    };
  }

  /** Règles CSS conditionnées par l'orientation de l'écran (RGAA 13.9). */
  function orientationRules() {
    const out = [];
    const walk = (rules, media) => {
      for (const r of rules) {
        if (out.length >= 30) return;
        const cond = r.media ? r.media.mediaText : r.conditionText;
        if (r.cssRules && cond !== undefined) walk(r.cssRules, /orientation/.test(cond) ? cond : media);
        else if (media && r.selectorText) out.push({ media, selector: clean(r.selectorText, 120), hides: /display:\s*none|visibility:\s*hidden/.test(r.cssText) || undefined, rotates: /rotate/.test(r.cssText) || undefined });
      }
    };
    for (const sh of document.styleSheets) {
      try {
        walk(sh.cssRules, /orientation/.test(sh.media.mediaText) ? sh.media.mediaText : undefined);
      } catch {
        // Feuille d'une autre origine : règles illisibles.
      }
    }
    return out;
  }

  // ── Navigation, pour comparer les pages entre elles ────────────────────

  const NAV_REGIONS = 'header, nav, footer, aside, search, [role="banner"], [role="navigation"], [role="contentinfo"], [role="complementary"], [role="search"]';
  const HELP = /\b(contact|contacter|nous [ée]crire|aide|help|faq|questions fr[ée]quentes|assistance|support|chat)\b/i;
  const linkPath = (a) => {
    const raw = a.getAttribute('href') || '';
    // Ancre ou script : pas une destination ; le nom distinguera ces liens.
    if (raw.startsWith('#') || /^javascript:/i.test(raw)) return raw.startsWith('#') ? raw : 'javascript:';
    try {
      const u = new URL(a.href, location.href);
      return u.origin === location.origin ? u.pathname.replace(/\/$/, '') + u.search + u.hash || '/' : u.href;
    } catch {
      return a.getAttribute('href') || '';
    }
  };
  const accName = (el) => clean(idrefText(el, 'aria-labelledby') || el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || (el.querySelector('img[alt]') && el.querySelector('img[alt]').getAttribute('alt')), 120);
  /**
   * Régions de navigation de la page (en-tête, menus, pied, recherche) et
   * groupes de liens hors du contenu principal, dans l'ordre du code, avec
   * leur position et leurs liens ; liens d'aide ; tous les liens et leur nom.
   * Pour comparer les pages d'un ensemble (RGAA 12.2, WCAG 3.2.3, 3.2.4, 3.2.6).
   */
  function navigation() {
    const all = [...document.querySelectorAll('body *')];
    const order = new Map(all.map((el, i) => [el, i]));
    const regions = [];
    const take = (el, kind) => {
      if (regions.some((r) => r.el === el)) return;
      // Tous les liens, sous-menus repliés compris : ils font partie de la navigation.
      const links = [...el.querySelectorAll('a[href]')];
      regions.push({ el, kind, links });
    };
    for (const el of document.querySelectorAll(NAV_REGIONS)) {
      if (el.closest('main, [role="main"]') && !el.matches('nav, [role="navigation"], search, [role="search"]')) continue;
      const role = el.getAttribute('role');
      const kind = role || { header: 'banner', nav: 'navigation', footer: 'contentinfo', aside: 'complementary', search: 'search' }[el.localName];
      take(el, kind);
    }
    // Groupes d'au moins 3 liens hors du contenu principal et des régions déjà relevées : menus sans balise nav.
    for (const list of document.querySelectorAll('ul, ol, [role="menubar"], [role="menu"]')) {
      if (list.closest('main, [role="main"]') || regions.some((r) => r.el.contains(list))) continue;
      if (list.querySelectorAll('a[href]').length >= 3 && !regions.some((r) => list.contains(r.el))) take(list, 'link-group');
    }
    regions.sort((a, b) => order.get(a.el) - order.get(b.el));
    const out = regions.slice(0, 30).map((r, i) => ({
      n: i + 1,
      kind: r.kind,
      selector: selector(r.el),
      label: r.el.getAttribute('aria-label') || idrefText(r.el, 'aria-labelledby') || undefined,
      nestedIn: (() => {
        const p = regions.find((o) => o.el !== r.el && o.el.contains(r.el));
        return p ? selector(p.el) : undefined;
      })(),
      box: box(r.el),
      visible: visible(r.el),
      links: r.links.slice(0, 80).map((a) => ({ name: accName(a), path: linkPath(a) })),
    }));
    const help = [...document.querySelectorAll('a[href], button')]
      .filter((el) => HELP.test(accName(el) || '') && visible(el))
      .slice(0, 20)
      .map((el) => ({ name: accName(el), path: el.localName === 'a' ? linkPath(el) : undefined, selector: selector(el), box: box(el), inMain: !!el.closest('main, [role="main"]') }));
    const focusables = [...document.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled && el.tabIndex >= 0);
    const helpOrder = help.map((h) => focusables.findIndex((f) => selector(f) === h.selector));
    const pageLinks = [...document.querySelectorAll('a[href]')].slice(0, 600).map((a) => ({ name: accName(a), path: linkPath(a) }));
    return { url: location.href, title: document.title, // Hauteur réelle : certains gabarits font défiler un conteneur, et scrollHeight ne vaut alors que la fenêtre.
      docHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, ...out.map((r) => (r.box ? r.box.y + r.box.height : 0))),
      regions: out, help: help.map((h, i) => ({ ...h, focusIndex: helpOrder[i] })), links: pageLinks };
  }

  // ── Écouteurs d'événements : description des éléments, délégations jQuery ──

  /** Ce qu'il faut savoir d'un élément qui porte un écouteur (appelé par Node sur chaque nœud). */
  function describe(el) {
    if (el === window) return { selector: 'window', tag: 'window' };
    if (el === document) return { selector: 'document', tag: 'document' };
    if (!(el instanceof Element)) return { selector: '', tag: String(el && el.nodeName) };
    return {
      selector: selector(el),
      tag: el.localName,
      role: el.getAttribute('role') || undefined,
      name: accName(el),
      // tabIndex calculé par le navigateur : 0 ou plus pour tout élément atteignable à la tabulation, y compris les liens SVG (xlink:href) qu'un sélecteur a[href] ne voit pas.
      focusable: el.tabIndex >= 0 && !el.disabled && !el.closest('[inert]'),
      visible: visible(el),
      box: box(el),
      type: el.getAttribute('type') || undefined,
    };
  }
  /** Sélecteurs des éléments qui correspondent à un sélecteur CSS (pour cibler le détail des écouteurs). */
  function selectorsOf(sel) {
    return [...document.querySelectorAll(sel)].slice(0, 100).map((el) => selector(el));
  }
  /** Gestionnaires délégués par jQuery (sur document, body…) : le sélecteur visé n'apparaît pas dans le protocole DevTools. */
  function jqueryDelegates() {
    const jq = window.jQuery;
    if (!jq || !jq._data) return [];
    const out = [];
    for (const target of [document, document.body, document.documentElement]) {
      const events = jq._data(target, 'events') || {};
      for (const [type, handlers] of Object.entries(events)) {
        for (const h of handlers) if (out.length < 200) out.push({ on: target === document ? 'document' : target.localName, type, selector: h.selector || undefined, namespace: h.namespace || undefined, handler: clean(String(h.handler), 160) });
      }
    }
    return out;
  }

  function query(sel, limit = 10) {
    const props = ['display', 'visibility', 'opacity', 'position', 'color', 'background-color', 'font-size', 'font-weight', 'outline', 'clip', 'clip-path', 'overflow'];
    return [...document.querySelectorAll(sel)].slice(0, limit).map((el) => {
      const s = getComputedStyle(el);
      return {
        ...base(el),
        html: el.outerHTML.length > 1500 ? el.outerHTML.slice(0, 1500) + '…' : el.outerHTML,
        text: clean(el.innerText, 300),
        styles: Object.fromEntries(props.map((p) => [p, s.getPropertyValue(p)])),
        ariaHidden: ariaHidden(el),
      };
    });
  }

  window.__auditr = { unmarkAll, page, images, headings, structure, links, forms, tables, frames, media, focused, blurActive, refocus, overflow, textSpacing, clipped, stripCss, cssDependence, query, sobriety, perf, textSnapshot, formState, orientationRules, navigation, describe, jqueryDelegates, selectorsOf, sensorCalls: () => sensorCalls.slice() };
})();
