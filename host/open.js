// Runs in the page itself, before its own scripts. Windows a page opens become tabs, instead of ending up in Steam's own browser.
((send) => {
  try { delete globalThis.__open; } catch {}
  if (typeof send !== 'function' || !/^https?:$/.test(location.protocol)) return;
  if (/(^|\.)(challenges\.cloudflare|hcaptcha|recaptcha)\.(com|net)$/.test(location.hostname) || /^\/recaptcha\//.test(location.pathname)) return;
  const original = window.open;
  const here = new Set(['_self', '_top', '_parent']);
  const forApps = /^(?!(?:https?|file|javascript|data|blob|about|chrome|devtools|view-source|filesystem|wss?|ftp|steam|steamlink):)[a-z][a-z0-9+.-]+:/i;
  const show = (address, features) => {
    let url;
    try { url = new URL(address, document.baseURI).href; } catch { return false; }
    if (!/^https?:/.test(url) && !forApps.test(url)) return false;
    send(/\bnoreferrer\b/i.test(features) ? url + '\nno-referrer' : url);
    return true;
  };
  // Only needed once the user does something. Until then the page has the browser's own, which some sites check for.
  const install = () => {
    removeEventListener('pointerdown', install, true);
    removeEventListener('keydown', install, true);
    if (window.open === original && !checking()) window.open = open;
  };
  addEventListener('pointerdown', install, true);
  addEventListener('keydown', install, true);
  // Next to a box that checks visitors, nothing here may be changed
  const checking = () => !!document.querySelector('script[src^="https://challenges.cloudflare.com/"]') &&
    (/(log|sign)[-_]?(in|on|up)\b|regist|\bauth|account|password|captcha|verify/i.test(location.href) || !!document.querySelector('[name="cf-turnstile-response"]'));
  function open(address = '', target = '_blank', ...rest) {
    const name = String(target || '_blank');
    if (checking() || here.has(name.toLowerCase()) || (name in window && window[name]?.window)) return original.call(window, address, target, ...rest);
    let done = !!address && String(address) !== 'about:blank' && show(address, rest[0]);
    if (!done && address && !/^about:blank/.test(address)) return original.call(window, address, target, ...rest);
    // Many sites open an empty window first and fill in its address later.
    const go = (next) => { if (!done) done = show(next, rest[0]); };
    const place = { get href() { return 'about:blank'; }, set href(next) { go(next); }, assign: go, replace: go, reload() {}, toString: () => 'about:blank' };
    const stand = { closed: false, opener: window, name, close() { stand.closed = true; }, focus() {}, blur() {}, postMessage() {}, addEventListener() {}, removeEventListener() {},
      get location() { return place; }, set location(next) { go(next); }, document: { write() {}, close() {}, open() {} } };
    return stand;
  }
})(globalThis.__open);
