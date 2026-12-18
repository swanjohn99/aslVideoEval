import ts from 'typescript';

// Compare parsed syntax, not raw text or a trivia-stripping regex. The AST
// shape preserves ASI-sensitive constructs and literal contents. The token
// walk is adapted from #459; no browser collection or inferred hits.
const delimiters = new Set([
  ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.OpenParenToken, ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.OpenBracketToken, ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.SemicolonToken, ts.SyntaxKind.CommaToken,
]);

function syntax(file, source) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (parsed.parseDiagnostics.length) return null;
  const statements = parsed.statements.map(statement => {
    const tokens = [];
    function walk(node) {
      const children = [...node.getChildren(parsed)];
      // The parsed list shape (including omitted array elements) distinguishes
      // a trailing comma from an executable or structural change.
      if (node.kind === ts.SyntaxKind.SyntaxList &&
          children.at(-1)?.kind === ts.SyntaxKind.CommaToken) children.pop();
      if (children.length) {
        const shape = children.map(walk).filter(item => item !== null);
        return [node.kind, shape];
      }
      // Only optional trailing statement semicolons are ignored. Keep for-loop
      // separators, empty statements and all other structural punctuation.
      if (node.kind === ts.SyntaxKind.SemicolonToken && ts.isStatement(node.parent) &&
          !ts.isEmptyStatement(node.parent) && node.end === node.parent.end) return null;
      const text = node.getText(parsed);
      if (!text) return [node.kind];
      if (!delimiters.has(node.kind)) {
        const start = node.getStart(parsed);
        tokens.push({start, end: node.end});
      }
      return [node.kind, text];
    }
    return {key: JSON.stringify(walk(statement)), tokens};
  });
  return {parsed, statements};
}

function uniqueOrder(before, after) {
  if (before.length !== after.length) return null;
  // Identical ordered syntax has an exact positional correspondence.
  if (before.every((item, i) => item.key === after[i].key)) return before.map((_, i) => i);
  const indices = new Map(after.map((item, i) => [item.key, i]));
  if (indices.size !== after.length || new Set(before.map(item => item.key)).size !== before.length) return null;
  const order = before.map(item => indices.get(item.key));
  return order.every(i => i !== undefined) ? order : null;
}

function evidence(parsed, statements, identities) {
  const tokens = statements.flatMap((item, i) => item.tokens.map((token, j) => ({
    ...token, key: identities[i] + ':' + j,
  })));
  const lines = new Map();
  for (const token of tokens) {
    const first = parsed.getLineAndCharacterOfPosition(token.start).line + 1;
    const last = parsed.getLineAndCharacterOfPosition(token.end - 1).line + 1;
    for (let line = first; line <= last; line++) {
      if (!lines.has(line)) lines.set(line, []);
      lines.get(line).push(token.key);
    }
  }
  const offset = point => parsed.getPositionOfLineAndCharacter(point.line - 1, 0) + point.column;
  const range = loc => {
    if (!loc) return null;
    const start = offset(loc.start), end = offset(loc.end);
    return tokens.filter(token => start < token.end && end > token.start).map(token => token.key).sort();
  };
  return {lines, range};
}

function tokenHits(file, evidence) {
  const hits = new Map();
  for (const item of file.lines) for (const key of evidence.lines.get(item.line) || []) {
    // For a multiline literal, require every measured physical line.
    hits.set(key, Math.min(hits.get(key) ?? Infinity, item.hits));
  }
  return hits;
}

function ranges(file, evidence, metric) {
  const items = new Map();
  for (const item of file[metric]) {
    const tokens = evidence.range(item.loc);
    if (!tokens) return null;
    // A delimiter-only V8 continuation range cannot lose executable tokens.
    if (!tokens.length && metric === 'branches' && !item.context) continue;
    const key = JSON.stringify([item.kind, tokens]);
    const list = items.get(key) || [];
    list.push(item);
    items.set(key, list);
  }
  return items;
}

export function refactorComparison(previous, file, isCritical) {
  if (!previous || previous.source === file.source) return null;
  const base = syntax(file.file, previous.source), head = syntax(file.file, file.source);
  if (!base || !head) return null;
  const order = uniqueOrder(base.statements, head.statements);
  if (!order) {
    const keys = items => items.map(item => item.key).sort();
    if (JSON.stringify(keys(base.statements)) === JSON.stringify(keys(head.statements))) {
      return [{file: file.file, metric: 'lines', reason: 'ambiguous source movement: repeated statements have multiple possible correspondences'}];
    }
    return null;
  }
  const identities = order.map((_, i) => i);
  const headIdentities = [];
  order.forEach((index, i) => { headIdentities[index] = i; });
  const prior = evidence(base.parsed, base.statements, identities);
  const current = evidence(head.parsed, head.statements, headIdentities);
  const failures = [];
  const report = (metric, line, reason) => failures.push({file: file.file, metric, line, reason});
  const oldHits = tokenHits(previous, prior), newHits = tokenHits(file, current);
  for (const [line, keys] of prior.lines) {
    if (keys.some(key => oldHits.get(key) > 0 && !(newHits.get(key) > 0))) {
      report('lines', line, 'previously covered executable token regressed across formatting');
    }
  }
  for (const metric of ['functions', 'branches']) {
    const oldRanges = ranges(previous, prior, metric), newRanges = ranges(file, current, metric);
    if (!oldRanges || !newRanges) return null;
    for (const [key, items] of oldRanges) {
      if (!items.some(item => item.hits > 0)) continue;
      const candidates = newRanges.get(key);
      if (!candidates || candidates.length !== items.length ||
          candidates.some(item => item.hits === 0) && (items.length > 1 || items[0].hits > 0)) {
        report(metric, items[0].line, 'previously covered obligation regressed or correspondence is ambiguous across formatting');
      }
    }
    if (metric === 'branches' && isCritical) for (const [key, items] of newRanges) {
      if (!oldRanges.has(key) && items.some(item => item.hits === 0)) {
        report(metric, items[0].line, 'new or changed critical branch uncovered');
      }
    }
  }
  return failures;
}
