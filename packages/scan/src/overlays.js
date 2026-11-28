// Bandeaux de consentement (cookies) masqués le temps d'une capture.
// Ils restent dans la page pour axe et pour l'inspection : ils font partie du
// contenu à auditer. Seule l'image de la page est prise sans eux, pour que les
// preuves encadrées ne tombent pas dessous. JavaScript simple (page.evaluate).
(() => {
  const NAME = /cookie|consent|gdpr|rgpd|tarteaucitron|didomi|axeptio|onetrust|cmp|cn-notice|cookie-notice/i;
  const TEXT = /cookie|consentement|traceurs|données personnelles|vie privée|RGPD/i;
  const vw = innerWidth, vh = innerHeight;
  window.__auditrOverlays = window.__auditrOverlays || {
    hidden: [],
    hide() {
      const found = [];
      for (const el of document.body ? document.body.querySelectorAll('*') : []) {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height < vw * vh * 0.03) continue;
        const name = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
        const text = (el.innerText || '').slice(0, 400);
        if (!NAME.test(name) && !TEXT.test(text)) continue;
        // Le plus externe seulement.
        if (found.some((f) => f.contains(el))) continue;
        found.push(el);
      }
      this.hidden = found.map((el) => ({ el, prev: el.style.getPropertyValue('visibility'), prio: el.style.getPropertyPriority('visibility') }));
      for (const h of this.hidden) h.el.style.setProperty('visibility', 'hidden', 'important');
      return found.map((el) => 'Bandeau de consentement aux cookies' + (el.id ? ' (#' + el.id + ')' : ''));
    },
    restore() {
      for (const h of this.hidden) {
        if (h.prev) h.el.style.setProperty('visibility', h.prev, h.prio);
        else h.el.style.removeProperty('visibility');
      }
      this.hidden = [];
    },
  };
})();
