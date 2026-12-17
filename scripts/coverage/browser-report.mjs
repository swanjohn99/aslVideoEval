import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {resolve, relative, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import v8ToIstanbul from 'v8-to-istanbul';
import libCoverage from 'istanbul-lib-coverage';
import v8Coverage from '@bcoe/v8-coverage';
import {eligible} from './scope.mjs';
import {normalize} from './report.mjs';

export function sourcePath(root, url) {
  if (url.startsWith('file:')) return relative(root, fileURLToPath(new URL(url))).replaceAll('\\', '/');
  if (!/^https?:/.test(url)) return null;
  const pathname = decodeURIComponent(new URL(url).pathname).replace(/^\//, '');
  const candidates = [pathname, 'web/' + pathname];
  const matches = candidates.filter(file => !relative(root, resolve(root, file)).startsWith('..') && existsSync(resolve(root, file)));
  if (matches.length > 1) throw Error('Ambiguous browser source URL: ' + url);
  return matches[0] || null;
}
export function mapFor(root, file, script) {
  const match = script.source.match(/\/\/[#@]\s*sourceMappingURL=(\S+)/);
  if (!match) return undefined;
  let map;
  if (match[1].startsWith('data:application/json')) {
    const comma = match[1].indexOf(',');
    const header = match[1].slice(0, comma), payload = match[1].slice(comma + 1);
    map = JSON.parse(header.includes(';base64') ? Buffer.from(payload, 'base64').toString() : decodeURIComponent(payload));
  } else {
    const url = new URL(match[1], script.url);
    const path = sourcePath(root, url.href);
    if (!path) throw Error('Missing browser source map: ' + url.href);
    map = JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  }
  if (map.version !== 3 || !Array.isArray(map.sources) || !map.sources.length) throw Error('Invalid browser source map');
  const sources = map.sources.map((name, index) => {
    const path = name.startsWith('file:') ? fileURLToPath(name) : resolve(dirname(resolve(root, file)), map.sourceRoot?.startsWith('file:') ? fileURLToPath(map.sourceRoot) : map.sourceRoot || '', name);
    const canonical = relative(root, path).replaceAll('\\', '/');
    if (canonical.startsWith('..')) throw Error('Source map outside repository: ' + name);
    const actual = readFileSync(path, 'utf8');
    if (map.sourcesContent?.[index] != null && map.sourcesContent[index] !== actual) throw Error('Incompatible browser source revision: ' + canonical);
    return {path, actual};
  });
  return {sourcemap: {...map, sourceRoot: '', sources: sources.map(item => item.path), sourcesContent: sources.map(item => item.actual)}};
}
export async function browserReport(root, entries, directory, metadata = {}) {
  const files = readdirSync(directory).filter(file => /^chromium-.*\.json$/.test(file));
  if (!files.length) throw Error('Missing required Chromium coverage reports');
  const merged = libCoverage.createCoverageMap({});
  const targets = [];
  const browserVersions = new Set();
  const batches = new Map();
  let mappedScripts = 0;
  const mappingGaps = [];
  for (const file of files) {
    const raw = JSON.parse(readFileSync(resolve(directory, file), 'utf8'));
    if (raw.schema !== 1 || raw.runtime !== 'Chromium CDP' || !raw.snapshots?.length || !raw.targets?.length || !Array.isArray(raw.scripts) || !Array.isArray(raw.errors) || raw.errors.length) throw Error('Invalid or failed Chromium coverage report: ' + file);
    if (!raw.browserVersion?.product || !raw.browserVersion?.jsVersion) throw Error('Missing Chromium runtime version');
    browserVersions.add(JSON.stringify(raw.browserVersion));
    targets.push(...raw.targets);
    for (const script of raw.scripts) {
      const target = raw.targets.find(target => target.sessionId === script.sessionId);
      if (!raw.snapshots.some(snapshot => raw.targets.find(other => other.sessionId === snapshot.sessionId)?.isolate === target?.isolate && snapshot.result?.some(range => range.scriptId === script.id && range.url === script.url))) throw Error('Missing Chromium script ranges: ' + script.url);
    }
    const scripts = new Map(raw.scripts.map(script => [JSON.stringify([script.sessionId, script.id, script.url]), script]));
    for (const snapshot of raw.snapshots) {
      if (!Array.isArray(snapshot.result)) throw Error('Invalid Chromium snapshot');
      for (const range of snapshot.result) {
        const script = scripts.get(JSON.stringify([snapshot.sessionId, range.scriptId, range.url])) || raw.scripts.find(script => script.id === range.scriptId && script.url === range.url);
        if (!script) {
          if (/\.[cm]?js(?:[?#]|$)/.test(range.url)) throw Error('Missing Chromium script source: ' + range.url);
          continue;
        }
        if (!Array.isArray(range.functions) || !range.functions.length || range.functions.some(fn => !Array.isArray(fn.ranges) || !fn.ranges.length)) throw Error('Missing Chromium execution ranges: ' + script.url);
        for (const fn of range.functions) for (const block of fn.ranges || []) {
          if (![block.startOffset, block.endOffset, block.count].every(Number.isInteger) || block.startOffset < 0 || block.endOffset < block.startOffset || block.endOffset > script.source.length || block.count < 0) throw Error('Invalid Chromium execution range: ' + script.url);
        }
        const canonical = sourcePath(root, script.url);
        if (!canonical || !/\.[cm]?[jt]sx?$/.test(canonical)) continue;
        if (canonical === 'web/runtime-config.js' && script.source === "export const mode = 'cloudflare';\nexport const mediaModulesReady = true;\n") {
          mappingGaps.push({url: script.url, file: canonical, reason: 'dev-local generated configuration has different semantics; canonical source remains uncovered'});
          continue;
        }
        if (script.source !== readFileSync(resolve(root, canonical), 'utf8')) throw Error('Incompatible browser source revision: ' + canonical);
        const sourceMap = mapFor(root, canonical, script);
        if (!sourceMap && !eligible(canonical)) continue;
        if (!batches.has(canonical)) batches.set(canonical, {script, sourceMap, coverages: []});
        batches.get(canonical).coverages.push({...range, scriptId: '0', url: canonical});
        mappedScripts++;
      }
    }
  }
  // Merge reset-on-read V8 intervals BEFORE conversion. Converting a partial
  // function-only interval alone defaults unrelated Istanbul lines to covered.
  for (const [canonical, {script, sourceMap, coverages}] of batches) {
    const converter = v8ToIstanbul(resolve(root, canonical), 0, {source: script.source, sourceMap}, path => !eligible(relative(root, path).replaceAll('\\', '/')));
    await converter.load();
    converter.applyCoverage(v8Coverage.mergeScriptCovs(coverages).functions);
    merged.merge(converter.toIstanbul());
  }
  if (browserVersions.size !== 1) throw Error('Incompatible Chromium runtime versions');
  if (!mappedScripts || !merged.files().length) throw Error('Empty native Chromium production execution');
  // Reuse the Node all-source denominator for files absent in Chromium. An
  // unloaded module never borrows runtime evidence from the other collector.
  const raw = merged.toJSON();
  for (const entry of entries) {
    const path = resolve(root, entry.file);
    if (raw[path]) continue;
    const converter = v8ToIstanbul(path, 0, {source: entry.source});
    await converter.load();
    converter.applyCoverage([{functionName: '(empty-report)', isBlockCoverage: true, ranges: [{startOffset: 0, endOffset: entry.source.length, count: 0}]}]);
    Object.assign(raw, converter.toIstanbul());
  }
  return normalize(root, entries, raw, {...metadata, nativeRanges: true, collection: {rawFiles: files.length, executedModules: merged.files().length, mappedScripts, targets, mappingGaps}, runtimeVersions: {node: process.version, chromium: JSON.parse([...browserVersions][0])}, measurement: 'Native Chromium CDP pages, frames and worker isolates'});
}
export function combine(node, browser) {
  if (node.identityVersion !== browser.identityVersion || node.version !== browser.version || node.inventory.join('\n') !== browser.inventory.join('\n')) throw Error('Incompatible runtime report inventories or tooling');
  const native = new Map(browser.files.map(file => [file.file, file]));
  return {...node, runtimeVersions: browser.runtimeVersions, browserCollection: browser.collection, measurement: 'Node V8 and native Chromium CDP; union of executable source identities', files: node.files.map(file => {
    const other = native.get(file.file);
    if (file.source !== other.source) throw Error('Incompatible runtime source revision: ' + file.file);
    const metrics = {};
    for (const metric of ['lines', 'functions', 'branches']) {
      const nodeItems = metric !== 'lines' && file.all && !other.all ? [] : file[metric];
      const browserItems = metric !== 'lines' && other.all && !file.all ? [] : other[metric];
      const items = new Map(nodeItems.map(item => [item.key, {...item, nodeHits: item.hits, browserHits: 0, hasNode: true, hasBrowser: false}]));
      for (const item of browserItems) {
        const previous = items.get(item.key);
        items.set(item.key, {...item, nodeHits: previous?.nodeHits || 0, browserHits: item.hits, hasNode: previous?.hasNode || false, hasBrowser: true, hits: Math.max(previous?.hits || 0, item.hits)});
      }
      metrics[metric] = [...items.values()];
    }
    return {...file, ...metrics, unmeasuredDecisions: file.unmeasuredDecisions.filter(key => !metrics.branches.some(branch => branch.context === key)), all: file.all && other.all, runtimeEvidence: {node: file.coverage, browser: other.coverage}, coverage: Object.fromEntries(Object.entries(metrics).map(([metric, items]) => [metric, {covered: items.filter(item => item.hits > 0).length, total: items.length, percent: items.length ? 100 * items.filter(item => item.hits > 0).length / items.length : null}]))};
  })};
}
