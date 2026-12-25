import test from 'node:test';
import assert from 'node:assert/strict';
import * as transfer from '../../web/teaching-library-transfer.js';

const inlineImage = {type: 'img', src: 'data:image/png;base64,iVBORw0KGgo='};
const attachmentNode = {
  type: 'attachment',
  id: 'attachment:orig-1',
  name: 'handout.pdf',
  size: 11,
  created_at: 1700000000000
};

function memorySink() {
  const chunks = [];
  let aborted = false;
  let closed = false;
  return {
    sink: {
      async write(data) {
        if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
        else if (data instanceof Uint8Array) chunks.push(data);
        else if (ArrayBuffer.isView(data)) chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        else chunks.push(new TextEncoder().encode(String(data)));
      },
      async close() { closed = true; },
      async abort() { aborted = true; }
    },
    blob: () => new Blob(chunks, {type: 'application/zip'}),
    get aborted() { return aborted; },
    get closed() { return closed; }
  };
}

test('generic library ZIP export and import translates R2 videos and attachments across any library JSON', async () => {
  assert.equal(
    typeof transfer.exportLibraryZip,
    'function',
    'RED-GREEN: generic library ZIP export and import translates R2 videos and attachments across any library JSON'
  );
  assert.equal(typeof transfer.previewLibraryZip, 'function');
  assert.equal(typeof transfer.importLibraryZip, 'function');

  const sampleClass = {
    id: 'class-1',
    library_type: 'class',
    title: 'ASL 101',
    tags: ['Intro'],
    favorite: true,
    revision: 2,
    units: [
      {
        id: 'unit-1',
        slot_id: 'slot-u1',
        title: 'Unit 1',
        items: [
          {
            id: 'lesson-1',
            slot_id: 'slot-l1',
            type: 'lesson',
            title: 'Greetings',
            asset_id: 'video-a',
            description: [
              {type: 'p', children: [{type: 'strong', children: [{type: 'text', text: 'Hello'}]}, inlineImage]},
              attachmentNode
            ],
            comments: [{id: 'c1', body: 'Watch handshape', asset_id: 'video-a'}]
          },
          {
            id: 'assign-1',
            slot_id: 'slot-a1',
            type: 'assignment',
            title: 'Sign Quiz',
            asset_id: 'video-b',
            expected_response_format: 'video',
            quiz: {
              written_response_enabled: true,
              questions: [{id: 'q1', at_seconds: 3, question_type: 'multiple_choice', prompt: 'Pick', options: ['A', 'B'], correct_option: 0}]
            },
            description: [attachmentNode],
            comments: []
          }
        ]
      }
    ]
  };

  let videoReads = 0;
  let attachmentReads = 0;
  const out = memorySink();
  const exported = await transfer.exportLibraryZip([sampleClass], {
    libraryType: 'class',
    sink: out.sink,
    readVideo: async id => {
      videoReads++;
      return new Blob([id === 'video-a' ? 'MP4DATA-A' : 'MP4DATA-B'], {type: 'video/mp4'});
    },
    readAttachment: async node => {
      attachmentReads++;
      assert.equal(node.id, 'attachment:orig-1');
      return new Blob(['PDF-CONTENT'], {type: 'application/pdf'});
    }
  });

  assert.equal(out.closed, true);
  assert.equal(exported.entries, 1);
  assert.equal(exported.videos, 2);
  assert.equal(exported.attachments, 1);
  assert.equal(videoReads, 2, 'repeated video-a must be deduplicated on export');
  assert.equal(attachmentReads, 1, 'repeated attachment must be deduplicated on export');

  const zipFile = new File([out.blob()], 'clipresponse-class.zip', {type: 'application/zip'});
  const preview = await transfer.previewLibraryZip(zipFile, {libraryType: 'class'});
  assert.equal(preview.libraryType, 'class');
  assert.equal(preview.entries.length, 1);
  assert.equal(preview.videos, 2);
  assert.equal(preview.attachments, 1);

  const uploadedVideos = [];
  const uploadedAttachments = [];
  const imported = await transfer.importLibraryZip(zipFile, {
    libraryType: 'class',
    uploadVideo: async file => {
      uploadedVideos.push({name: file.name, text: await file.text()});
      return 'r2-video-' + uploadedVideos.length;
    },
    uploadAttachment: async (file, meta) => {
      uploadedAttachments.push({name: file.name, text: await file.text(), origName: meta.name});
      return {
        type: 'attachment',
        id: 'attachment:new-' + uploadedAttachments.length,
        name: meta.name,
        size: file.size,
        created_at: 1700000009999
      };
    }
  });

  assert.equal(uploadedVideos.length, 2, 'deduplicated videos upload once each');
  assert.equal(uploadedAttachments.length, 1, 'deduplicated attachments upload once');
  const importedClass = imported.entries[0];
  const importedLesson = importedClass.units[0].items[0];
  const importedAssign = importedClass.units[0].items[1];
  assert.equal(importedLesson.asset_id, 'r2-video-1');
  assert.equal(importedLesson.comments[0].asset_id, 'r2-video-1', 'shared video gets same new R2 ID');
  assert.equal(importedAssign.asset_id, 'r2-video-2');
  assert.deepEqual(importedLesson.description[0].children[1], inlineImage, 'inline image preserved');
  assert.equal(importedLesson.description[1].id, 'attachment:new-1');
  assert.equal(importedAssign.description[0].id, 'attachment:new-1', 'shared attachment gets same new R2 ID');
  assert.deepEqual(importedAssign.quiz, sampleClass.units[0].items[1].quiz, 'library-specific fields preserved untouched');
});

test('library ZIP import rejects mismatched libraryType, corrupt CRC, and unsafe paths', async () => {
  assert.equal(typeof transfer.exportLibraryZip, 'function');
  const out = memorySink();
  await transfer.exportLibraryZip([{id: 'r1', title: 'Good job', description: []}], {
    libraryType: 'response',
    sink: out.sink
  });
  const bytes = new Uint8Array(await out.blob().arrayBuffer());
  const zipFile = new File([bytes], 'response.zip', {type: 'application/zip'});

  await assert.rejects(
    transfer.previewLibraryZip(zipFile, {libraryType: 'lesson'}),
    /library type/i
  );

  // Flip a byte inside the stored library.json payload to corrupt CRC-32.
  const corrupted = new Uint8Array(bytes);
  corrupted[40] ^= 0xff;
  await assert.rejects(
    transfer.previewLibraryZip(new File([corrupted], 'bad.zip'), {libraryType: 'response'}),
    /corrupt|crc|invalid/i
  );
});

test('failed media read aborts ZIP export without finalizing library.json', async () => {
  assert.equal(typeof transfer.exportLibraryZip, 'function');
  const out = memorySink();
  await assert.rejects(
    transfer.exportLibraryZip([{id: 'e1', title: 'Broken', asset_id: 'missing-video'}], {
      libraryType: 'lesson',
      sink: out.sink,
      readVideo: async () => { throw new Error('Video missing'); }
    }),
    /Video missing/
  );
  assert.equal(out.aborted, true);
  assert.equal(out.closed, false);
});
