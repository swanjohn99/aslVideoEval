import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {candidateData} from '../../scripts/deployment-policy.mjs';
import {
  REQUIRED_MEDIA_FILES,
  OPTIONAL_RETIRED_MEDIA_FILES,
  checkMediaSyntax
} from '../../scripts/check-media-syntax.mjs';

test('deployment policy allows strictly validated browser-only evidence remap while blocking other scripts and package.json', () => {
  assert.equal(candidateData('scripts/coverage/browser-only.json'), true);
  assert.equal(candidateData('scripts/coverage/browser-behaviors.mjs'), false);
  assert.equal(candidateData('scripts/prototype-policy.mjs'), false);
  assert.equal(candidateData('package.json'), false);
});

test('checkMediaSyntax checks required files, skips absent retired files, and fails on missing required or invalid syntax', t => {
  const checkedRepo = checkMediaSyntax(process.cwd());
  assert.ok(checkedRepo.length >= REQUIRED_MEDIA_FILES.length);

  const root = mkdtempSync(join(tmpdir(), 'media-syntax-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  for (const file of REQUIRED_MEDIA_FILES) {
    const abs = join(root, file);
    mkdirSync(dirname(abs), {recursive: true});
    writeFileSync(abs, 'export const ok = true;\n');
  }
  assert.deepEqual(checkMediaSyntax(root), [...REQUIRED_MEDIA_FILES]);

  const retired = join(root, OPTIONAL_RETIRED_MEDIA_FILES[0]);
  mkdirSync(dirname(retired), {recursive: true});
  writeFileSync(retired, 'export function broken( {\n');
  assert.throws(() => checkMediaSyntax(root));

  writeFileSync(retired, 'export const legacy = true;\n');
  assert.equal(checkMediaSyntax(root).includes(OPTIONAL_RETIRED_MEDIA_FILES[0]), true);

  rmSync(join(root, REQUIRED_MEDIA_FILES[0]));
  assert.throws(() => checkMediaSyntax(root), /Missing required media file/);
});
