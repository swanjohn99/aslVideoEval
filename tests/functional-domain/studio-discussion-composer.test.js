import test from 'node:test';
import assert from 'node:assert/strict';
import {composerModeLabels} from '../../web/studio-composer-labels.js';
import {evaluateStudioPolicy} from '../../shared/classes-data/studio-policy.js';

test('standalone Studio retains instruction and discussion actions after extracting shared labels', () => {
  const unlocked = evaluateStudioPolicy({
    role: 'teacher', mode: 'authoring', itemType: 'assignment', isOwnerEditable: true, hasActivityLock: false
  });
  const unlockedLabels = composerModeLabels({isStudyMaterial: Boolean(unlocked.actions?.addInstruction?.enabled), hasVideo: true});
  assert.equal(unlockedLabels.recordButton, 'Record instruction video');
  assert.equal(unlockedLabels.heading, 'Add timestamped instructions');

  const locked = evaluateStudioPolicy({
    role: 'teacher', mode: 'evaluation', itemType: 'assignment', isOwnerEditable: false, hasActivityLock: true
  });
  const lockedLabels = composerModeLabels({isStudyMaterial: Boolean(locked.actions?.addInstruction?.enabled), hasVideo: true});
  assert.equal(lockedLabels.recordButton, 'Record video comment');
  assert.equal(lockedLabels.heading, 'Add a timestamped comment');
});
