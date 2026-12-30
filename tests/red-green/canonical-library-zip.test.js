import test from 'node:test';
import assert from 'node:assert/strict';
import {exportLibraryZip, importLibraryZip, previewLibraryZip} from '../../web/teaching-library-transfer.js';

const video = new Blob(['sample video bytes'], {type: 'video/mp4'});
const attachment = new Blob(['sample handout'], {type: 'application/pdf'});
const inlineImage = {type: 'img', src: 'data:image/png;base64,AA=='};
const placement = {instanceId: 'source-placement', assetId: 'source-video'};
const entry = {
  library_type: 'assignment', id: 'source', title: 'Quiz', tags: [], favorite: false, revision: 1,
  assessment: {type: 'quiz', quiz_kind: 'video'},
  comments: [
    {id: 'text', purpose: 'instruction', content: {richText: [inlineImage,
      {type: 'attachment', id: 'attachment:source', name: 'Handout.pdf'}], videos: []}},
    {id: 'video', purpose: 'instruction', content: {richText: [], videos: [placement]}}
  ],
  annotations: [{
    id: 'question', purpose: 'quizQuestion', videoInstanceId: placement.instanceId, timestampMs: 1000,
    content: {richText: [{type: 'text', text: 'Which sign?'}], videos: []},
    question: {format: 'multiple_choice', options: [{id: 'a', text: 'A'}, {id: 'b', text: 'B'}],
      correctOptionId: 'a', points: 1, mandatory: true, order: 0}
  }]
};

test('Instructional ZIPs round-trip canonical media and compare quiz content', async () => {
  const chunks = [];
  const exported = await exportLibraryZip([entry], {
    libraryType: 'assignment',
    sink: {write: chunk => chunks.push(chunk), close() {}, abort() {}},
    readVideo: async id => { assert.equal(id, 'source-video'); return video; },
    readAttachment: async () => attachment
  }).catch(error => error.code === 'ZIP_TRANSFER_DEFERRED' ? {videos: 0} : Promise.reject(error));
  assert.equal(exported.videos, 1, 'RED-GREEN: ZIP packages canonical instructional video');
  const zip = new Blob(chunks);
  const existing = structuredClone(entry);
  existing.comments[1].content.videos[0] = {instanceId: 'copied-placement', assetId: 'copied-video'};
  existing.annotations[0].videoInstanceId = 'copied-placement';
  const preview = () => previewLibraryZip(zip, {
    libraryType: 'assignment', existingEntries: [existing],
    storage: {videoBlob: async () => video, attachmentBlob: async () => attachment}
  });
  assert.equal((await preview()).duplicates.items[0].status, 'identical');
  existing.annotations[0].question.correctOptionId = 'b';
  assert.equal((await preview()).duplicates.items[0].status, 'same_title_different_content');
  existing.annotations[0].question.correctOptionId = 'a';
  existing.annotations[0].timestampMs = 2000;
  assert.equal((await preview()).duplicates.items[0].status, 'same_title_different_content');

  const result = await importLibraryZip(zip, {
    libraryType: 'assignment',
    uploadVideo: async file => {
      assert.equal(await file.text(), await video.text());
      return {asset_id: 'local:imported', local_id: 'local:imported', job_id: 'upload-job'};
    },
    uploadAttachment: async file => {
      assert.equal(await file.text(), await attachment.text());
      return {type: 'attachment', id: 'attachment:imported', name: file.name};
    }
  });
  const imported = result.entries[0];
  assert.deepEqual(imported.comments[1].content.videos[0], {...placement, assetId: 'local:imported'});
  assert.deepEqual(imported.comments[0].content.richText[0], inlineImage);
  assert.equal(imported.comments[0].content.richText[1].id, 'attachment:imported');
  assert.deepEqual(imported.annotations, entry.annotations);
  assert.deepEqual(imported.assessment, entry.assessment);
});
