import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {exportBranchToLibrary, validateLibraryEntry} from '../shared/classes-data/library-model.js';
import {createRichTextParagraph} from '../shared/classes-data/studio-records.js';
import {loadLibraryAuthoringTarget, saveLibraryAuthoringPatch} from '../web/classes-data/library-authoring-source.js';
import {libraryStudioUrl} from '../web/classes-data/library-catalog.js';

const entry = (id, type) => ({id, library_type: type, title: id, tags: [], favorite: false, revision: 1});

test('Studio targets the owned lesson or assignment inside its current Library document', async () => {
  const lesson = {id: 'lesson', type: 'lesson', title: 'Lesson'};
  const unit = {...entry('unit', 'unit'), items: [lesson]};
  const assignment = entry('assignment', 'assignment');
  for (const [document, node, tab] of [[unit, lesson, 'lessons'], [assignment, assignment, 'assignments']]) {
    const target = await loadLibraryAuthoringTarget({
      accountId: 'teacher', entryId: document.id, nodeId: node.id,
      workspace: {get: async () => document}
    });
    assert.deepEqual(target.source, {accountId: 'teacher', workspace: document.library_type, documentId: document.id, nodeId: node.id});
    const url = new URL(libraryStudioUrl(document, node), 'https://example.invalid');
    assert.equal(url.pathname, '/studio');
    assert.equal(url.searchParams.get('library_node'), node.id);
    assert.equal(url.searchParams.get('tab'), tab);
  }
  assert.equal(libraryStudioUrl(entry('feedback', 'response')), null);
  assert.equal(libraryStudioUrl(unit), null);
});

test('copying a Classes assessment into the Library preserves its expected response format', () => {
  const assessment = {
    type: 'submission', response_mode: 'both', continuous_recording: true,
    timed_recording: true, time_limit_seconds: 90, max_attempts: 3
  };
  const item = {id: 'class-assignment', title: 'Assignment', assessment};
  const saved = exportBranchToLibrary(item, 'assignment', {id: 'copy'});
  assert.equal(saved.expected_response_format, 'both');
  assert.equal(exportBranchToLibrary({...item, assessment: undefined, response_mode_override: 'video'}, 'assignment', {id: 'legacy'}).expected_response_format, 'video');
  assert.deepEqual(item.assessment, assessment);
});

test('Library authoring mounts the shared Studio editor and uses the Classes assessment editor', () => {
  const page = readFileSync(new URL('../web/library-page.js', import.meta.url), 'utf8');
  const nodeEditor = readFileSync(new URL('../web/classes-data/views/node-editor.js', import.meta.url), 'utf8');
  assert.match(page, /await loadLibraryAuthoringTarget\(/);
  assert.match(page, /await mountAuthoring\(root,/);
  assert.match(page, /await saveLibraryAuthoringPatch\(/);
  assert.match(nodeEditor, /createAssessmentEditor\)\(item,\{libraryMode:true\}\)/);
});

test('embedded Library authoring saves canonical instructions and quiz annotations in the selected document', async () => {
  let saved = {...entry('assignment', 'assignment'), expected_response_format: 'video'};
  const workspace = {
    get: async id => id === saved.id ? saved : null,
    save: async value => {
      saved = validateLibraryEntry({...value, revision: 2});
      return {status: 'saved'};
    }
  };
  const owner = {scope: 'library', libraryType: 'assignment', entryId: saved.id, itemId: saved.id};
  const comment = {
    id: 'prompt', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction',
    content: {richText: [], videos: [{instanceId: 'placement', assetId: 'instruction-asset'}]},
    status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1000, updatedAt: 1000
  };
  const quiz = {
    id: 'question', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'quizQuestion',
    content: {richText: createRichTextParagraph('What did you see?'), videos: []},
    status: 'published', videoInstanceId: 'placement', timestampMs: 2000, createdAt: 1000, updatedAt: 1000,
    question: {format: 'written'}
  };
  const result = await saveLibraryAuthoringPatch({
    accountId: 'teacher', workspace, entryId: saved.id,
    patch: {comments: [comment], annotations: [quiz], quiz_mode: true}
  });
  assert.equal(result.status, 'saved');
  assert.equal(result.item.revision, 2);
  assert.equal(result.item.expected_response_format, 'video');
  assert.deepEqual(result.item.comments, [comment]);
  assert.deepEqual(result.item.annotations, [quiz]);
  assert.equal(result.item.quiz_mode, true);
  await assert.rejects(loadLibraryAuthoringTarget({
    accountId: 'teacher', entryId: saved.id, workspace, canEdit: () => false
  }), /read-only/);
});
