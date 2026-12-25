// Compile uBlock Origin's default lists for the bundled filter engine.
// Runs at build time, and in a worker thread for daily updates.
const fs = require('node:fs');
const path = require('node:path');

const bundled = path.join(__dirname, 'filter-lists', 'ublock');
const lists = {
  'filters.min.txt': 'filters/filters.min.txt',
  'badware.min.txt': 'filters/badware.min.txt',
  'privacy.min.txt': 'filters/privacy.min.txt',
  'unbreak.min.txt': 'filters/unbreak.min.txt',
  'quick-fixes.min.txt': 'filters/quick-fixes.min.txt',
  'easylist.txt': 'thirdparties/easylist.txt',
  'easyprivacy.txt': 'thirdparties/easyprivacy.txt',
};
const mirrors = ['https://ublockorigin.pages.dev/', 'https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main/'];
const environment = new Set(['ext_ublock', 'env_chromium', 'true']);
const pageConfig = { loadExtendedSelectors: false, loadCSPFilters: false };
const popupOption = /\$(?:[^\r\n]*,)?popup(?:,|$)/;
const isPopupRule = (line) => !line.startsWith('!') && !line.includes('##') && popupOption.test(line);

function condition(expression) {
  return expression.split('||').some((group) => group.split('&&').every((part) => {
    const token = part.replace(/[()\s]/g, '');
    return token.startsWith('!') ? !environment.has(token.slice(1)) : environment.has(token);
  }));
}

function preprocess(text) {
  const kept = [];
  const stack = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('!#if ')) stack.push(condition(line.slice(5)));
    else if (line.startsWith('!#else')) stack.push(!stack.pop());
    else if (line.startsWith('!#endif')) stack.pop();
    else if (stack.every(Boolean)) kept.push(line);
  }
  return kept;
}

function popupRule(line) {
  const separator = line.lastIndexOf('$');
  // The rule is evaluated against a top-level popup, independently of site network traffic.
  const options = line.slice(separator + 1).split(',')
    .filter((option) => !['popup', 'subdocument', 'document', 'doc'].includes(option));
  return line.slice(0, separator) + (options.length ? '$' + options.join(',') : '');
}

function compile(directory, output) {
  const { FiltersEngine } = require('@ghostery/adblocker');
  const lines = Object.keys(lists).flatMap((name) => {
    const updated = directory && path.join(directory, name);
    return preprocess(fs.readFileSync(updated && fs.existsSync(updated) ? updated : path.join(bundled, name), 'utf8'));
  });
  // This AnkerGames click-ad request can also be made without the blocked loader.
  lines.push('||luugy.com/5/$third-party,domain=ankergames.net');
  const page = FiltersEngine.parse(lines.filter((line) => !isPopupRule(line)).join('\n'), pageConfig);
  const resources = fs.readFileSync(path.join(bundled, 'resources.json'), 'utf8');
  page.updateResources(resources, String(resources.length));
  const popup = FiltersEngine.parse(lines.filter(isPopupRule).map(popupRule).join('\n'), { loadExtendedSelectors: false });
  for (const [name, engine] of [['page.bin', page], ['popup.bin', popup]]) {
    const file = path.join(output, name);
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, engine.serialize());
    fs.renameSync(temporary, file);
  }
}

async function download(name) {
  for (const mirror of mirrors) {
    try {
      const response = await fetch(mirror + lists[name], { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) continue;
      const text = await response.text();
      const original = fs.statSync(path.join(bundled, name)).size;
      // Reject error pages and truncated lists. Real lists change slowly.
      if (text.length < original * 0.4 || text.length > original * 3 || /^\s*</.test(text)) continue;
      return text;
    } catch {}
  }
}

async function updateLists(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  let updated = 0;
  for (const name of Object.keys(lists)) {
    const text = await download(name);
    if (!text) continue;
    const file = path.join(directory, name);
    fs.writeFileSync(file + '.tmp', text);
    fs.renameSync(file + '.tmp', file);
    updated++;
  }
  if (!updated) return false;
  compile(directory, directory);
  fs.writeFileSync(path.join(directory, 'updated'), String(Date.now()));
  return true;
}

const { isMainThread, parentPort, workerData } = require('node:worker_threads');
if (require.main === module && process.argv[2] === '--compile') {
  compile(null, path.join(__dirname, 'filter-lists'));
} else if (!isMainThread && workerData?.filterDirectory) {
  updateLists(workerData.filterDirectory).then((ok) => parentPort.postMessage(ok), () => parentPort.postMessage(false));
}

module.exports = { compile, preprocess, updateLists };
