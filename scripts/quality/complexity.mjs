import {createHash} from 'node:crypto';
import {ESLint} from 'eslint';
import sonarjs from 'eslint-plugin-sonarjs';
import {execFileSync} from 'node:child_process';
import {readFileSync, existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {limits} from '../../config/quality/complexity.js';

const fnTypes = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const options = {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024};
const git = (...args) => execFileSync('git', args, options);
const inScope = file => /^(web|shared|cloudflare|extension)\/.*\.[cm]?js$/.test(file) && !/(\/vendor\/|\.min\.js$)/.test(file);

// Names and lexical owners survive line movement and changes inside a function.
function label(node) {
  if (node.id?.name) return node.id.name;
  const p = node.parent;
  if (p.type === 'VariableDeclarator') return p.id.name || 'destructured';
  if (p.key) return p.key.name || String(p.key.value);
  if (p.type === 'CallExpression') return 'callback:' + p.arguments.indexOf(node);
  return node.type;
}
export async function scanSource(source, file = 'shared/fixture.js') {
  source = source.replaceAll('\r\n', '\n');
  const functions = [{stem: '<module>', identity: '<module>', text: source, start: 1, column: 0, end: source.split('\n').length, endColumn: Infinity}];
  const collect = {meta: {schema: []}, create(context) {
    return {'FunctionDeclaration, FunctionExpression, ArrowFunctionExpression'(node) {
      const owners = context.sourceCode.getAncestors(node).filter(n => fnTypes.has(n.type) || /Class(Declaration|Expression)/.test(n.type)).map(label);
      const stem = [...owners, label(node)].join('/');
      const ordinal = functions.filter(f => f.stem === stem).length;
      functions.push({stem, identity: stem + '#' + ordinal, text: context.sourceCode.getText(node), start: (node.parent.key ? node.parent : node).loc.start.line, column: (node.parent.key ? node.parent : node).loc.start.column + 1, end: node.loc.end.line, endColumn: node.loc.end.column + 1});
    }};
  }};
  const eslint = new ESLint({overrideConfigFile: true, overrideConfig: [{
    files: ['**/*.{js,mjs,cjs}'], linterOptions: {noInlineConfig: true},
    plugins: {sonarjs, measured: {rules: {collect}}},
    rules: {'measured/collect': 'error', complexity: ['error', 0], 'max-depth': ['error', 0], 'max-params': ['error', 0], 'sonarjs/cognitive-complexity': ['error', 0]},
  }]});
  const [result] = await eslint.lintText(source, {filePath: file});
  for (const [index, fn] of functions.entries()) {
    if (functions.filter(other => other.stem === fn.stem).length > 1) {
      const occurrence = functions.slice(0, index).filter(other => other.stem === fn.stem && other.text === fn.text).length;
      fn.identity = fn.stem + ':' + createHash('sha256').update(fn.text).digest('hex') + '#' + occurrence;
    }
  }
  const findings = new Map();
  for (const message of result.messages) {
    if (message.fatal || !message.ruleId) throw new Error(file + ': scanner error: ' + message.message);
    const owner = functions.filter(f => (f.start < message.line || (f.start === message.line && f.column <= message.column)) && (f.end > message.line || (f.end === message.line && f.endColumn >= message.column))).sort((a,b) => b.start - a.start || b.column - a.column || a.end - b.end)[0];
    if (!owner) throw new Error('Unmatched complexity finding: ' + message.message);
    const patterns = {complexity: /complexity of (\d+)/, 'max-depth': /\((\d+)\)/, 'max-params': /has too many parameters \((\d+)\)/, 'sonarjs/cognitive-complexity': /from (\d+)/};
    const match = message.message.match(patterns[message.ruleId]);
    if (!match) throw new Error('Unknown scanner diagnostic: ' + message.message);
    const key = JSON.stringify([file, owner.identity, message.ruleId]);
    const value = Number(match[1]);
    if (!findings.has(key) || findings.get(key).value < value) findings.set(key, {key, rule: message.ruleId, value, file, function: owner.identity});
  }
  return [...findings.values()];
}
export function compare(before, after) {
  const prior = new Map(before.map(f => [f.key, f.value]));
  return after.filter(f => f.value > Math.max(limits[f.rule], prior.get(f.key) || 0));
}
export async function run(base = 'HEAD') {
  const started = Date.now();
  base = git('rev-parse', '--verify', base + '^{commit}').trim();
  const oldFiles = git('ls-tree', '-rz', '--name-only', base).split('\0').filter(inScope);
  const files = [...new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0'))].filter(inScope).filter(existsSync);
  const before = [], after = [];
  for (const file of oldFiles) before.push(...await scanSource(git('show', base + ':' + file), file));
  for (const file of files) after.push(...await scanSource(readFileSync(file, 'utf8'), file));
  const failures = compare(before, after);
  const resolved = compare(after, before);
  console.log(JSON.stringify({tool: 'complexity', base, limits, durationMs: Date.now() - started, scope: 'web/shared/cloudflare/extension JavaScript excluding vendor and minified', files: files.length, new: failures, existing: after.filter(f => f.value > limits[f.rule] && !failures.includes(f)), resolved}, null, 2));
  return failures.length ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await run(process.argv[2]); }
  catch (error) { console.error('Complexity scanner failed: ' + error.message); process.exitCode = 2; }
}
