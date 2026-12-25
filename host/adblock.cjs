const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const bundled = path.join(__dirname, 'filter-lists');
const updateInterval = 24 * 60 * 60 * 1000;
const supportedTypes = new Set(['subFrame', 'stylesheet', 'script', 'image', 'font', 'object', 'xhr', 'ping', 'media', 'webSocket']);
const youtubeDomains = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com',
  'www.youtube-nocookie.com', 'youtube-nocookie.com']);

let updates;
const engines = new Map();

function rules(name) {
  if (engines.has(name)) return engines.get(name);
  let loaded = null;
  try {
    const { FiltersEngine, Request } = require('@ghostery/adblocker');
    for (const directory of [updates, bundled]) {
      if (!directory) continue;
      try {
        loaded = { engine: FiltersEngine.deserialize(fs.readFileSync(path.join(directory, name))), Request };
        break;
      } catch {}
    }
  } catch {}
  engines.set(name, loaded);
  return loaded;
}

// Keep uBlock's lists current without waiting for a new browser version.
function startFilterUpdates(directory) {
  const target = path.join(directory, 'ublock-filters');
  const updatedAt = () => {
    try { return Number(fs.readFileSync(path.join(target, 'updated'), 'utf8')) || 0; } catch { return 0; }
  };
  try {
    // A newer browser can bundle newer lists than the last download.
    if (updatedAt() > fs.statSync(path.join(bundled, 'page.bin')).mtimeMs) updates = target;
  } catch {}
  let running = false;
  function check() {
    if (running || Math.abs(Date.now() - updatedAt()) < updateInterval) return;
    running = true;
    const worker = new Worker(path.join(__dirname, 'filter-compile.cjs'), { workerData: { filterDirectory: target } });
    worker.once('message', (ok) => {
      if (!ok) return;
      updates = target;
      engines.clear();
      setTimeout(warmUp, 0);
    });
    worker.once('error', () => {});
    worker.once('exit', () => { running = false; });
  }
  const first = setTimeout(check, 45_000);
  const timer = setInterval(check, 60 * 60 * 1000);
  return () => { clearTimeout(first); clearInterval(timer); };
}

function isAdvertisingPopup(url, sourceUrl) {
  if (!sourceUrl || !url || url === 'about:blank') return false;
  const loaded = rules('popup.bin');
  if (!loaded) return false;
  try {
    return loaded.engine.match(loaded.Request.fromRawDetails({ url, sourceUrl, type: 'other' })).match;
  } catch {
    return false;
  }
}

// Loads the lists and runs them once, so that the first page does not have to wait for it.
function warmUp() {
  filterRequest('https://example.com/ads.js', 'https://example.org/', 'script');
  cosmeticStyles('https://example.org/', { ids: ['ad'], classes: ['ad'], getBaseRules: false, getRulesFromHostname: true });
}

// Returns null to allow a request, or how to block it.
function filterRequest(url, sourceUrl, type) {
  if (!sourceUrl || !supportedTypes.has(type)) return null;
  const loaded = rules('page.bin');
  if (!loaded) return null;
  try {
    const result = loaded.engine.match(loaded.Request.fromRawDetails({ url, sourceUrl, type }));
    // A redirect serves uBlock's harmless stand-in, so pages that expect the script keep working.
    if (result.redirect?.dataUrl) return { redirectURL: result.redirect.dataUrl };
    return result.match ? { cancel: true } : null;
  } catch {
    return null;
  }
}

function cosmeticStyles(url, features) {
  const loaded = rules('page.bin');
  if (!loaded) return '';
  try {
    const { hostname, domain } = loaded.Request.fromRawDetails({ url, type: 'mainFrame' });
    return loaded.engine.getCosmeticsFilters({
      url, hostname, domain, ...features, getInjectionRules: false, getExtendedRules: false,
    }).styles;
  } catch {
    return '';
  }
}

function pageScriptlets(url) {
  // YouTube has its own player filter. Running both can stall playback.
  if (isYouTubeAdSurface(url)) return [];
  const loaded = rules('page.bin');
  if (!loaded) return [];
  try {
    const { hostname, domain } = loaded.Request.fromRawDetails({ url, type: 'mainFrame' });
    return loaded.engine.getCosmeticsFilters({
      url, hostname, domain, getBaseRules: false, getInjectionRules: true, getExtendedRules: false,
      getRulesFromDOM: false, getRulesFromHostname: true,
    }).scripts;
  } catch {
    return [];
  }
}

function isYouTubeAdSurface(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.port && youtubeDomains.has(url.hostname);
  } catch {
    return false;
  }
}

module.exports = { warmUp, isAdvertisingPopup, filterRequest, cosmeticStyles, pageScriptlets, isYouTubeAdSurface, startFilterUpdates };
