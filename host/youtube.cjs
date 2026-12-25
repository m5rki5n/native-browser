// From Master Browser (MIT). Serialized into YouTube's page world. This uses only standard web APIs.
function filterYouTubePlayerAds(enabled) {
  const filter = Symbol.for('browser.youtubePlayerAds');
  const existing = window[filter];
  if (!enabled) {
    existing?.();
    return;
  }
  if (existing) return;

  const restore = [];
  const adFields = ['adPlacements', 'adSlots', 'playerAds'];
  const api = location.origin + '/youtubei/v1/';
  let active = true;

  function playerEndpoint(url) {
    if (!active || !url?.startsWith(api)) return false;
    const method = url.slice(api.length).split(/[?#]/, 1)[0];
    return method === 'player' || method === 'next';
  }

  function filterPlayer(player) {
    if (player?.playabilityStatus?.status !== 'OK' || (!player.streamingData && !player.videoDetails)) return player;
    let filtered;
    for (const field of adFields) {
      if (!Object.hasOwn(player, field) || !Array.isArray(player[field]) || !player[field].length) continue;
      filtered ??= { ...player };
      filtered[field] = [];
    }
    return filtered ?? player;
  }

  function filterResponse(body) {
    const filtered = filterPlayer(body);
    const nested = body?.playerResponse;
    const filteredNested = filterPlayer(nested);
    return filteredNested === nested ? filtered : { ...filtered, playerResponse: filteredNested };
  }

  function filterText(text) {
    if (text.length > 4_194_304 || !adFields.some(field => text.includes('"' + field + '"'))) return text;
    const offset = text.startsWith(")]}'") ? text.indexOf('\n') + 1 : 0;
    try {
      const body = JSON.parse(text.slice(offset));
      const filtered = filterResponse(body);
      return body === filtered ? text : text.slice(0, offset) + JSON.stringify(filtered);
    } catch {
      return text;
    }
  }

  const initial = 'ytInitialPlayerResponse';
  const original = Object.getOwnPropertyDescriptor(window, initial);
  if (!original || (original.configurable && original.writable)) {
    let raw = original?.value;
    let filtered = filterPlayer(raw);
    const get = () => filtered;
    const set = (player) => { raw = player; filtered = active ? filterPlayer(player) : player; };
    Object.defineProperty(window, initial, {
      configurable: true, enumerable: original?.enumerable ?? true, get, set,
    });
    restore.push(() => {
      if (Object.getOwnPropertyDescriptor(window, initial)?.get !== get) return;
      if (original || raw !== undefined) {
        Object.defineProperty(window, initial, {
          configurable: true, enumerable: true, writable: true, ...original, value: raw,
        });
      } else delete window[initial];
    });
  }

  for (const [field, prune] of [['json', filterResponse], ['text', filterText]]) {
    const prototype = Response.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, field);
    if (!descriptor?.configurable || typeof descriptor.value !== 'function') continue;
    const read = function (...args) {
      const result = Reflect.apply(descriptor.value, this, args);
      if (!this.ok || !playerEndpoint(this.url)) return result;
      return result.then(body => active ? prune(body) : body);
    };
    Object.defineProperty(prototype, field, { ...descriptor, value: read });
    restore.push(() => {
      if (Object.getOwnPropertyDescriptor(prototype, field)?.value === read) {
        Object.defineProperty(prototype, field, descriptor);
      }
    });
  }

  const xhr = XMLHttpRequest.prototype;
  const open = Object.getOwnPropertyDescriptor(xhr, 'open');
  if (open?.configurable && typeof open.value === 'function') {
    const responses = new WeakMap();
    const begin = function (...args) {
      responses.delete(this);
      return Reflect.apply(open.value, this, args);
    };
    Object.defineProperty(xhr, 'open', { ...open, value: begin });
    restore.push(() => {
      if (xhr.open === begin) Object.defineProperty(xhr, 'open', open);
    });
    for (const field of ['response', 'responseText']) {
      const descriptor = Object.getOwnPropertyDescriptor(xhr, field);
      if (!descriptor?.configurable || typeof descriptor.get !== 'function') continue;
      const get = function () {
        const value = Reflect.apply(descriptor.get, this, []);
        if (this.readyState !== 4 || this.status < 200 || this.status >= 300 ||
            !playerEndpoint(this.responseURL)) return value;
        let cached = responses.get(this);
        if (!cached) {
          cached = {};
          responses.set(this, cached);
        }
        if (!Object.hasOwn(cached, field)) {
          cached[field] = typeof value === 'string' ? filterText(value) :
            this.responseType === 'json' ? filterResponse(value) : value;
        }
        return cached[field];
      };
      Object.defineProperty(xhr, field, { ...descriptor, get });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(xhr, field)?.get === get) {
          Object.defineProperty(xhr, field, descriptor);
        }
      });
    }
  }

  Object.defineProperty(window, filter, {
    configurable: true,
    value: () => {
      active = false;
      for (const undo of restore) undo();
      delete window[filter];
    },
  });
}

module.exports = { filterYouTubePlayerAds };
