import {spawnSync} from 'node:child_process';
import {resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readClassifications} from './browser-only.mjs';
import {parseTestResults} from './run.mjs';

export function verifyBehaviorResults(output, names) {
  parseTestResults(output);
  const passed = [...output.matchAll(/^\s*ok \d+ - (.+)$/gm)].map(match => match[1].trim());
  for (const name of names) {
    if (passed.filter(value => value === name).length !== 1) throw Error('Missing or ambiguous passing browser behavior: ' + name);
  }
}

export function runBrowserBehaviors(root, options = {}) {
  const entries = readClassifications(root, options);
  const files = new Map();
  for (const entry of entries) for (const proof of entry.tests) {
    if (!files.has(proof.file)) files.set(proof.file, new Set());
    files.get(proof.file).add(proof.name);
  }
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  for (const [file, names] of files) {
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], {
      cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env
    });
    console.log(result.stdout || '');
    if (result.stderr) console.error(result.stderr);
    if (result.error || result.status !== 0) throw Error('Mapped browser test failed: ' + file);
    verifyBehaviorResults(result.stdout, names);
    console.log('Verified browser mappings: ' + file + ' ' + JSON.stringify([...names]));
  }
  console.log('Browser-only classifications: ' + entries.length + '; mapped test files executed: ' + files.size);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--original-overlay')) {
    throw Error('Usage: browser-behaviors.mjs [--original-overlay]');
  }
  runBrowserBehaviors(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), {
    originalOverlay: args[0] === '--original-overlay'
  });
}
