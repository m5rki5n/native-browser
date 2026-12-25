// Runs in an isolated world of every frame, so websites cannot see or call any of it.
((send) => {
  if (globalThis.sb) return;
  // Checks for real visitors need to be left alone
  if (/(^|\.)(challenges\.cloudflare|hcaptcha|recaptcha)\.(com|net)$/.test(location.hostname) || /^\/recaptcha\//.test(location.pathname)) return;
  const root = window === window.top;
  // Set while a check for visitors is on the page. The browser's own ways of doing things take over.
  let resting = false;
  const post = (message) => { if (!resting) try { send(JSON.stringify(message)); } catch {} };
  const isYouTube = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);

  // --- Text fields ---------------------------------------------------------
  const plain = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
  function deepActive() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }
  function editable(element) {
    if (!element || element.disabled || element.readOnly) return false;
    return element.isContentEditable || element.tagName === 'TEXTAREA' ||
      (element.tagName === 'INPUT' && !plain.has(element.type));
  }
  // Before every letter, Steam's keyboard takes the focus away from the whole page and gives it right back. Some sites,
  // such as DuckDuckGo's results, leave their search box when that happens, and Steam then closes the keyboard. So sites do
  // not hear about it while a text field is in use. Going to another part of the page is something else: by then the field
  // is no longer the active element.
  const away = new Set();
  const shield = (event) => {
    if (!event.isTrusted || event.relatedTarget) return;
    const target = event.target === window ? window : event.composedPath()[0];
    const field = deepActive();
    if (!editable(field) || (target !== window && target !== field)) { if (target === window) away.clear(); return; }
    const leaving = event.type === 'blur' || event.type === 'focusout';
    const pair = target === window ? 'window' : event.type === 'blur' || event.type === 'focus' ? 'field' : 'bubbling';
    if (leaving ? document.hasFocus() : !away.delete(pair)) return;
    if (leaving) away.add(pair);
    event.stopImmediatePropagation();
  };
  for (const type of ['blur', 'focusout', 'focus', 'focusin']) addEventListener(type, shield, true);

  // Only a real tap or click opens the keyboard. Pages that focus a field on their own do not.
  addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    setTimeout(() => {
      const field = deepActive();
      if (editable(field) && (event.composedPath().includes(field) || field.contains(event.target) ||
          event.target.closest?.('label')?.control === field || field.getRootNode().host?.contains(event.target))) post({ m: 'edit' });
    }, 0);
  }, true);

  // Links for apps, such as magnet: and mailto:. The helper decides what may be opened.
  const forApps = /^(?!(?:https?|file|javascript|data|blob|about|chrome|devtools|view-source|filesystem|wss?|ftp|steam|steamlink):)[a-z][a-z0-9+.-]+:/i;
  // Leaving for an app uses up the browser's own note of the click, so keep one
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, (event) => { if (event.isTrusted) globalThis.lastPress = Date.now(); }, true);
  addEventListener('click', (event) => {
    if (resting || event.defaultPrevented || event.button || !event.isTrusted) return;
    const link = event.composedPath().find((node) => node.tagName === 'A' && node.href);
    if (!link || !forApps.test(link.href)) return;
    event.preventDefault();
    post({ m: 'app', url: link.href });
  });

  // Links that ask for a new window become tabs, also when a script clicks them for the user.
  const sameTab = (name) => !name || /^_(self|top|parent)$/i.test(name) || !!document.querySelector(`iframe[name="${CSS.escape(name)}"]`);
  addEventListener('click', (event) => {
    if (resting || event.defaultPrevented || event.button || !(event.isTrusted || navigator.userActivation?.isActive)) return;
    const link = event.composedPath().find((node) => node.tagName === 'A' && node.href);
    if (!link || !/^https?:$/.test(link.protocol) || link.hasAttribute('download')) return;
    if (sameTab(link.target || document.querySelector('base[target]')?.target) && !event.ctrlKey && !event.metaKey && !event.shiftKey) return;
    event.preventDefault();
    post({ m: 'tab', url: link.href, from: location.href, policy: /\bnoreferrer\b/i.test(link.rel) ? 'no-referrer' : link.referrerPolicy || document.querySelector('meta[name="referrer" i]')?.content });
  });
  addEventListener('submit', (event) => {
    if (resting) return;
    if (!sameTab(event.submitter?.formTarget || event.target.target)) { event.target.target = '_self'; if (event.submitter?.formTarget) event.submitter.formTarget = '_self'; }
  }, true);

  // --- Right-click menu ------------------------------------------------------
  // Sites with a menu of their own, such as document editors, keep it.
  addEventListener('contextmenu', (event) => {
    if (resting || !event.isTrusted || event.defaultPrevented) return;
    event.preventDefault();
    const path = event.composedPath();
    const field = path.find((node) => node.nodeType === 1 && editable(node));
    const link = path.find((node) => node.tagName === 'A' && node.href);
    const picture = path.find((node) => node.tagName === 'IMG');
    const source = picture?.currentSrc || picture?.src || '';
    let selection = String(getSelection());
    if (field && typeof field.value === 'string') {
      try { selection = field.type === 'password' ? '' : field.value.slice(field.selectionStart, field.selectionEnd); } catch { selection = ''; }
    }
    post({ m: 'menu', menu: {
      link: link && /^https?:/.test(link.href) ? link.href : '', image: /^(https?|data):/.test(source) ? source : '',
      selection: selection.slice(0, 20000), editable: !!field, from: location.href,
      policy: /\bnoreferrer\b/i.test(link?.rel) ? 'no-referrer' : link?.referrerPolicy || document.querySelector('meta[name="referrer" i]')?.content,
    } });
  });

  // --- Pointer ---------------------------------------------------------------
  // The helper moves it. This only draws one when the system cursor is not available.
  let cursor, hideTimer;
  const hideCursor = () => cursor?.style.setProperty('display', 'none', 'important');
  function draw(x, y) {
    mouseX = x;
    mouseY = y;
    const parent = document.fullscreenElement && document.fullscreenElement.tagName !== 'VIDEO'
      ? document.fullscreenElement : document.documentElement;
    if (cursor?.parentNode !== parent) {
      cursor ??= document.createElement('div');
      const styles = {
        position: 'fixed', width: '18px', height: '18px', border: '2px solid white', 'border-radius': '50%',
        background: '#1a9fff', 'box-shadow': '0 0 0 2px #0e141b, 0 2px 8px #0009', 'pointer-events': 'none',
        'z-index': '2147483647', margin: '0', padding: '0', inset: '0 auto auto 0', 'box-sizing': 'border-box',
        'will-change': 'transform', opacity: '1', visibility: 'visible',
      };
      for (const [name, value] of Object.entries(styles)) cursor.style.setProperty(name, value, 'important');
      parent.append(cursor);
    }
    cursor.style.setProperty('transform', `translate(${x - 9}px,${y - 9}px)`, 'important');
    cursor.style.setProperty('display', 'block', 'important');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideCursor, 6000);
  }
  // The system cursor's look. Parts of a page can be sealed off from its styles, so those get it when reached.
  let look;
  const wear = (place) => {
    if (look && !place.adoptedStyleSheets.includes(look)) place.adoptedStyleSheets = [...place.adoptedStyleSheets, look];
  };
  let over;
  addEventListener('mousemove', (event) => {
    const [target] = event.composedPath();
    if (!look || target === over) return;
    over = target;
    wear(document);
    for (const node of event.composedPath()) if (node instanceof ShadowRoot) wear(node);
  }, { capture: true, passive: true });

  // --- Scrolling -------------------------------------------------------------
  // Moving in step with the page's own frames is what makes it look smooth. Starts and stops softly.
  let mouseX, mouseY, reporting;
  let wanted = 0, velocity = 0, lastFrame = 0, lastReal = 0, lastHeard = 0, scrollFrame, scroller, target, rest = 0, carries;
  const canScroll = (element, down) => down ? element.scrollTop < element.scrollHeight - element.clientHeight - 1 : element.scrollTop > 0;
  function findScroller(down) {
    const x = mouseX ?? innerWidth / 2;
    const y = mouseY ?? innerHeight / 2;
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    if (/^I?FRAME$/.test(element?.tagName)) return undefined;
    for (; element; element = element.parentElement || element.getRootNode().host) {
      if (element === document.body || element === document.documentElement || element.scrollHeight <= element.clientHeight + 1) continue;
      if (/auto|scroll|overlay/.test(getComputedStyle(element).overflowY) && canScroll(element, down)) return element;
    }
    return [document.scrollingElement, document.body].find((page) => page && canScroll(page, down));
  }
  function scrollStep(now) {
    // A page that got stuck for a moment catches up to where it should be
    // The frame's own time is the most even, but it is out of date after such a moment.
    const real = performance.now();
    const late = real - lastReal > 34;
    const elapsed = Math.min(160, Math.max(0, late ? real - lastReal : now - lastFrame));
    lastFrame = late ? real : now;
    lastReal = real;
    if (now - lastHeard > 1500) wanted = 0;
    velocity += (wanted - velocity) * (1 - Math.exp(-elapsed / (wanted ? 55 : 80)));
    if (!wanted && Math.abs(velocity) < 0.03) { velocity = 0; if (scroller) scroller.scrollTo({ top: scroller.scrollTop, behavior: 'instant' }); scroller = undefined; scrollFrame = undefined; return; }
    scrollFrame = requestAnimationFrame(scrollStep);
    const amount = velocity * elapsed;
    if (!amount) return;
    if (!scroller?.isConnected || !canScroll(scroller, amount > 0)) { scroller = findScroller(amount > 0); target = scroller?.scrollTop; }
    if (!scroller) {
      rest += amount;
      const whole = Math.trunc(rest);
      rest -= whole;
      if (whole) post({ m: 'scroll', d: whole });
      return;
    }
    // Browsers round positions, so keep the exact one here unless the page moved itself. What the animation below did
    // during a stall is kept.
    const at = scroller.scrollTop;
    const ahead = (at - target) * Math.sign(amount);
    if (Math.abs(at - target) > 400 || ahead < -2) target = at;
    target += amount;
    if ((at - target) * Math.sign(amount) > 0) target = at;
    scroller.scrollTo({ top: target, behavior: 'instant' });
    // The page moves itself on every frame. If the next one is late because the page is loading, the browser's own
    // animation carries on in the meantime, since it does not need the page for that.
    if (carries === false) return;
    const before = scroller.scrollTop;
    scroller.scrollTo({ top: target + velocity * 1250, behavior: 'smooth' });
    if (carries === undefined || Math.abs(scroller.scrollTop - before) > 100) {
      // Without smooth scrolling in this browser, that jumps at once
      carries = Math.abs(scroller.scrollTop - before) <= 100;
      if (!carries) scroller.scrollTo({ top: target, behavior: 'instant' });
    }
  }
  function scroll(speed) {
    lastHeard = performance.now();
    if (Math.sign(speed) !== Math.sign(wanted)) scroller = undefined;
    wanted = speed * 1.9;
    if (scrollFrame === undefined && wanted) { lastFrame = lastReal = performance.now(); scrollFrame = requestAnimationFrame(scrollStep); }
  }

  // --- Switching tabs --------------------------------------------------------
  // Pages are drawn apart from Steam's interface, so its fade between tabs does not reach them. A page darkens before it
  // is put away, so the picture the system kept of it is already dark when it comes back, and then it brightens again.
  let cover, coverTimer;
  function uncover() {
    clearTimeout(coverTimer);
    cover?.remove();
    cover = undefined;
  }
  function leave() {
    uncover();
    if (!document.documentElement) return undefined;
    cover = document.createElement('div');
    // Opacity is left alone: anything marked important would win over the fade
    const styles = { display: 'block', visibility: 'visible', position: 'fixed', inset: '0', width: 'auto', height: 'auto', 'max-width': 'none', 'max-height': 'none', margin: '0', border: '0', transform: 'none', background: '#000', 'z-index': '2147483646', 'pointer-events': 'none' };
    for (const [name, value] of Object.entries(styles)) cover.style.setProperty(name, value, 'important');
    document.documentElement.append(cover);
    const fade = cover.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 90, easing: 'ease-in', fill: 'forwards' });
    // If the switch never happens, the page must not stay dark
    coverTimer = setTimeout(() => { if (document.visibilityState === 'visible') enter(); }, 1500);
    return fade.finished.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))), () => false);
  }
  // Only a page that was darkened has something to fade. Any other just appears, without a flash.
  function enter() {
    const leaving = cover;
    if (!leaving) return;
    clearTimeout(coverTimer);
    cover = undefined;
    const fade = () => { leaving.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' }).onfinish = () => leaving.remove(); };
    // A page that just came back needs a few frames to get going. Fading before that would skip half of it.
    const started = performance.now();
    let last = started;
    let steady = 0;
    const wait = () => {
      const now = performance.now();
      steady = now - last < 26 ? steady + 1 : 0;
      last = now;
      if (steady >= 3 || now - started > 300) fade();
      else requestAnimationFrame(wait);
    };
    requestAnimationFrame(wait);
    setTimeout(() => leaving.remove(), 1000);
  }
  if (root) document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') enter(); });

  let quietLook;
  function quiet(on) {
    if (on) hideCursor();
    if (!on && !quietLook) return;
    quietLook ??= new CSSStyleSheet();
    if (look) look.disabled = on;
    quietLook.replaceSync(on ? '* { cursor: none !important; }' : '');
    if (!document.adoptedStyleSheets.includes(quietLook)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, quietLook];
  }

  // --- Fullscreen video -------------------------------------------------------
  let idle, idleTimer;
  function hideIdleCursor() {
    clearTimeout(idleTimer);
    if (idle) { idle = false; quiet(false); }
    if (document.fullscreenElement) idleTimer = setTimeout(() => { if (document.fullscreenElement) { idle = true; quiet(true); } }, 2500);
  }
  if (root) {
    document.addEventListener('fullscreenchange', () => { hideIdleCursor(); post({ m: 'fullscreen', on: !!document.fullscreenElement }); });
    addEventListener('mousemove', () => { if (document.fullscreenElement || idle) hideIdleCursor(); }, { capture: true, passive: true });
  }

  const size = () => post({ m: 'size', width: innerWidth, height: innerHeight });
  if (root) {
    addEventListener('mousemove', (event) => {
      if (!event.isTrusted) return;
      mouseX = event.clientX;
      mouseY = event.clientY;
      reporting ??= setTimeout(() => { reporting = undefined; post({ m: 'at', x: mouseX, y: mouseY }); }, 100);
    }, { capture: true, passive: true });
    addEventListener('touchstart', () => post({ m: 'touch' }), { capture: true, passive: true });
    addEventListener('resize', size);
    // Going back can bring a page back exactly as it was left
    addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      hideCursor();
      post({ m: 'ready', root });
      size();
    });
  }

  // --- Hiding page elements --------------------------------------------------
  let hiding = false;
  const sheets = [];
  let scanTimer;
  let initial = true;
  const seenIds = new Set();
  const seenClasses = new Set();
  const roots = new Set();
  const changed = new Set();
  function applySheet() {
    const missing = sheets.filter((sheet) => !document.adoptedStyleSheets.includes(sheet));
    if (missing.length) document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...missing];
  }
  function scan() {
    scanTimer = undefined;
    if (!hiding) return;
    const ids = [];
    const classes = [];
    const collect = (element) => {
      const { id } = element;
      if (id && typeof id === 'string' && id.length <= 64 && !seenIds.has(id)) { seenIds.add(id); ids.push(id); }
      for (const name of element.classList) if (name.length <= 64 && !seenClasses.has(name)) { seenClasses.add(name); classes.push(name); }
    };
    for (const node of roots) {
      if (!node.isConnected) continue;
      collect(node);
      for (const element of node.getElementsByTagName('*')) collect(element);
    }
    for (const element of changed) if (element.isConnected) collect(element);
    roots.clear();
    changed.clear();
    applySheet();
    if (initial || ids.length || classes.length) {
      post({ m: 'cosmetic', ids, classes, initial, url: location.href });
      initial = false;
    }
  }
  // Scrolling comes first
  const schedule = () => { scanTimer ??= setTimeout(() => { if (scrollFrame !== undefined && !initial) { scanTimer = undefined; setTimeout(schedule, 250); } else scan(); }, document.readyState === 'complete' ? 100 : 200); };
  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === 'attributes') changed.add(change.target);
      else for (const node of change.addedNodes) if (node.nodeType === 1) roots.add(node);
    }
    if (roots.size || changed.size) schedule();
  });

  // --- YouTube's own Skip button -----------------------------------------------
  function skipAds() {
    if (!hiding || document.visibilityState !== 'visible') return;
    const button = document.querySelector('.ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-skip-ad-button, button.ytm-ad-skip-button');
    if (button?.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) button.click();
  }
  if (isYouTube) setInterval(skipAds, 750);

  globalThis.sb = {
    rest() { resting = true; scroll(0); },
    at: draw,
    scroll,
    quiet,
    enter,
    leave,
    cursor(text) {
      look ??= new CSSStyleSheet();
      look.replaceSync(text);
      wear(document);
    },
    hide: hideCursor,
    ads(enabled) {
      if (hiding === enabled) return;
      hiding = enabled;
      if (!enabled) { observer.disconnect(); return; }
      const start = () => {
        if (!document.documentElement) { setTimeout(start, 5); return; }
        observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'] });
        roots.add(document.documentElement);
        scan();
      };
      start();
    },
    css(text) {
      // The first answer holds thousands of general rules. Later ones are small, and must not touch those again:
      // each change makes the browser check the whole sheet against the whole page.
      let sheet = sheets.at(-1);
      if (sheets.length < 2 || sheet.cssRules.length > 300) { sheet = new CSSStyleSheet(); sheets.push(sheet); sheet.replaceSync(text); }
      else {
        const more = new CSSStyleSheet();
        more.replaceSync(text);
        for (const rule of more.cssRules) try { sheet.insertRule(rule.cssText, sheet.cssRules.length); } catch {}
      }
      applySheet();
    },
  };
  post({ m: 'ready', root });
  if (root) {
    size();
    const icon = () => {
      const links = [...document.querySelectorAll('link[rel~="apple-touch-icon"], link[rel~="icon"]')].filter(({ href }) => /^https:/.test(href));
      const best = links.find(({ rel }) => rel.includes('apple')) || links.find(({ sizes }) => parseInt(sizes?.[0], 10) >= 48) || links[0];
      post({ m: 'icon', icon: best?.href || '' });
    };
    if (document.readyState === 'complete') icon();
    else addEventListener('load', () => setTimeout(icon, 300));
  }
  /* cursor */
})(globalThis.__send);
