import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {resolve, relative} from 'node:path';
import {critical, exclusions} from './scope.mjs';
import {executableLines, lineCorrespondence, locationIdentity, rangeIdentity, canonical, coveredRangePartition} from './identity.mjs';

function count(value, label) {
  if (!Number.isInteger(value) || value < 0) throw Error('Invalid coverage count: ' + label);
  return value;
}
function anchor(lines, loc) {
  if (!loc?.start || !loc.end) throw Error('Missing coverage location');
  const {start, end} = loc;
  if (!Number.isInteger(start.line) || !Number.isInteger(end.line) || start.line < 1 || end.line > lines.length || start.line > end.line) throw Error('Invalid coverage location');
  return lines.slice(start.line - 1, end.line).map((line, i, all) => line.slice(i === 0 ? start.column : 0, i === all.length - 1 ? end.column : undefined)).join('\n').trim();
}
function occurrences(items) {
  const seen = new Map();
  return items.map(item => {
    const ordinal = seen.get(item.text) || 0;
    seen.set(item.text, ordinal + 1);
    return {...item, key: JSON.stringify([item.text, ordinal])};
  });
}
function decisionContext(file, source) {
  const printer = ts.createPrinter({removeComments: true, newLine: ts.NewLineKind.LineFeed});
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (parsed.parseDiagnostics.length) throw Error('Invalid coverage source: ' + file + ': ' + ts.flattenDiagnosticMessageText(parsed.parseDiagnostics[0].messageText, ' '));
  const decisions = [];
  function visit(node) {
    let expression;
    if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node) || ts.isSwitchStatement(node) || ts.isCaseClause(node)) expression = node.expression || node.condition;
    if (ts.isConditionalExpression(node)) expression = node.condition;
    if (ts.isBinaryExpression(node) && ['&&', '||', '??'].includes(node.operatorToken.getText(parsed))) expression = node;
    const owners = [];
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent)) owners.unshift(parent.name?.getText(parsed) || parent.parent?.name?.getText(parsed) || '<anonymous>');
      else if (ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) owners.unshift(parent.name?.getText(parsed) || '<class>');
    }
    if (expression || ts.isCatchClause(node) || ts.isDefaultClause(node) || (ts.isParameter(node) && node.initializer)) decisions.push({kind: node.kind, start: node.getStart(parsed), end: node.getEnd(), text: owners.join('/') + ':' + ts.SyntaxKind[node.kind] + ':' + printer.printNode(ts.EmitHint.Unspecified, node, parsed).trim()});
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  const seen = new Map();
  for (const decision of decisions) {
    const ordinal = seen.get(decision.text) || 0;
    seen.set(decision.text, ordinal + 1);
    decision.text = JSON.stringify([decision.text, ordinal]);
  }
  const context = loc => {
    const offset = parsed.getPositionOfLineAndCharacter(loc.start.line - 1, loc.start.column);
    return decisions.filter(node => node.start <= offset && node.end >= offset).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.text || '';
  };
  const position = loc => {
    const offset = parsed.getPositionOfLineAndCharacter(loc.start.line - 1, loc.start.column);
    const decision = decisions.filter(node => node.start <= offset && node.end >= offset).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    return decision ? JSON.parse(canonical(source.slice(decision.start, offset))).length : null;
  };
  return {context, position, decisions: decisions.map(node => node.text), parameters: decisions.filter(node => node.kind === ts.SyntaxKind.Parameter).map(node => node.text)};
}
export function normalize(root, entries, raw, metadata = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Missing or invalid Istanbul report');
  const byPath = new Map(Object.entries(raw).map(([file, data]) => [relative(root, resolve(file)).replaceAll('\\', '/'), data]));
  const files = entries.map(({file, runtime, source}) => {
    const sourceLines = source.split('\n');
    const identity = locationIdentity(file, source);
    const range = rangeIdentity(file, source);
    const {context, position, decisions, parameters} = decisionContext(file, source);
    const data = byPath.get(file);
    if (!data || !data.statementMap || !data.fnMap || !data.branchMap || !data.s || !data.f || !data.b) throw Error('Missing or invalid coverage module: ' + file);
    const lineCounts = new Map();
    for (const [id, loc] of Object.entries(data.statementMap)) {
      const hits = count(data.s[id], file + ' statement ' + id);
      anchor(sourceLines, loc);
      for (let line = loc.start.line; line <= loc.end.line; line++) lineCounts.set(line, Math.max(lineCounts.get(line) || 0, hits));
    }
    const branchItems = Object.entries(data.branchMap).flatMap(([id, branch]) => {
      const hits = data.b[id];
      if (!Array.isArray(hits) || hits.length !== branch.locations?.length) throw Error('Invalid branch counts: ' + file);
      return branch.locations.map((loc, i) => {
        const measured = range(loc);
        const entry = measured.identity === 'module-entry' || measured.identity.startsWith('function-entry:');
        const decision = entry ? '' : context(loc);
        const text = JSON.stringify([decision, entry ? null : position(loc), branch.type, i, entry ? '' : identity(loc), measured.identity]);
        return {line: loc.start.line, loc, scope: measured.scope, precise: data.all !== true, context: decision, anchor: anchor(sourceLines, loc).split('\n')[0], syntax: measured.syntax, text, key: text, hits: count(hits[i], file + ' branch ' + id)};
      });
    });
    // V8 may expose the same source interval through multiple parent ranges.
    // Identity comes from source boundaries, not report occurrence order.
    const uniqueBranches = new Map();
    for (const item of branchItems) {
      const previous = uniqueBranches.get(item.key);
      uniqueBranches.set(item.key, {...item, hits: Math.max(previous?.hits || 0, item.hits)});
    }
    const branches = [...uniqueBranches.values()];
    const before = (a, b) => a.line < b.line || (a.line === b.line && a.column <= b.column);
    const functions = occurrences(Object.entries(data.fnMap).map(([id, fn]) => {
      const hits = count(data.f[id], file + ' function ' + id);
      const scope = range(fn.loc).scope;
      const evidence = metadata.nativeRanges && hits === 0 && scope !== '<module>' && branches.find(branch => branch.hits > 0 && branch.scope === scope && before(fn.loc.start, branch.loc.start) && before(branch.loc.end, fn.loc.end));
      return {line: fn.loc.start.line, text: identity(fn.loc), hits: evidence ? 1 : hits, ...(evidence ? {counterHits: hits, nativeBodyEvidence: evidence.key} : {})};
    }));
    const lines = executableLines(file, source, lineCounts, metadata.nativeRanges ? branches : undefined);
    const unmeasuredDecisions = parameters.filter(key => !branches.some(branch => branch.context === key));
    const coverage = Object.fromEntries(Object.entries({lines, functions, branches}).map(([name, items]) => {
      const covered = items.filter(item => item.hits > 0).length;
      return [name, {covered, total: items.length, percent: items.length ? 100 * covered / items.length : null}];
    }));
    return {file, runtime, source, decisions, unmeasuredDecisions, lines, functions, branches, coverage, all: data.all === true};
  });
  return {schema: 1, identityVersion: 7, tool: 'c8/V8', measurement: 'Node V8 imports, not native browser/Worker execution', exclusions, ...metadata, files};
}
export function readReport(path, expectedInventory) {
  let report;
  try { report = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { throw Error('Required coverage report unavailable: ' + path + ': ' + error.message, {cause: error}); }
  if (report.schema !== 1 || report.identityVersion !== 7 || report.tool !== 'c8/V8' || typeof report.version !== 'string' || !Array.isArray(report.files) || !report.files.length || !report.collection?.rawFiles || !report.collection?.executedModules) throw Error('Invalid or empty required coverage report: ' + path);
  const paths = new Set();
  for (const file of report.files) {
    if (paths.has(file.file)) throw Error('Duplicate coverage module: ' + file.file);
    paths.add(file.file);
    if (typeof file.source !== 'string' || !Array.isArray(file.decisions) || !Array.isArray(file.unmeasuredDecisions)) throw Error('Missing source decision inventory: ' + file.file);
    if (executableLines(file.file, file.source, new Map(file.source.split('\n').map((_, i) => [i + 1, 0]))).length && !file.lines?.length) throw Error('Missing module line evidence: ' + file.file);
    for (const metric of ['lines', 'functions', 'branches']) {
      if (!Array.isArray(file[metric])) throw Error('Missing metric: ' + file.file + ' ' + metric);
      const keys = new Set();
      for (const item of file[metric]) {
        count(item.hits, file.file);
        if (typeof item.key !== 'string' || !Number.isInteger(item.line) || item.line < 1 || keys.has(item.key)) throw Error('Invalid or duplicate coverage identity');
        keys.add(item.key);
      }
    }
  }
  if (!Array.isArray(report.inventory) || report.inventory.length !== paths.size || report.inventory.some(file => !paths.has(file))) throw Error('Required report inventory mismatch');
  if (!Array.isArray(expectedInventory) || expectedInventory.length !== paths.size || expectedInventory.some(file => !paths.has(file))) throw Error('Actual source inventory mismatch');
  return report;
}
export function summary(report) {
  const runtimes = {};
  for (const file of report.files) {
    const runtime = runtimes[file.runtime] ||= {modules: 0, unloaded: 0, nativeRuntime: report.browserCollection ? 'mapped Chromium CDP evidence; native server/extension/recorder APIs unmeasured' : 'unmeasured', unmeasuredDecisions: 0, lines: {covered: 0, total: 0}, functions: {covered: 0, total: 0}, branches: {covered: 0, total: 0}};
    runtime.modules++;
    runtime.unmeasuredDecisions += file.unmeasuredDecisions.length;
    if (file.all) runtime.unloaded++;
    for (const metric of ['lines', 'functions', 'branches']) {
      runtime[metric].total += file[metric].length;
      runtime[metric].covered += file[metric].filter(item => item.hits > 0).length;
    }
  }
  for (const runtime of Object.values(runtimes)) for (const metric of ['lines', 'functions', 'branches']) {
    runtime[metric].percent = runtime[metric].total ? 100 * runtime[metric].covered / runtime[metric].total : null;
  }
  return runtimes;
}
export function compare(before, after, commonHead) {
  const common = new Map(commonHead?.files.map(file => [file.file, file]));
  const retainedBranches = [];
  if (before.identityVersion !== after.identityVersion || before.tool !== after.tool || before.version !== after.version || JSON.stringify(before.runtimeVersions) !== JSON.stringify(after.runtimeVersions) || before.nodeVersion !== after.nodeVersion) throw Error('Coverage tool mismatch');
  const failures = [];
  const changed = [];
  const obligations = [];
  const oldFiles = new Map(before.files.map(file => [file.file, file]));
  for (const file of after.files) {
    const previous = oldFiles.get(file.file);
    const candidate = common.get(file.file);
    const observed = new Set(candidate?.source === file.source ? candidate.branches.filter(branch => branch.hits > 0).map(branch => branch.key) : []);
    const previousLines = previous?.source.split('\n') || [];
    const correspondence = lineCorrespondence(previous, file);
    if (critical.has(file.file)) for (const decision of file.unmeasuredDecisions) {
      if (!previous?.decisions.includes(decision)) failures.push({file: file.file, metric: 'branches', decision, reason: 'new or changed critical default has no independent branch evidence'});
    }
    for (const metric of ['lines', 'functions', 'branches']) {
      const prior = new Map((previous?.[metric] || []).map(item => [item.key, item]));
      const current = new Set(file[metric].map(item => item.key));
      for (const item of previous?.[metric] || []) {
        if (metric === 'lines' && item.tokenKeys && item.tokenKeys.every(key => correspondence.current.has(key))) continue;
        if (item.hits === 0 || current.has(item.key) || (item.context && !file.decisions.includes(item.context))) continue;
        if (metric === 'branches' && previous.source === file.source && coveredRangePartition(file.source, item, file.branches, previous.branches)) {
          retainedBranches.push({file: file.file, line: item.line, key: item.key, reason: 'specific candidate V8 ranges cover the missing range'});
          continue;
        }
        // Additional tests can split or coalesce V8 ranges. Keep exact positive candidate evidence.
        if (metric === 'branches' && observed.has(item.key)) {
          retainedBranches.push({file: file.file, line: item.line, key: item.key});
          continue;
        }
        if (metric === 'branches' && item.syntax && !canonical(file.source).includes(item.syntax.slice(1, -1))) continue;
        const sourceAnchor = item.anchor || previousLines[item.line - 1].trim();
        if (sourceAnchor && file.source.includes(sourceAnchor)) failures.push({file: file.file, metric, line: item.line, reason: 'previously covered obligation disappeared from coverage'});
      }
      for (const item of file[metric]) {
        if (!prior.has(item.key) && (metric !== 'lines' || !item.tokenKeys || item.tokenKeys.some(key => !correspondence.prior.has(key)))) obligations.push({file: file.file, metric, line: item.line, hits: item.hits, key: item.key, sourceChanged: previous?.source !== file.source});
        if ((prior.get(item.key)?.hits > 0 || (metric === 'lines' && item.tokenKeys?.some(key => correspondence.prior.get(key)?.hits > 0))) && item.hits === 0) {
          if (metric === 'branches' && previous.source === file.source && coveredRangePartition(file.source, prior.get(item.key), file.branches, previous.branches)) retainedBranches.push({file: file.file, line: item.line, key: item.key, reason: 'specific candidate V8 ranges preserve the previously covered tokens'});
          else failures.push({file: file.file, metric, line: item.line, reason: 'previously covered obligation regressed'});
        }
        if (metric === 'branches' && critical.has(file.file) && !prior.has(item.key) && item.hits === 0 && (!previous || (item.context && !previous.decisions.includes(item.context)) || !previous.source.includes(item.anchor))) failures.push({file: file.file, metric, line: item.line, reason: 'new or changed critical branch uncovered'});
      }
      if (metric !== 'lines') continue;
      const added = file.lines.filter(item => !prior.has(item.key) && (!item.tokenKeys || item.tokenKeys.some(key => !correspondence.prior.has(key))));
      if (!added.length) continue;
      const covered = added.filter(item => item.hits > 0).length;
      const percent = covered / added.length * 100;
      changed.push({file: file.file, covered, total: added.length, percent});
      if (percent < 95) failures.push({file: file.file, metric: 'lines', reason: 'changed c8-line coverage below 95%', covered, total: added.length});
    }
  }
  return {policy: {changedLines: 95, changedCriticalBranches: 100, regression: 'individual source identities; improvements never offset a regression'}, changed, obligations, failures, retainedBranches};
}
