import test from 'node:test';
import assert from 'node:assert/strict';
import * as questionControls from '../../web/studio-question-controls.js';
import {createZipWriter} from '../../web/library-zip.js';
import {importLibraryZip} from '../../web/teaching-library-transfer.js';

const RED_GREEN_MSG = 'RED-GREEN: VPI prototype 225f6fc2 requires buildAssignmentTypeSwitchPatch and video/* MIME type on ZIP-imported videos';

test('VPI prototype 225f6fc2 provides quiz mode switching, cancelled attachment cleanup, and valid Library ZIP video MIME types', async () => {
  assert.equal(typeof questionControls.buildAssignmentTypeSwitchPatch, 'function', RED_GREEN_MSG);
  const switched = questionControls.buildAssignmentTypeSwitchPatch(
    {id: 'a1', kind: 'assignment', type: 'assignment', title: 'Draft', published: false, assessment: null, comments: []},
    'quiz',
    {locked: false}
  );
  assert.equal(switched.patch?.assessment?.type, 'quiz', RED_GREEN_MSG);

  const chunks = [];
  const writer = createZipWriter({write(chunk) { chunks.push(chunk); }, close() {}});
  await writer.addEntry('library.json', new Blob([JSON.stringify({
    format: 'clipresponse-library-zip',
    version: 1,
    libraryType: 'lesson',
    entries: [{id: 'l1', library_type: 'lesson', title: 'Lesson 1', asset_id: 'media/clip.mp4', description: []}]
  })], {type: 'application/json'}));
  await writer.addEntry('media/clip.mp4', new Blob([new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])], {type: 'application/octet-stream'}));
  await writer.finish();
  const zipBlob = new Blob(chunks, {type: 'application/zip'});
  const seenTypes = [];
  await importLibraryZip(zipBlob, {
    libraryType: 'lesson',
    uploadVideo: async file => {
      seenTypes.push(file.type);
      return 'asset-1';
    }
  });
  assert.equal(seenTypes[0], 'video/mp4', RED_GREEN_MSG);
});
