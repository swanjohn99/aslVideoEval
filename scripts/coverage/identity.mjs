import ts from 'typescript';
import {createHash} from 'node:crypto';

export function canonical(source) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
  const tokens = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) tokens.push([kind, scanner.getTokenText()]);
  return JSON.stringify(tokens);
}
function owner(node, parsed) {
  const names = [];
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isIfStatement(current)) names.unshift('if:' + canonical(current.expression.getText(parsed)) + ':' + (node.getStart(parsed) < (current.elseStatement?.getStart(parsed) ?? Infinity) ? 'then' : 'else'));
    if (ts.isCatchClause(current)) names.unshift('catch');
    if (ts.isCaseClause(current)) names.unshift('case:' + canonical(current.expression.getText(parsed)));
    if (ts.isDefaultClause(current)) names.unshift('default');
    if (ts.isFunctionLike(current) || ts.isClassLike(current)) names.unshift(current.name?.getText(parsed) || current.parent?.name?.getText(parsed) || '<anonymous>');
  }
  return names.join('/');
}
// Physical lines remain the changed-line denominator. Token correspondences
// only match unchanged executable syntax across formatting and unique moves.
export function executableLines(file, source, lineCounts, ranges) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const sourceLines = source.split('\n');
  const position = point => parsed.getPositionOfLineAndCharacter(point.line - 1, point.column);
  const spans = ranges?.map(item => ({start: position(item.loc.start), end: position(item.loc.end), hits: item.hits}));
  const preciseHits = new Map();
  const ignored = new Set([ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.CloseBraceToken, ts.SyntaxKind.SemicolonToken, ts.SyntaxKind.TryKeyword, ts.SyntaxKind.CatchKeyword, ts.SyntaxKind.FinallyKeyword, ts.SyntaxKind.ElseKeyword, ts.SyntaxKind.EndOfFileToken]);
  const nodes = new Map();
  function visit(node) {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) || (ts.isExportDeclaration(node) && node.isTypeOnly)) return;
    const children = node.getChildren(parsed);
    if (children.length) {for (const child of children) visit(child); return;}
    if (ignored.has(node.kind) || !node.getText(parsed).trim()) return;
    let statement = node.parent;
    while (statement.parent && !ts.isStatement(statement) && !ts.isFunctionLike(statement) && !ts.isCaseClause(statement) && !ts.isDefaultClause(statement)) statement = statement.parent;
    if (!nodes.has(statement)) nodes.set(statement, []);
    nodes.get(statement).push(node);
  }
  visit(parsed);
  const descriptors = [...nodes].map(([statement, tokens]) => ({statement, tokens, stem: JSON.stringify([owner(statement, parsed), statement.kind, tokens.map(token => [token.kind, token.getText(parsed)])])}));
  const totals = new Map();
  for (const item of descriptors) totals.set(item.stem, (totals.get(item.stem) || 0) + 1);
  const occurrences = new Map();
  const lines = new Map();
  for (const {statement, tokens, stem: descriptor} of descriptors) {
    let context = statement;
    while (context.parent && !ts.isFunctionLike(context)) context = context.parent;
    const salt = totals.get(descriptor) > 1 ? canonical(context.getText(parsed)) : '';
    const stem = createHash('sha256').update(descriptor + salt).digest('hex');
    const ordinal = occurrences.get(stem) || 0;
    occurrences.set(stem, ordinal + 1);
    tokens.forEach((token, index) => {
      const line = parsed.getLineAndCharacterOfPosition(token.getStart(parsed)).line + 1;
      if (!lineCounts.has(line)) return;
      if (!lines.has(line)) lines.set(line, []);
      lines.get(line).push(JSON.stringify([stem, ordinal, index]));
      if (spans) {
        const matches = spans.filter(span => span.start <= token.getStart(parsed) && span.end >= token.end).sort((a,b) => (a.end - a.start) - (b.end - b.start));
        const width = matches.length ? matches[0].end - matches[0].start : -1;
        const hits = Math.max(0, ...matches.filter(span => span.end - span.start === width).map(span => span.hits));
        preciseHits.set(line, Math.max(preciseHits.get(line) || 0, hits));
      }
    });
  }
  return [...lines].sort(([a], [b]) => a - b).map(([line, tokenKeys]) => ({line, hits: spans ? preciseHits.get(line) || 0 : lineCounts.get(line), text: sourceLines[line - 1].trim(), tokenKeys, key: JSON.stringify(tokenKeys)}));
}
export function lineCorrespondence(previous, file) {
  const prior = new Map();
  for (const line of previous?.lines || []) for (const token of line.tokenKeys || []) prior.set(token, line);
  const current = new Map();
  for (const line of file.lines) for (const token of line.tokenKeys || []) current.set(token, line);
  return {prior, current};
}

export function locationIdentity(file, source) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const nodes = [];
  function visit(node) {nodes.push(node); ts.forEachChild(node, visit);}
  visit(parsed);
  const offset = loc => parsed.getPositionOfLineAndCharacter(loc.start.line - 1, loc.start.column);
  return loc => {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
    scanner.setTextPos(offset(loc));
    scanner.scan();
    const position = scanner.getTokenPos();
    const node = nodes.filter(node => node.getStart(parsed) <= position && node.getEnd() > position && (ts.isFunctionLike(node) || (ts.isStatement(node) && !ts.isBlock(node)))).sort((a, b) => (a.end - a.pos) - (b.end - b.pos))[0];
    if (!node) return canonical(source.slice(position, parsed.getPositionOfLineAndCharacter(loc.end.line - 1, loc.end.column)));
    let end = node.getEnd();
    if (ts.isFunctionLike(node) && node.body) end = node.body.getStart(parsed);
    else if (ts.isIfStatement(node)) end = node.thenStatement.getStart(parsed);
    else if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node)) end = node.statement.getStart(parsed);
    else if (ts.isSwitchStatement(node)) end = node.caseBlock.getStart(parsed);
    return owner(node, parsed) + ':' + canonical(source.slice(node.getStart(parsed), end));
  };
}

export function rangeIdentity(file, source) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const functions = [];
  function visit(node) {if (ts.isFunctionLike(node) && node.body) functions.push(node); ts.forEachChild(node, visit);}
  visit(parsed);
  const position = point => parsed.getPositionOfLineAndCharacter(point.line - 1, point.column);
  return loc => {
    const start = position(loc.start), end = position(loc.end);
    if (start === 0 && end >= source.trimEnd().length) return {identity: 'module-entry', scope: '<module>'};
    const containing = functions.filter(node => start >= node.getStart(parsed) && end <= node.end).sort((a,b) => (a.end - a.pos) - (b.end - b.pos))[0];
    const scope = containing ? owner(containing, parsed) + ':' + canonical(source.slice(containing.getStart(parsed), containing.body.getStart(parsed))) : '<module>';
    const fn = functions.find(node => start >= node.getStart(parsed) && start <= node.body.getStart(parsed) && end === node.end);
    if (fn) return {identity: 'function-entry:' + owner(fn, parsed) + ':' + canonical(source.slice(fn.getStart(parsed), fn.body.getStart(parsed))), scope};
    const syntax = canonical(source.slice(start, end));
    return {identity: createHash('sha256').update(syntax).digest('hex'), syntax, scope};
  };
}

// A missing V8 parent range can be replaced by finer explicit ranges. Prove
// that partition using actual candidate ranges, never a containing function's
// hit or an unrelated percentage gain. Explicit narrower zeros block proof.
export function coveredRangePartition(source, obligation, candidates, baseline = null) {
  if (!obligation.loc) return false;
  const parsed = ts.createSourceFile('range.js', source, ts.ScriptTarget.Latest, true);
  const offset = point => parsed.getPositionOfLineAndCharacter(point.line - 1, point.column);
  const start = offset(obligation.loc.start), end = offset(obligation.loc.end);
  const prepare = items => items.filter(item => item.loc).map(item => ({...item, start: offset(item.loc.start), end: offset(item.loc.end)})).filter(item => (item.start >= start && item.end <= end) || (item.precise && obligation.precise && item.scope === obligation.scope));
  const covered = (ranges, from, to) => {
    const channels = ranges.some(item => typeof item.hasNode === 'boolean') ? [['nodeHits','hasNode'],['browserHits','hasBrowser']] : [['hits',null]];
    return channels.some(([count, present]) => {
      const matches = ranges.filter(item => (!present || item[present]) && item.start <= from && item.end >= to).sort((a,b) => (a.end - a.start) - (b.end - b.start));
      if (!matches.length) return false;
      const width = matches[0].end - matches[0].start;
      return matches.some(item => item.end - item.start === width && item[count] > 0);
    });
  };
  const ranges = prepare(candidates), prior = baseline ? prepare(baseline) : null;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source.slice(start, end));
  const ignored = new Set([ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.CloseBraceToken, ts.SyntaxKind.SemicolonToken]);
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (ignored.has(kind)) continue;
    const from = start + scanner.getTokenPos(), to = start + scanner.getTextPos();
    // A broad positive range never overrides its own explicitly zero child.
    // Evaluate each runtime's hierarchy separately before taking their union.
    if (prior && !covered(prior, from, to)) continue;
    if (!covered(ranges, from, to)) return false;
  }
  return true;
}
