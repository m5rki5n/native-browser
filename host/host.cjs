// Adds Master Browser's pointer, ad blocking and downloads to pages in Steam's own browser.
// Talks to the plugin through JSON lines on stdin and stdout.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { Connection } = require('./cdp.cjs');
const keys = require('./keys.cjs');
const { warmUp, isAdvertisingPopup, filterRequest, cosmeticStyles, pageScriptlets, isYouTubeAdSurface, startFilterUpdates } = require('./adblock.cjs');
const { filterYouTubePlayerAds } = require('./youtube.cjs');
const { Downloads, isDownload } = require('./downloads.cjs');
const { Pointer } = require('./pointer.cjs');

const endpoint = process.env.BROWSER_DEVTOOLS || 'http://127.0.0.1:8080';
const dataDirectory = process.env.BROWSER_DATA || path.join(os.tmpdir(), 'browser-host');
const world = 'browser-plugin';
const openSource = fs.readFileSync(path.join(__dirname, 'open.js'), 'utf8');
const pageScript = fs.readFileSync(path.join(__dirname, 'page.js'), 'utf8');
// With the cursor's look inside, so that no page shows another one first
const pageSource = () => pageScript.replace('/* cursor */', () => settings.cursor ? `globalThis.sb.cursor(${JSON.stringify(settings.cursor)});` : '');
const types = {
  Document: 'subFrame', Stylesheet: 'stylesheet', Image: 'image', Media: 'media', Font: 'font', Script: 'script',
  XHR: 'xhr', Fetch: 'xhr', Ping: 'ping',
};
// Every request listed here waits for an answer, so styles, fonts and video go straight through.
const patterns = [...['Document', 'Image', 'Script', 'XHR', 'Fetch', 'Ping'].map((resourceType) => ({ urlPattern: '*', resourceType, requestStage: 'Request' })),
  { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }];

const tell = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const log = (...parts) => process.stderr.write(parts.join(' ') + '\n');
// Checks for real visitors. They need an untouched browser, so everything here keeps out of their frames.
// Cloudflare's "verify you are human" box, and pages that are likely to have one
const isBox = (url) => /^https:\/\/challenges\.cloudflare\.com\//.test(url || '');
const isForm = (url) => /(log|sign)[-_]?(in|on|up)\b|regist|\bauth|account|password|captcha|verify/i.test(url || '');
const isCheck = (url) => /^https:\/\/(challenges\.cloudflare\.com|([^/]+\.)?hcaptcha\.com|(www\.)?(google|recaptcha)\.(com|net)\/recaptcha)(\/|$)/.test(url || '') || /^https?:\/\/[^/]+\/cdn-cgi\/challenge-platform\//.test(url || '');
// What a link tells the next site about the page it is on, by the same rules as any browser
function referrerFor(from, to, policy) {
  try {
    const a = new URL(from), b = new URL(to);
    if (!/^https?:$/.test(a.protocol)) return '';
    const same = a.origin === b.origin, weaker = a.protocol === 'https:' && b.protocol !== 'https:';
    const full = a.origin + a.pathname + a.search, origin = a.origin + '/';
    switch (policy) {
      case 'no-referrer': case 'never': return '';
      case 'same-origin': return same ? full : '';
      case 'origin': return origin;
      case 'strict-origin': return weaker ? '' : origin;
      case 'origin-when-cross-origin': return same ? full : origin;
      case 'no-referrer-when-downgrade': return weaker ? '' : full;
      case 'unsafe-url': case 'always': return full;
      default: return same ? full : weaker ? '' : origin;
    }
  } catch { return ''; }
}
const forApps = /^(?!(?:https?|file|javascript|data|blob|about|chrome|devtools|view-source|filesystem|wss?|ftp|steam|steamlink):)[a-z][a-z0-9+.-]+:/i;
const hostname = (url) => { try { return new URL(url).hostname; } catch { return ''; } };

let settings = { adblock: true, allowAds: [], pointerSpeed: 1 };
let activeTab = null;
const tabs = new Map();
const pointer = new Pointer({ tell, tab: () => tabs.get(activeTab) });
const downloads = new Downloads(process.env.BROWSER_DOWNLOADS || path.join(os.homedir(), 'Downloads'),
  (entry) => tell({ t: 'download', ...entry }));

class Tab {
  constructor(id, target) {
    this.id = id;
    this.targetId = target.id;
    this.connection = new Connection(target.webSocketDebuggerUrl);
    this.url = '';
    this.blocked = 0;
    this.size = { width: 1280, height: 640 };
    this.pointer = { x: 640, y: 320 };
    this.inUse = false;
    this.scrolling = 0;
    this.queue = {};
    this.sessions = new Map();
    this.mainContext = undefined;
    this.failures = 0;
  }

  get blocking() { return settings.adblock && !settings.allowAds.includes(hostname(this.url)); }

  async open() {
    await this.connection.opened;
    await this.setup('');
    this.connection.closed.then(() => {
      if (this.standingBack) return;
      if (tabs.get(this.id) === this) { tabs.delete(this.id); tell({ t: 'detached', id: this.id }); }
    });
  }

  async setup(sessionId) {
    const call = (method, params) => this.connection.send(method, params, sessionId);
    const session = { call, sessionId, frames: new Map(), contexts: new Map(), scripts: new Map(), mainFrame: undefined };
    this.sessions.set(sessionId, session);
    this.connection.listeners.set(sessionId, (method, params) => {
      this.handle(session, method, params).catch((error) => { if (!/closed|not found|Invalid/i.test(error.message)) log(method, error.message); });
    });
    // Optional features differ between Chromium versions. A missing one must not stop the rest.
    const optional = (method, params) => call(method, params).catch((error) => log(method, error.message));
    await call('Page.enable');
    const { frameTree } = await call('Page.getFrameTree');
    session.mainFrame = frameTree.frame.id;
    const remember = ({ frame, childFrames = [] }) => { session.frames.set(frame.id, { url: frame.url, parent: frame.parentId }); childFrames.forEach(remember); };
    remember(frameTree);
    if (!sessionId) this.url = frameTree.frame.url;
    await call('Runtime.enable');
    await call('Runtime.addBinding', { name: '__send', executionContextName: world });
    await call('Page.addScriptToEvaluateOnNewDocument', { source: pageSource(), worldName: world, runImmediately: true });
    await optional('Runtime.addBinding', { name: '__open' });
    await optional('Page.addScriptToEvaluateOnNewDocument', { source: openSource });
    await optional('Fetch.enable', { patterns });
    await this.applyColors(session);
    if (!sessionId) await this.setDarkCanvas(true);
    await optional('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      // Only frames. Background workers must not be held up.
      filter: [{ type: 'iframe', exclude: false }] });
  }

  // A link for another app. "direct" means the user clicked just now, so an earlier "always" may apply.
  async openApp(session, url) {
    if (!forApps.test(url) || url.length > 65536) return;
    const { result } = await session.call('Runtime.evaluate', { expression: '[navigator.userActivation.hasBeenActive, Date.now() - (globalThis.lastPress || 0) < 3000]', contextId: [...session.contexts.keys()][0], returnByValue: true }).catch(() => ({}));
    const [ever, now] = result?.value || [];
    // Pages that nobody touched have no business starting apps
    if (!ever || (this.lastApp?.url === url && Date.now() - this.lastApp.time < 1500)) return;
    this.lastApp = { url, time: Date.now() };
    tell({ t: 'app', id: this.id, url, host: hostname(this.url), direct: !!now });
  }

  // Pages may only open tabs for something the user just did.
  async openWindow(session, payload) {
    const [url, asked] = String(payload).split('\n');
    if (forApps.test(url)) { await this.openApp(session, url); return; }
    if (!/^https?:/.test(url)) return;
    const { result } = await session.call('Runtime.evaluate', { returnByValue: true, expression: `[navigator.userActivation.hasBeenActive, navigator.userActivation.isActive, location.href, document.querySelector('meta[name="referrer" i]')?.content]`, contextId: [...session.contexts.keys()][0] });
    const [ever, now, from, policy] = result?.value || [];
    const referrer = referrerFor(from, url, asked || policy || this.policy);
    const ad = this.blocking && isAdvertisingPopup(url, this.url);
    if (ad) this.count();
    // Not opened, but the menu offers it in case the user did want it
    if (ad || !now) { if (ever) tell({ t: 'popup', id: this.id, url, host: hostname(url), referrer }); return; }
    tell({ t: 'open', id: this.id, url, referrer });
  }

  // Lets go of the page completely while it checks the visitor, and comes back when it is through.
  // With "within", the check is a box in a page that stays, so the next address is the sign that it is over.
  async standBack(url, within = false) {
    if (this.standingBack) return;
    this.standingBack = true;
    // What stays in the page must not send anything here any more
    if (within) await Promise.race([Promise.all([...this.sessions.values()].flatMap((session) => [...session.contexts.keys()].map((contextId) =>
      session.call('Runtime.evaluate', { expression: 'globalThis.sb?.rest?.()', contextId }).catch(() => {})))), new Promise((resolve) => setTimeout(resolve, 150))]);
    this.setScroll(0);
    this.setLoading(false);
    this.url = url;
    this.mainContext = undefined;
    this.connection.close();
    wheelIfNeeded();
    log('check for visitors, standing back', hostname(url));
    this.report('letting the site check you');
    tell({ t: 'page', id: this.id, url, host: hostname(url), blocking: false, blocked: 0 });
    const started = Date.now();
    let checkTitle;
    const look = async () => {
      if (tabs.get(this.id) !== this) return;
      const page = await fetch(endpoint + '/json', { signal: AbortSignal.timeout(2000) }).then((answer) => answer.json())
        .then((all) => all.find(({ id }) => id === this.targetId), () => undefined);
      // The check has a title of its own, in the visitor's language. The site itself has another.
      const title = page?.title || '';
      if (Date.now() - started > 600 && !checkTitle && title && title !== page.url && !page.url.endsWith(title)) checkTitle = title;
      const elsewhere = page && (within ? page.url.split('#')[0] !== url.split('#')[0] : hostname(page.url) !== hostname(url));
      // After a minute, come back in any case: the check may have been over before its title was seen
      if (elsewhere || Date.now() - started > (within ? 900000 : 60000) || (!within && checkTitle && title && title !== checkTitle && !page.url.endsWith(title))) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (tabs.get(this.id) === this) { log('check passed', hostname(url)); await attach(this.id, this.targetId); wheelIfNeeded(); if (activeTab === this.id) void tabs.get(this.id)?.ensure(); }
        return;
      }
      setTimeout(look, 400);
    };
    setTimeout(look, 400);
  }

  async applyColors(session) {
    await session.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: settings.darkSites === false ? '' : 'dark' }] }).catch(() => {});
    if (settings.forceDark || session.forcedDark) {
      session.forcedDark = !!settings.forceDark;
      await session.call('Emulation.setAutoDarkModeOverride', settings.forceDark ? { enabled: true } : {}).catch(() => {});
    }
  }

  // What shows before a page has drawn anything. White would flash on every visit.
  setDarkCanvas(dark) {
    if (dark === this.darkCanvas) return Promise.resolve();
    this.darkCanvas = dark;
    clearTimeout(this.canvasTimer);
    if (dark && this.url.startsWith('http')) this.canvasTimer = setTimeout(() => void this.setDarkCanvas(false), 2500);
    return this.connection.send('Emulation.setDefaultBackgroundColorOverride', dark ? { color: { r: 0, g: 0, b: 0, a: 1 } } : {}).catch(() => {});
  }

  setLoading(loading) {
    if (loading === this.loading) return;
    this.loading = loading;
    tell({ t: 'loading', id: this.id, loading });
  }

  async handle(session, method, params) {
    const { call } = session;
    switch (method) {
      case 'Page.frameNavigated': {
        const { frame } = params;
        // The main frame can get a new id when the tab moves to another site
        if (!frame.parentId) session.mainFrame = frame.id;
        session.frames.set(frame.id, { url: frame.url, parent: frame.parentId });
        if (!session.sessionId && !frame.parentId) {
          this.url = frame.url;
          this.blocked = 0;
          void this.setDarkCanvas(true);
          tell({ t: 'page', id: this.id, url: frame.url, host: hostname(frame.url), blocking: this.blocking, blocked: 0 });
        }
        break;
      }
      case 'Page.frameStartedNavigating':
      case 'Page.frameStartedLoading': if (!session.sessionId && params.frameId === session.mainFrame) this.setLoading(true); break;
      case 'Page.frameStoppedLoading': if (!session.sessionId && params.frameId === session.mainFrame) this.setLoading(false); break;
      case 'Page.domContentEventFired': if (!session.sessionId && this.url.startsWith('http')) void this.setDarkCanvas(false); break;
      // Scripts that send the page to a link for an app
      case 'Page.frameRequestedNavigation': if (forApps.test(params.url)) await this.openApp(session, params.url); break;
      case 'Page.navigatedWithinDocument':
        session.frames.set(params.frameId, { ...session.frames.get(params.frameId), url: params.url });
        if (!session.sessionId && params.frameId === session.mainFrame) {
          this.url = params.url;
          tell({ t: 'page', id: this.id, url: params.url, host: hostname(params.url), blocking: this.blocking, blocked: this.blocked });
        }
        break;
      case 'Page.frameDetached': if (params.reason !== 'swap') session.frames.delete(params.frameId); break;
      case 'Runtime.executionContextCreated': {
        const { context } = params;
        if (context.name !== world) break;
        session.contexts.set(context.id, context.auxData?.frameId);
        if (!session.sessionId && context.auxData?.frameId === session.mainFrame) this.mainContext = context.id;
        break;
      }
      case 'Runtime.executionContextDestroyed':
        session.contexts.delete(params.executionContextId);
        if (!session.sessionId && this.mainContext === params.executionContextId) this.mainContext = undefined;
        break;
      case 'Runtime.executionContextsCleared':
        session.contexts.clear();
        if (!session.sessionId) this.mainContext = undefined;
        break;
      case 'Runtime.bindingCalled':
        if (params.name === '__open') { await this.openWindow(session, params.payload); break; }
        if (params.name === '__send' && session.contexts.has(params.executionContextId)) {
          this.fromPage(session, params.executionContextId, JSON.parse(params.payload));
        }
        break;
      case 'Fetch.requestPaused': await this.request(session, params); break;
      case 'Target.attachedToTarget': {
        const { sessionId, targetInfo } = params;
        if (isCheck(targetInfo.url)) {
          await this.connection.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
          await this.connection.send('Target.detachFromTarget', { sessionId }).catch(() => {});
          break;
        }
        try { if (targetInfo.type === 'iframe') await this.setup(sessionId); }
        finally { await this.connection.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {}); }
        break;
      }
      case 'Target.detachedFromTarget':
        this.sessions.delete(params.sessionId);
        this.connection.listeners.delete(params.sessionId);
        break;
    }
  }

  // Page scripts from uBlock's lists have to be registered before the document exists.
  scriptFor(session, url) {
    const host = hostname(url);
    if (!host || session.scripts.has(host)) return '';
    const code = pageScriptlets(url).map((script) => 'try{' + script + '\n}catch{}');
    if (isYouTubeAdSurface(url)) code.push(`(${filterYouTubePlayerAds})(true)`);
    if (!code.length) session.scripts.set(host, null);
    return code.length ? `if(location.hostname===${JSON.stringify(host)}){${code.join('\n')}}` : '';
  }

  async register(session, url, source) {
    const host = hostname(url);
    session.scripts.set(host, null);
    const { identifier } = await session.call('Page.addScriptToEvaluateOnNewDocument', { source });
    session.scripts.set(host, identifier);
  }

  // A page's own address decides, including for the navigation that is about to replace it.
  blockingFor(session, documentUrl) {
    const top = session.sessionId ? this.url : documentUrl;
    return settings.adblock && !settings.allowAds.includes(hostname(top));
  }

  async request(session, params) {
    const { requestId, request, frameId, resourceType, responseStatusCode, responseHeaders, responseErrorReason } = params;
    const { call } = session;
    const main = !session.sessionId && frameId === session.mainFrame;
    if (responseStatusCode !== undefined || responseErrorReason) {
      if (main && responseHeaders && !(responseStatusCode >= 300 && responseStatusCode < 400)) {
        this.policy = responseHeaders.find(({ name }) => name.toLowerCase() === 'referrer-policy')?.value.split(',').pop().trim().toLowerCase();
      }
      // Cloudflare marks the pages that check visitors with this header
      if (main && responseHeaders?.some(({ name, value }) => name.toLowerCase() === 'cf-mitigated' && value === 'challenge')) {
        await call('Fetch.continueRequest', { requestId });
        this.standBack(request.url);
        return;
      }
      if (responseStatusCode && isDownload(responseStatusCode, responseHeaders)) {
        void downloads.save(call, requestId, request.url, responseHeaders).catch((error) => {
          log('download', error.message);
          void call('Fetch.continueRequest', { requestId }).catch(() => {});
        });
        return;
      }
      await call('Fetch.continueRequest', { requestId });
      return;
    }
    if (isCheck(request.url)) {
      await call('Fetch.continueRequest', { requestId });
      if (isBox(request.url) && !(resourceType === 'Document' && main) && (resourceType === 'Document' || isForm(this.url))) { await this.standBack(this.url, true); return; }
      // A frame that turned into a check only now
      if (session.sessionId && resourceType === 'Document') await this.connection.send('Target.detachFromTarget', { sessionId: session.sessionId }).catch(() => {});
      return;
    }
    try {
      if (resourceType === 'Document' && (main ? this.blockingFor(session, request.url) : this.blocking)) {
        const source = this.scriptFor(session, request.url);
        if (source && main && request.method === 'GET') {
          // Chromium holds this command until a paused navigation ends, so restart the first visit to such a site.
          await call('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
          await this.register(session, request.url, source);
          const referrer = request.headers.Referer || request.headers.referer;
          await call('Page.navigate', { url: request.url + (request.urlFragment || ''), ...(referrer && { referrer }) });
          return;
        }
        if (source) await Promise.race([this.register(session, request.url, source), new Promise((resolve) => setTimeout(resolve, 250))]);
      }
      if (!(resourceType === 'Document' && main) && this.blocking) {
        const frame = session.frames.get(frameId);
        const source = resourceType === 'Document' ? session.frames.get(frame?.parent)?.url || this.url : frame?.url;
        const verdict = filterRequest(request.url, /^https?:/.test(source || '') ? source : this.url, types[resourceType]);
        if (verdict) {
          this.count();
          if (verdict.redirectURL) {
            const [, type, base64, body] = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(verdict.redirectURL);
            await call('Fetch.fulfillRequest', { requestId, responseCode: 200, body: base64 ? body : Buffer.from(decodeURIComponent(body)).toString('base64'),
              responseHeaders: [{ name: 'Content-Type', value: type || 'text/plain' }, { name: 'Access-Control-Allow-Origin', value: '*' }] });
          } else await call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
          return;
        }
      }
    } catch (error) { log('filter', error.message); }
    await call('Fetch.continueRequest', { requestId });
  }

  count() {
    this.blocked++;
    this.countTimer ??= setTimeout(() => {
      this.countTimer = undefined;
      tell({ t: 'blocked', id: this.id, blocked: this.blocked });
    }, 400);
  }

  fromPage(session, contextId, message) {
    const reply = (expression) => session.call('Runtime.evaluate', { expression, contextId }).catch(() => {});
    // The page's own script knows best which context is the page
    if (message.m === 'ready' && message.root && !session.sessionId) {
      this.mainContext = contextId;
      session.mainFrame = session.contexts.get(contextId) || session.mainFrame;
    }
    const main = !session.sessionId && contextId === this.mainContext;
    // After a repair, the page's first script may still be there. Only one of them counts.
    if (!main && !session.sessionId && session.contexts.get(contextId) === session.mainFrame) return;
    switch (message.m) {
      case 'ready':
        if (settings.cursor) void reply(`sb.cursor(${JSON.stringify(settings.cursor)})`);
        if (this.blocking) void reply('sb.ads(true)'); break;
      case 'edit': tell({ t: 'edit', id: this.id }); break;
      case 'tab': if (/^https?:/.test(message.url)) tell({ t: 'open', id: this.id, url: message.url, referrer: referrerFor(message.from, message.url, message.policy || this.policy) }); break;
      case 'size':
        if (!main) break;
        this.size = { width: message.width, height: message.height };
        if (!pointer.system && this.inUse && activeTab === this.id) this.moveBy(0, 0);
        break;
      // Where the system cursor is. Movement without the stick is a real mouse or a finger.
      case 'at': if (main && pointer.system) { this.pointer = { x: message.x, y: message.y }; pointer.seen(); } break;
      case 'wheel': pointer.felt(message.size); break;
      case 'touch': if (this.inUse) this.release(); break;
      case 'menu': if (activeTab === this.id) tell({ t: 'menu', id: this.id, menu: { ...message.menu, referrer: referrerFor(message.menu.from, message.menu.link, message.menu.policy || this.policy) } }); break;
      case 'scroll': if (main) void this.scroll(message.d); break;
      case 'fullscreen': if (main) tell({ t: 'fullscreen', id: this.id, on: !!message.on }); break;
      case 'app': void this.openApp(session, String(message.url)).catch(() => {}); break;
      case 'icon': if (main) tell({ t: 'icon', id: this.id, icon: message.icon }); break;
      case 'cosmetic': {
        if (!this.blocking) break;
        const { ids, classes, initial, url } = message;
        const css = cosmeticStyles(url, { ids, classes, getBaseRules: !!initial, getRulesFromHostname: !!initial });
        if (css) void reply(`sb.css(${JSON.stringify(css)})`);
        break;
      }
    }
  }

  input(params) { return this.connection.send('Input.dispatchMouseEvent', { pointerType: 'mouse', ...params }); }

  // The stick is moving over this page, so A clicks instead of pressing Enter.
  used() {
    if (this.inUse) return;
    this.inUse = true;
    tell({ t: 'pointer', id: this.id, visible: true });
  }

  release() {
    this.inUse = false;
    void this.hidePointer();
    tell({ t: 'pointer', id: this.id, visible: false });
  }

  moveBy(x, y) {
    this.pointer = {
      x: Math.max(0, Math.min(this.size.width - 1, this.pointer.x + x)),
      y: Math.max(0, Math.min(this.size.height - 1, this.pointer.y + y)),
    };
    void this.latest('draw', () => this.evaluate(`sb.at(${Math.round(this.pointer.x)},${Math.round(this.pointer.y)})`));
    void this.latest('move', () => this.input({ type: 'mouseMoved', ...this.pointer, ...(this.pressed && { button: this.pressed, buttons: 1 }) }));
  }

  // Only the newest position matters, so slow pages never build up a queue of old ones.
  async latest(name, action) {
    if (this.queue[name]) { this.queue[name] = 2; return; }
    do {
      this.queue[name] = 1;
      await action().catch(() => {});
    } while (this.queue[name] === 2);
    this.queue[name] = 0;
  }

  // A page that is at rest scrolls itself, in step with its own frames, which is the smoothest. One that is loading or busy
  // cannot, so there the browser gets wheel events, which it follows without the page. Never both: they pull at each other.
  setScroll(speed) {
    if (this.standingBack) speed = 0;
    const before = this.scrollSpeed;
    this.scrollSpeed = speed;
    if (!speed) {
      clearInterval(this.scrollTimer);
      this.scrollTimer = undefined;
      if (this.wheeling === 'mouse') {
        this.wheeling = undefined;
        wheelIfNeeded();
        // Once the page has caught up, see whether it felt anything
        void this.evaluate('0').then(() => setTimeout(() => pointer.wheelDoubt(), 500));
      } else if (before && !this.wheeling) this.askToScroll();
      return;
    }
    if (this.wheeling) { if (this.wheeling !== 'mouse') this.wheel(); return; }
    this.scrollTimer ??= setInterval(() => this.askToScroll(), 60);
    this.askToScroll();
  }

  askToScroll() {
    if (this.scrollAsked) { this.scrollAsked = 2; return; }
    if (this.mainContext === undefined) { this.takeOver(); return; }
    this.scrollAsked = 1;
    const late = this.scrollSpeed && setTimeout(() => this.takeOver(), 45);
    this.connection.send('Runtime.evaluate', { expression: `sb.scroll(${this.scrollSpeed})`, contextId: this.mainContext, returnByValue: true })
      .then(({ result, exceptionDetails }) => !exceptionDetails && result.value !== false, () => false).then((does) => {
        clearTimeout(late);
        const again = this.scrollAsked === 2;
        this.scrollAsked = 0;
        if (!does) this.takeOver();
        else if (again && !this.wheeling) this.askToScroll();
      });
  }

  takeOver() {
    if (this.wheeling || !this.scrollSpeed) return;
    this.wheeling = pointer.canWheel ? 'mouse' : 'events';
    clearInterval(this.scrollTimer);
    this.scrollTimer = undefined;
    void this.evaluate('sb.scroll(0, true)').catch(() => {});
    if (this.wheeling === 'mouse') wheelIfNeeded();
    else this.wheel();
  }

  // Starts and stops as softly as the page does it
  wheel() {
    if (this.wheelTimer) return;
    let last = performance.now();
    let velocity = this.scrollSpeed * 0.8;
    this.wheelTimer = setInterval(() => {
      const now = performance.now();
      const elapsed = Math.min(50, now - last);
      last = now;
      const wanted = this.scrollSpeed * 1.9;
      velocity += (wanted - velocity) * (1 - Math.exp(-elapsed / (wanted ? 55 : 80)));
      if (!wanted && Math.abs(velocity) < 0.03) {
        clearInterval(this.wheelTimer);
        this.wheelTimer = undefined;
        this.wheeling = undefined;
        this.scrolling = 0;
        return;
      }
      void this.scroll(velocity * elapsed);
    }, 8);
  }

  // While a menu is open the cursor is neither moved nor shown.
  setQuiet(quiet) { void this.evaluate(`sb.quiet(${quiet})`); }

  // For frames and pages with their own scrolling, which need a wheel event.
  async scroll(delta) {
    this.scrolling += delta;
    if (this.scrollBusy) return;
    this.scrollBusy = true;
    while (Math.abs(this.scrolling) >= 1) {
      const deltaY = this.scrolling;
      this.scrolling = 0;
      // Some pages never answer, which must not stop the next scroll
      await Promise.race([this.input({ type: 'mouseWheel', x: this.pointer.x, y: this.pointer.y, deltaX: 0, deltaY }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 100))]);
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
    this.scrollBusy = false;
  }

  async press(button, down) {
    if (down === !!this.pressed) return;
    const held = down ? button : this.pressed;
    this.pressed = down ? button : undefined;
    await this.input({ type: down ? 'mousePressed' : 'mouseReleased', ...this.pointer, button: held,
      buttons: down ? (held === 'right' ? 2 : 1) : 0, clickCount: 1 }).catch(() => {});
  }

  setCursor() {
    for (const session of this.sessions.values()) for (const contextId of session.contexts.keys()) {
      void session.call('Runtime.evaluate', { expression: `sb.cursor(${JSON.stringify(settings.cursor || '')})`, contextId }).catch(() => {});
    }
  }

  // Copy, cut, paste and select all go through the browser, so they work in every field and frame.
  edit(command) {
    const names = { copy: 'copy', cut: 'cut', paste: 'paste', selectAll: 'selectAll' };
    if (names[command]) return this.connection.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', commands: [names[command]] }).catch(() => {});
  }

  // One key after the other, also when the page is slow
  type(key) {
    if (this.standingBack) return tell({ t: 'plain-type', id: this.id, key });
    if (this.typing > 500) return;
    this.typing = (this.typing ?? 0) + 1;
    this.typed = (this.typed ?? Promise.resolve()).then(async () => {
      for (const [method, params] of keys.press(key)) await this.connection.send(method, params);
    }).catch(() => {}).then(() => { this.typing -= 1; });
  }

  async saveFile(url) {
    const { cookies = [] } = await this.connection.send('Network.getCookies', { urls: [url] }).catch(() => ({}));
    const { result } = await this.connection.send('Runtime.evaluate', { expression: 'navigator.userAgent' }).catch(() => ({}));
    await downloads.fetch(url, {
      ...(result?.value && { 'user-agent': result.value }), ...(/^https?:/.test(this.url) && { referer: this.url }),
      ...(cookies.length && { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') }),
    });
  }

  evaluate(expression) {
    if (this.mainContext === undefined) return Promise.resolve();
    return this.connection.send('Runtime.evaluate', { expression, contextId: this.mainContext }).catch(() => {});
  }

  hidePointer() { return this.evaluate('sb.hide()'); }

  // The pointer depends on the script in the page. Check it, and put it back if the connection to it was lost.
  async ensure() {
    if (this.checking || this.standingBack) return;
    this.checking = true;
    const { send } = this.connection;
    const call = (method, params) => Promise.race([send.call(this.connection, method, params),
      new Promise((_, reject) => setTimeout(() => reject(new Error('page is busy')), 1200))]);
    const works = async (contextId) => contextId !== undefined &&
      (await call('Runtime.evaluate', { expression: 'typeof sb', contextId }).catch(() => undefined))?.result?.value === 'object';
    try {
      if (await works(this.mainContext)) {
        this.failures = 0;
        this.report('working');
        pointer.doubt();
      } else if (++this.failures > 2) {
        // Not just a page that is loading
        this.failures = 0;
        const session = this.sessions.get('');
        const { frameTree } = await call('Page.getFrameTree');
        session.mainFrame = frameTree.frame.id;
        const { executionContextId } = await call('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: world });
        session.contexts.set(executionContextId, frameTree.frame.id);
        this.mainContext = executionContextId;
        if (!await works(executionContextId)) {
          await call('Runtime.addBinding', { name: '__send', executionContextName: world });
          await call('Runtime.evaluate', { expression: pageSource(), contextId: executionContextId });
        }
        const repaired = await works(this.mainContext);
        log('page script', repaired ? 'repaired' : 'missing', hostname(this.url));
        this.report(repaired ? 'repaired' : 'missing');
      }
    } catch (error) { this.report(error.message); }
    this.checking = false;
  }

  report(status) {
    if (status === this.scriptStatus) return;
    this.scriptStatus = status;
    tell({ t: 'script', id: this.id, status, host: hostname(this.url) });
  }

  async resetFilters() {
    for (const session of this.sessions.values()) {
      for (const identifier of session.scripts.values()) {
        if (identifier) await session.call('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
      }
      session.scripts.clear();
    }
    tell({ t: 'page', id: this.id, url: this.url, host: hostname(this.url), blocking: this.blocking, blocked: this.blocked });
  }

  // Going back past the first website returns to the home page, which has no address of its own.
  async back() {
    // The first press only closes a fullscreen video. The page knows best whether there is one.
    if (this.mainContext !== undefined) {
      const { result } = await Promise.race([
        this.connection.send('Runtime.evaluate', { expression: 'document.fullscreenElement ? (document.exitFullscreen().catch(() => {}), true) : false', contextId: this.mainContext }),
        new Promise((resolve) => setTimeout(resolve, 400, {}))]).catch(() => ({}));
      if (result?.value) return;
    }
    const { currentIndex, entries } = await this.connection.send('Page.getNavigationHistory');
    const previous = entries[currentIndex - 1];
    if (previous && /^(https?|file|ftp|chrome):/.test(previous.url)) {
      await this.connection.send('Page.navigateToHistoryEntry', { entryId: previous.id });
    } else tell({ t: 'home', id: this.id });
  }

  close() { tabs.delete(this.id); this.connection.close(); }
}

async function attach(id, targetId, url) {
  tabs.get(id)?.close();
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const targets = await (await fetch(endpoint + '/json', { signal: AbortSignal.timeout(2000) })).json();
      const used = new Set([...tabs.values()].map((tab) => tab.targetId));
      const target = targets.find((item) => targetId ? item.id === targetId : item.url === 'data:text/plain,' + id) ||
        // Steam may have replaced the page. Its address still identifies it.
        (attempt > 2 && url && targets.find((item) => item.type === 'page' && item.url === url && !used.has(item.id)));
      if (target?.webSocketDebuggerUrl) {
        const tab = new Tab(id, target);
        tabs.set(id, tab);
        await tab.open();
        tell({ t: 'attached', id, targetId: target.id });
        return;
      }
    } catch (error) { log('attach', error.message); tabs.delete(id); }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  tell({ t: 'attached', id, error: 'Page not found' });
}

// A page left alone cannot scroll itself for us, so the virtual mouse turns its wheel
function wheelIfNeeded() {
  const check = !!tabs.get(activeTab)?.standingBack;
  pointer.wheel(check || tabs.get(activeTab)?.wheeling === 'mouse');
  tell({ t: 'watch', shown: !!activeTab, check });
}

setInterval(() => void tabs.get(activeTab)?.ensure(), 1500);

let mouseOpen = false;
let mouseTimer;
function openMouse(open) {
  if (open && !pointer.allowed) { tell({ t: 'mouse-open', open: false }); pointer.setAvailable(false); return; }
  if (open === mouseOpen) return;
  mouseOpen = open;
  if (!open) pointer.setAvailable(false, 'not in use');
  tell({ t: 'mouse-open', open });
}

const commands = {
  attach: ({ id, targetId, url }) => attach(id, targetId, url),
  detach: ({ id }) => tabs.get(id)?.close(),
  active: ({ id }) => {
    if (activeTab === id) return;
    const before = tabs.get(activeTab);
    if (before) {
      pointer.press(before, 'left', false);
      // The system cursor stays where it is when switching tabs. One drawn by a page does not.
      if (before.inUse) before.release();
    }
    before?.setScroll(0);
    activeTab = id;
    pointer.setActive(!!id);
    wheelIfNeeded();
    if (id) { tabs.get(id)?.setQuiet(pointer.suspended); }
    clearTimeout(mouseTimer);
    if (id) openMouse(true);
    else mouseTimer = setTimeout(() => openMouse(false), 120000);
    void tabs.get(id)?.ensure();
  },
  // Steam's own D-pad style presses, for controllers that cannot be read directly
  stick: ({ v }) => pointer.send({ t: 'stick', v }),
  suspend: ({ on, away }) => pointer.suspend(!!on, !!away),
  // Plugged in early, because the system takes a moment to show a new mouse
  ready: () => { clearTimeout(mouseTimer); openMouse(true); if (!activeTab) mouseTimer = setTimeout(() => openMouse(false), 120000); },
  press: ({ id, down, button = 'left' }) => { const tab = tabs.get(id); if (tab) pointer.press(tab, button, !!down); },
  release: ({ id }) => { const tab = tabs.get(id); if (tab?.inUse) tab.release(); },
  // The backend's answer about the virtual mouse
  'mouse-ready': ({ ok, reason }) => pointer.setAvailable(!!ok && mouseOpen, reason),
  // A link that opened a tab: like following it, so the site learns where the visitor comes from
  visit: ({ id, url, referrer }) => {
    const tab = tabs.get(id);
    if (tab && /^https?:/.test(url)) tab.connection.send('Page.navigate', { url, referrer }).catch((error) => log('visit', error.message));
  },
  edit: ({ id, command }) => tabs.get(id)?.edit(command),
  save: ({ id, url }) => tabs.get(id)?.saveFile(url),
  settings: async ({ settings: next }) => {
    const before = JSON.stringify([settings.adblock, settings.allowAds]);
    const look = settings.cursor;
    const colors = JSON.stringify([settings.darkSites, settings.forceDark]);
    settings = { ...settings, ...next };
    if (colors !== JSON.stringify([settings.darkSites, settings.forceDark])) {
      for (const tab of tabs.values()) for (const session of tab.sessions.values()) void tab.applyColors(session);
    }
    if (settings.cursor !== look) for (const tab of tabs.values()) tab.setCursor();
    pointer.send({ t: 'speed', value: settings.pointerSpeed });
    if (pointer.allowed !== (settings.systemPointer !== false)) {
      pointer.allowed = settings.systemPointer !== false;
      pointer.doubts = 0;
      mouseOpen = false;
      openMouse(!!activeTab);
    }
    if (before === JSON.stringify([settings.adblock, settings.allowAds])) return;
    for (const tab of tabs.values()) await tab.resetFilters();
  },
  // Memory is gone. Leaving the page on screen gives back what it holds, before the whole system stops.
  relieve: async () => {
    const tab = tabs.get(activeTab);
    if (!tab) return;
    const target = (await (await fetch(endpoint + '/json', { signal: AbortSignal.timeout(5000) })).json()).find(({ id }) => id === tab.targetId);
    if (!target?.webSocketDebuggerUrl || !/^http/.test(target.url)) return;
    const connection = new Connection(target.webSocketDebuggerUrl);
    await connection.opened;
    await connection.send('Page.navigate', { url: 'about:blank' }).catch(() => {});
    connection.close();
    tell({ t: 'memory', id: tab.id, url: target.url, host: hostname(target.url) });
  },
  type: ({ id, key }) => tabs.get(id)?.type(key),
  back: ({ id }) => { const tab = tabs.get(id); return tab?.standingBack ? tell({ t: 'plain-back', id }) : tab?.back(); },
  leave: async ({ id }) => {
    const tab = tabs.get(id);
    if (tab?.mainContext !== undefined) await tab.connection.send('Runtime.evaluate', { expression: 'sb.leave()', contextId: tab.mainContext, awaitPromise: true }).catch(() => {});
    tell({ t: 'left', id });
  },
  'leave-fullscreen': ({ id }) => tabs.get(id)?.evaluate('document.fullscreenElement&&document.exitFullscreen()'),
  enter: ({ id }) => tabs.get(id)?.evaluate('sb.enter()'),
  retry: ({ id, url }) => tabs.get(id)?.saveFile(url) ?? [...tabs.values()][0]?.saveFile(url) ?? downloads.fetch(url, {}),
  reload: ({ id }) => tabs.get(id)?.connection.send('Page.reload'),
  zoom: ({ id, level }) => tabs.get(id)?.evaluate(`document.documentElement.style.zoom=${Number(level) || 1}`),
  'cancel-download': ({ download }) => downloads.cancel(download),
};

createInterface({ input: process.stdin }).on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); await commands[message.t]?.(message); } catch (error) { log(message?.t || 'message', error.message); }
}).on('close', () => { pointer.setActive(false); setTimeout(() => process.exit(0), 50); });

startFilterUpdates(dataDirectory);
// Otherwise the first page would have to wait for the lists
setTimeout(warmUp, 0);
tell({ t: 'hello', versions: { node: process.versions.node, arch: process.arch } });
