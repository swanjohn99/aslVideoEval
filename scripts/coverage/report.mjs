import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {resolve, relative} from 'node:path';
import {critical, exclusions} from './scope.mjs';
import {classifiedLines} from './browser-only.mjs';
import {refactorComparison} from './refactor.mjs';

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
function parseScopes(file, source) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (parsed.parseDiagnostics.length) throw Error('Invalid coverage source: ' + file + ': ' + ts.flattenDiagnosticMessageText(parsed.parseDiagnostics[0].messageText, ' '));
  const sourceLines = source.split('\n');
  const scopes = [];
  const ownerName = node => ts.isFunctionLike(node)
    ? (node.name?.getText(parsed) || node.parent?.name?.getText(parsed) || '<anonymous>')
    : (node.name?.getText(parsed) || '<class>');
  const scopeOwners = node => {
    const owners = [];
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) owners.unshift(ownerName(parent));
    }
    return owners;
  };
  function collectScopes(node) {
    if (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      scopes.push({start: node.getStart(parsed), end: node.getEnd(), name: [...scopeOwners(node), ownerName(node)].join('/')});
    }
    ts.forEachChild(node, collectScopes);
  }
  collectScopes(parsed);
  const lineOwner = line => {
    const raw = sourceLines[line - 1] || '';
    const indent = raw.search(/\S/);
    const offset = parsed.getPositionOfLineAndCharacter(line - 1, indent < 0 ? 0 : indent);
    return scopes
      .filter(scope => scope.start <= offset && offset < scope.end)
      .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0]?.name || '';
  };
  return {parsed, sourceLines, scopeOwners, lineOwner};
}
function sourceLineCounts(file, source) {
  const {parsed, sourceLines, lineOwner} = parseScopes(file, source);
  const active = new Set();
  function mark(node) {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(parsed);
    if (children.length) {
      for (const child of children) mark(child);
      return;
    }
    const start = node.getStart(parsed);
    if (start < node.end) {
      const first = parsed.getLineAndCharacterOfPosition(start).line + 1;
      const last = parsed.getLineAndCharacterOfPosition(node.end - 1).line + 1;
      for (let line = first; line <= last; line++) active.add(line);
    }
  }
  mark(parsed);
  const counts = new Map();
  for (const line of active) {
    const text = lineOwner(line) + ':' + sourceLines[line - 1].trim();
    counts.set(text, (counts.get(text) || 0) + 1);
  }
  return counts;
}
function countByText(items) {
  const counts = new Map();
  for (const item of items) counts.set(item.text, (counts.get(item.text) || 0) + 1);
  return counts;
}
function decisionContext(file, source) {
  const printer = ts.createPrinter({removeComments: true, newLine: ts.NewLineKind.LineFeed});
  const {parsed, scopeOwners, lineOwner} = parseScopes(file, source);
  const decisions = [];
  function visit(node) {
    let expression;
    if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node) || ts.isSwitchStatement(node) || ts.isCaseClause(node)) expression = node.expression || node.condition;
    if (ts.isConditionalExpression(node)) expression = node.condition;
    if (ts.isBinaryExpression(node) && ['&&', '||', '??'].includes(node.operatorToken.getText(parsed))) expression = node;
    const owners = scopeOwners(node);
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
  return {context, lineOwner, decisions: decisions.map(node => node.text), parameters: decisions.filter(node => node.kind === ts.SyntaxKind.Parameter).map(node => node.text)};
}
export function normalize(root, entries, raw, metadata = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Missing or invalid Istanbul report');
  const byPath = new Map(Object.entries(raw).map(([file, data]) => [relative(root, resolve(file)).replaceAll('\\', '/'), data]));
  const files = entries.map(({file, runtime, source}) => {
    const sourceLines = source.split('\n');
    const {context, lineOwner, decisions, parameters} = decisionContext(file, source);
    const data = byPath.get(file);
    if (!data || !data.statementMap || !data.fnMap || !data.branchMap || !data.s || !data.f || !data.b) throw Error('Missing or invalid coverage module: ' + file);
    const lineCounts = new Map();
    for (const [id, loc] of Object.entries(data.statementMap)) {
      const hits = count(data.s[id], file + ' statement ' + id);
      anchor(sourceLines, loc);
      for (let line = loc.start.line; line <= loc.end.line; line++) lineCounts.set(line, Math.max(lineCounts.get(line) || 0, hits));
    }
    const lines = occurrences([...lineCounts].map(([line, hits]) => {
      const owner = lineOwner(line);
      const anchorText = sourceLines[line - 1].trim();
      return {line, hits, owner, anchor: anchorText, text: owner + ':' + anchorText};
    }));
    const functions = occurrences(Object.entries(data.fnMap).map(([id, fn]) => ({line: fn.loc.start.line, loc: fn.loc, kind: fn.name, text: fn.name + ':' + anchor(sourceLines, fn.loc).split('\n')[0], hits: count(data.f[id], file + ' function ' + id)})));
    const branches = occurrences(Object.entries(data.branchMap).flatMap(([id, branch]) => {
      const hits = data.b[id];
      if (!Array.isArray(hits) || hits.length !== branch.locations?.length) throw Error('Invalid branch counts: ' + file);
      return branch.locations.map((loc, i) => ({line: loc.start.line, loc, kind: branch.type + ':' + i, context: context(loc), anchor: anchor(sourceLines, loc).split('\n')[0], text: context(loc) + ':' + branch.type + ':' + anchor(sourceLines, branch.loc).split('\n')[0] + ':' + i + ':' + anchor(sourceLines, loc).split('\n')[0], hits: count(hits[i], file + ' branch ' + id)}));
    }));
    const unmeasuredDecisions = parameters.filter(key => !branches.some(branch => branch.context === key));
    const coverage = Object.fromEntries(Object.entries({lines, functions, branches}).map(([name, items]) => {
      const covered = items.filter(item => item.hits > 0).length;
      return [name, {covered, total: items.length, percent: items.length ? 100 * covered / items.length : null}];
    }));
    return {file, runtime, source, decisions, unmeasuredDecisions, lines, functions, branches, coverage, all: data.all === true};
  });
  return {schema: 1, tool: 'c8/V8', measurement: 'Node V8 imports, not native browser/Worker execution', exclusions, ...metadata, files};
}
export function readReport(path, expectedInventory) {
  let report;
  try { report = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { throw Error('Required coverage report unavailable: ' + path + ': ' + error.message, {cause: error}); }
  if (report.schema !== 1 || report.tool !== 'c8/V8' || typeof report.version !== 'string' || !Array.isArray(report.files) || !report.files.length || !report.collection?.rawFiles || !report.collection?.executedModules) throw Error('Invalid or empty required coverage report: ' + path);
  const paths = new Set();
  for (const file of report.files) {
    if (paths.has(file.file)) throw Error('Duplicate coverage module: ' + file.file);
    paths.add(file.file);
    if (typeof file.source !== 'string' || !Array.isArray(file.decisions) || !Array.isArray(file.unmeasuredDecisions)) throw Error('Missing source decision inventory: ' + file.file);
    if (file.source.trim() && !file.lines?.length) throw Error('Missing module line evidence: ' + file.file);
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
    const runtime = runtimes[file.runtime] ||= {modules: 0, unloaded: 0, nativeRuntime: 'unmeasured', unmeasuredDecisions: 0, lines: {covered: 0, total: 0}, functions: {covered: 0, total: 0}, branches: {covered: 0, total: 0}};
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
function branchStillCovered(previous, previousLines, file, item) {
  let matching = [];
  if (item.context) {
    matching = file.branches.filter(branch => branch.context === item.context);
  } else if (previous.source === file.source) {
    matching = file.branches.filter(branch => branch.line === item.line);
  } else {
    const sourceLine = previousLines[item.line - 1]?.trim();
    if (sourceLine) {
      const currentLines = file.source.split('\n');
      matching = file.branches.filter(branch => branch.anchor === item.anchor && currentLines[branch.line - 1]?.trim() === sourceLine);
    }
  }
  return matching.length > 0 && matching.every(branch => branch.hits > 0);
}
function sourceLinePresent(previousLines, file, item) {
  const sourceAnchor = item.anchor || previousLines[item.line - 1]?.trim();
  const sourceLine = previousLines[item.line - 1]?.trim();
  if (!sourceAnchor || !file.source.includes(sourceAnchor)) return false;
  return !sourceLine || file.source.includes(sourceLine);
}
export function compare(before, after, commonHead, classifications = []) {
  const browserLines = classifiedLines(classifications, after);
  const browserOnly = [];
  if (commonHead) classifiedLines(classifications, commonHead);
  const common = new Map(commonHead?.files.map(file => [file.file, file]));
  const retainedBranches = [];
  if (before.tool !== after.tool || before.version !== after.version) throw Error('Coverage tool mismatch');
  const failures = [];
  const changed = [];
  const oldFiles = new Map(before.files.map(file => [file.file, file]));
  for (const file of after.files) {
    const previous = oldFiles.get(file.file);
    const refactored = refactorComparison(previous, file, critical.has(file.file));
    if (refactored) {
      failures.push(...refactored);
      continue;
    }
    const candidate = common.get(file.file);
    const observed = new Set(candidate?.source === file.source ? candidate.branches.filter(branch => branch.hits > 0).map(branch => branch.key) : []);
    const previousLines = previous?.source.split('\n') || [];
    let prevSrcCounts, currSrcCounts, priorLineCounts, currentLineCounts;
    if (critical.has(file.file)) for (const decision of file.unmeasuredDecisions) {
      if (!previous?.decisions.includes(decision)) failures.push({file: file.file, metric: 'branches', decision, reason: 'new or changed critical default has no independent branch evidence'});
    }
    for (const metric of ['lines', 'functions', 'branches']) {
      const prior = new Map((previous?.[metric] || []).map(item => [item.key, item]));
      const current = new Set(file[metric].map(item => item.key));
      for (const item of previous?.[metric] || []) {
        if (item.hits === 0 || current.has(item.key) || (item.context && !file.decisions.includes(item.context))) continue;
        // Additional tests can split or coalesce V8 ranges. Keep exact positive candidate evidence.
        if (metric === 'branches' && observed.has(item.key)) {
          retainedBranches.push({file: file.file, line: item.line, key: item.key});
          continue;
        }
        if (metric === 'lines' && typeof item.owner === 'string') {
          if (!item.anchor) continue;
          prevSrcCounts ??= sourceLineCounts(file.file, previous.source);
          if (!prevSrcCounts.has(item.text)) continue;
          currSrcCounts ??= sourceLineCounts(file.file, file.source);
          priorLineCounts ??= countByText(previous.lines);
          currentLineCounts ??= countByText(file.lines);
          const deleted = Math.max(0, (prevSrcCounts.get(item.text) || 0) - (currSrcCounts.get(item.text) || 0));
          const expected = (priorLineCounts.get(item.text) || 0) - deleted;
          if ((currentLineCounts.get(item.text) || 0) < expected) {
            failures.push({file: file.file, metric, line: item.line, reason: 'previously covered obligation disappeared from coverage'});
          }
          continue;
        }
        if (metric === 'branches' && branchStillCovered(previous, previousLines, file, item)) {
          retainedBranches.push({file: file.file, line: item.line, key: item.key});
          continue;
        }
        if (sourceLinePresent(previousLines, file, item)) failures.push({file: file.file, metric, line: item.line, reason: 'previously covered obligation disappeared from coverage'});
      }
      for (const item of file[metric]) {
        if (prior.get(item.key)?.hits > 0 && item.hits === 0) failures.push({file: file.file, metric, line: item.line, reason: 'previously covered obligation regressed'});
        if (metric === 'branches' && critical.has(file.file) && !prior.has(item.key) && item.hits === 0 && (!previous || (item.context && !previous.decisions.includes(item.context)) || !previous.source.includes(item.anchor))) failures.push({file: file.file, metric, line: item.line, reason: 'new or changed critical branch uncovered'});
      }
      if (metric !== 'lines') continue;
      const newLines = file.lines.filter(item => !prior.has(item.key));
      const classified = newLines.filter(item => browserLines.get(file.file)?.has(item.line));
      if (classified.length) browserOnly.push({file: file.file, lines: classified.map(item => item.line)});
      const added = newLines.filter(item => !browserLines.get(file.file)?.has(item.line));
      if (!added.length) continue;
      const covered = added.filter(item => item.hits > 0).length;
      const percent = covered / added.length * 100;
      changed.push({file: file.file, covered, total: added.length, percent});
      if (percent < 95) failures.push({file: file.file, metric: 'lines', reason: 'changed c8-line coverage below 95%', covered, total: added.length});
    }
  }
  return {policy: {changedLines: 95, changedCriticalBranches: 100, regression: 'individual source identities; improvements never offset a regression'}, changed, failures, retainedBranches, browserOnly};
}

