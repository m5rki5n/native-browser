// Saves files from Steam's browser, which otherwise ignores downloads.
const fs = require('node:fs');
const path = require('node:path');

const shown = /^(text\/|image\/|audio\/|video\/|application\/(json|xhtml\+xml|xml|pdf|javascript|ecmascript|rss\+xml|atom\+xml|signed-exchange)|multipart\/x-mixed-replace)/i;

function header(headers, name) {
  return headers?.find((item) => item.name.toLowerCase() === name)?.value || '';
}

function isDownload(status, headers) {
  if (status < 200 || status >= 300 || status === 204 || status === 205) return false;
  if (/^\s*attachment/i.test(header(headers, 'content-disposition'))) return true;
  const type = header(headers, 'content-type').split(';')[0].trim();
  return !!type && !shown.test(type);
}

function fileName(url, headers) {
  const disposition = header(headers, 'content-disposition');
  let name = '';
  const extended = /filename\*\s*=\s*(?:UTF-8|ISO-8859-1)?''([^;]+)/i.exec(disposition);
  try { if (extended) name = decodeURIComponent(extended[1].trim()); } catch {}
  name ||= /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(disposition)?.[1] || /filename\s*=\s*([^;"]+)/i.exec(disposition)?.[1]?.trim() || '';
  if (!name) try { name = decodeURIComponent(new URL(url).pathname.split('/').pop()); } catch {}
  name = name.replace(/[\/\\\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '').trim();
  while (Buffer.byteLength(name) > 200) name = name.slice(0, -10) + path.extname(name).slice(0, 8);
  return name || 'download';
}

class Downloads {
  constructor(directory, notify) {
    this.directory = directory;
    this.notify = notify;
    this.active = new Map();
    this.nextId = Date.now();
  }

  reserve(name) {
    fs.mkdirSync(this.directory, { recursive: true });
    const { name: base, ext } = path.parse(name);
    for (let i = 0; ; i++) {
      const file = path.join(this.directory, i ? `${base} (${i})${ext}` : name);
      if (fs.existsSync(file)) continue;
      try { return { file, part: file + '.part', descriptor: fs.openSync(file + '.part', 'wx', 0o644) }; } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  }

  // The browser's own response is read, so one-time links and forms work and nothing is requested twice.
  async save(call, requestId, url, headers) {
    const { stream } = await call('Fetch.takeResponseBodyAsStream', { requestId });
    const read = async function* () {
      for (;;) {
        const { data, base64Encoded, eof } = await call('IO.read', { handle: stream, size: 1 << 20 });
        yield Buffer.from(data || '', base64Encoded ? 'base64' : 'utf8');
        if (eof) return;
      }
    };
    await this.store(read(), fileName(url, headers), header(headers, 'content-encoding') ? 0 : Number(header(headers, 'content-length')) || 0, url);
    void call('IO.close', { handle: stream }).catch(() => {});
    void call('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
  }

  // For things the page has already loaded, such as a picture
  async fetch(url, headers) {
    let response;
    try { response = await fetch(url, { headers }); } catch {}
    const list = [...response?.headers || []].map(([name, value]) => ({ name, value }));
    const type = header(list, 'content-type').split(';')[0];
    let name = url.startsWith('data:') ? 'image' : fileName(url, list);
    if (!path.extname(name) && type.startsWith('image/')) name += '.' + type.slice(6).replace('jpeg', 'jpg').replace(/\W.*/, '');
    const total = header(list, 'content-encoding') ? 0 : Number(header(list, 'content-length')) || 0;
    await this.store(response?.ok && response.body, name, total, url.startsWith('data:') ? '' : url);
  }

  async store(chunks, name, total, url) {
    const id = String(++this.nextId);
    const entry = { id, name, received: 0, total, state: 'active', url };
    let target;
    let reported = 0;
    const report = () => { reported = Date.now(); this.notify({ ...entry, file: target?.file }); };
    try {
      if (!chunks) throw new Error('unavailable');
      target = this.reserve(entry.name);
      entry.name = path.basename(target.file);
      this.active.set(id, entry);
      report();
      for await (const chunk of chunks) {
        if (entry.cancelled) throw new Error('cancelled');
        fs.writeSync(target.descriptor, chunk);
        entry.received += chunk.length;
        if (Date.now() - reported > 500) report();
      }
      if (total && entry.received < total) throw new Error('incomplete');
      fs.fsyncSync(target.descriptor);
      fs.closeSync(target.descriptor);
      target.descriptor = undefined;
      fs.renameSync(target.part, target.file);
      entry.state = 'done';
    } catch {
      entry.state = entry.cancelled ? 'cancelled' : 'failed';
      if (target) {
        if (target.descriptor !== undefined) fs.closeSync(target.descriptor);
        fs.rmSync(target.part, { force: true });
      }
    } finally {
      this.active.delete(id);
      report();
    }
  }

  cancel(id) { const entry = this.active.get(id); if (entry) entry.cancelled = true; }
}

module.exports = { Downloads, isDownload, fileName };
