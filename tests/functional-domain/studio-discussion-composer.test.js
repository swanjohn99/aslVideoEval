import test from 'node:test';
import assert from 'node:assert/strict';
import {composerModeLabels, shouldStoreTeacherCommentInItem} from '../../web/unit-discussion.js';

test('standalone Studio retains instruction and discussion actions after extracting shared labels', () => {
  const item = {class_blobs:true, class_id:'c', id:'a', is_assignment:true};
  function labels() {
    return composerModeLabels({isStudyMaterial:shouldStoreTeacherCommentInItem({item}), hasVideo:true});
  }
  assert.equal(labels().recordButton,'Record instruction video');
  assert.equal(labels().heading,'Add timestamped instructions');
  item.student_started = true;
  assert.equal(labels().recordButton,'Record video comment');
  assert.equal(labels().heading,'Add a timestamped comment');
});
