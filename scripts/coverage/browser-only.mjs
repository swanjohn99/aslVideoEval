import {createHash} from 'node:crypto';
import {readFileSync, realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {critical, eligible} from './scope.mjs';

export const classificationPath = 'scripts/coverage/browser-only.json';

export function sourceHash(source) {
  return createHash('sha256').update(source).digest('hex');
}

function validTestPath(file) {
  return typeof file === 'string' && /^tests\/(?:[\w-]+\/)*[\w-]+\.test\.[cm]?js$/.test(file);
}

export function validateClassifications(entries, root, {originalOverlay = false} = {}) {
  if (!Array.isArray(entries)) throw Error('Browser-only classifications must be an array');
  const seen = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry.file !== 'string' || !eligible(entry.file) ||
        !/^(web|extension|slide-recorder\/src)\//.test(entry.file) || critical.has(entry.file) ||
        !/^[\w./-]+$/.test(entry.file) ||
        entry.file.split('/').some(part => !part || part === '..' || part === '.') || seen.has(entry.file)) {
      throw Error('Invalid, duplicate or critical browser-only source: ' + entry?.file);
    }
    seen.add(entry.file);
    let maxLine = Infinity;
    if (originalOverlay) {
      if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
        throw Error('Invalid browser-only classification hash: ' + entry.file);
      }
    } else {
      const sourcePath = resolve(root, entry.file);
      if (realpathSync(sourcePath) !== sourcePath || !statSync(sourcePath).isFile()) throw Error('Invalid browser-only source path: ' + entry.file);
      const source = readFileSync(sourcePath, 'utf8');
      if (entry.sha256 !== sourceHash(source)) throw Error('Stale browser-only classification: ' + entry.file);
      maxLine = source.split('\n').length;
    }
    if (typeof entry.reason !== 'string' || !entry.reason.trim() || !Array.isArray(entry.lines) ||
        !entry.lines.length || new Set(entry.lines).size !== entry.lines.length ||
        entry.lines.some(line => !Number.isInteger(line) || line < 1 || line > maxLine) ||
        !Array.isArray(entry.tests) || !entry.tests.length) throw Error('Incomplete browser-only classification: ' + entry.file);
    const mapped = new Set();
    for (const proof of entry.tests) {
      if (!proof || !validTestPath(proof.file) || typeof proof.name !== 'string' || !proof.name.trim() ||
          /[\r\n]/.test(proof.name) || typeof proof.behavior !== 'string' || !proof.behavior.trim()) {
        throw Error('Invalid browser behavior mapping: ' + entry.file);
      }
      const path = resolve(root, proof.file);
      if (realpathSync(path) !== path || !statSync(path).isFile()) throw Error('Invalid browser test path: ' + proof.file);
      const key = JSON.stringify([proof.file, proof.name]);
      if (mapped.has(key)) throw Error('Duplicate browser behavior mapping: ' + key);
      mapped.add(key);
    }
  }
  return entries;
}

export function readClassifications(root, options) {
  return validateClassifications(JSON.parse(readFileSync(resolve(root, classificationPath), 'utf8')), root, options);
}

export function classifiedLines(entries, report) {
  const result = new Map();
  const files = new Map(report.files.map(file => [file.file, file]));
  for (const entry of entries) {
    const file = files.get(entry.file);
    if (!file || critical.has(entry.file) || sourceHash(file.source) !== entry.sha256) throw Error('Missing, critical or stale classified coverage module: ' + entry.file);
    const lines = new Map(file.lines.map(line => [line.line, line]));
    for (const line of entry.lines) {
      if (lines.get(line)?.hits !== 0) throw Error('Browser-only line is measured or missing: ' + entry.file + ':' + line);
    }
    result.set(entry.file, new Set(entry.lines));
  }
  return result;
}
