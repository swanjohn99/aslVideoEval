import test from 'node:test';
import assert from 'node:assert/strict';

const message = 'RED-GREEN: studio-authoring-lock.js and studio-authoring-shell.js must exist and export isAuthoringLocked and bindStudioShell';

test('Shared Studio authoring shell and lock modules export expected entrypoints', async () => {
  let lockMod, shellMod;
  try {
    lockMod = await import('../../web/studio-authoring-lock.js');
    shellMod = await import('../../web/studio-authoring-shell.js');
  } catch (error) {
    assert.fail(`${message}\n${error.message}`);
  }
  assert.equal(typeof lockMod.isAuthoringLocked, 'function', message);
  assert.equal(typeof shellMod.bindStudioShell, 'function', message);
});
