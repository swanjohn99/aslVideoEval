import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserStorage} from '../web/browser-storage.js';

function fixture(names = []) {
  const storage = new BrowserStorage();
  storage.ready = true;
  storage.folders.root = {name: 'Classes'};
  storage.folders.document = {folder_id: 'assignment_20117591', reviews: [
    {id: 'student', filename: 'Student [1].mov', status: 'Unreviewed', feedback: []},
    {id: 'other', filename: 'Other.mp4', status: 'Unreviewed', feedback: []},
  ], assets: []};
  const files = new Map(names.map(name => [name, {kind: 'file', name}]));
  storage.folders.folder = {getDirectoryHandle: async name => {
    assert.equal(name, 'evaluated');
    return {async *values() {yield* files.values();}};
  }};
  return {storage, files};
}

test('hosted workspace discovers existing exports without changing review status or notes', async () => {
  const {storage, files} = fixture(['Student [1].mp4', 'Student [1] (2).MP4', 'Student [1] (3)_uploaded.mp4',
    'Student [1] extra.mp4', 'Student 1.mp4', 'Student [1] (0).mp4', 'Other.mp4.partial', 'notes.txt']);
  files.set('Other.mp4', {kind: 'directory', name: 'Other.mp4'});
  const original = structuredClone(storage.folders.document);
  const {state} = await storage.loadWorkspace();
  assert.equal(state.submissions[0].evaluated_export_count, 3);
  assert.equal(state.submissions[0].evaluated_uploaded, true);
  assert.equal(state.submissions[1].evaluated_export_count, 0);
  assert.equal(state.submissions[1].evaluated_uploaded, false);
  assert.deepEqual(storage.folders.document, original);
  files.clear();
  const refreshed = await storage.loadWorkspace();
  assert.equal(refreshed.state.submissions[0].evaluated_export_count, 0);
  assert.equal(refreshed.state.submissions[0].evaluated_uploaded, false);
  files.set('Other.mp4', {kind: 'file', name: 'Other.mp4'});
  assert.equal((await storage.loadWorkspace()).state.submissions[1].evaluated_export_count, 1);
});

test('missing evaluated folder clears saved export indicators', async () => {
  const {storage} = fixture(['Student [1].mp4']);
  await storage.loadWorkspace();
  storage.folders.document.reviews[0].evaluated_export_count = 5;
  storage.folders.document.reviews[0].evaluated_uploaded = true;
  storage.folders.folder.getDirectoryHandle = async () => {throw new DOMException('Missing', 'NotFoundError');};
  const {state} = await storage.loadWorkspace();
  assert.equal(state.submissions[0].evaluated_export_count, 0);
  assert.equal(state.submissions[0].evaluated_uploaded, false);
});

test('folder permission errors remain visible', async () => {
  const {storage} = fixture();
  storage.folders.folder.getDirectoryHandle = async () => {throw new DOMException('Denied', 'NotAllowedError');};
  await assert.rejects(storage.loadWorkspace(), {name: 'NotAllowedError'});
});

test('a restored source file clears persisted missing-file errors', async () => {
  const {storage} = fixture();
  const asset = {id:'student-asset',kind:'student',filename:'Student.mp4',duration:2,width:640,height:360,source_missing:true,error:'File not found'};
  storage.folders.document.reviews[0].asset_id = asset.id;
  storage.folders.document.assets.push(asset);
  storage.folders.open = async () => ({evaluated:false,files:[],document:storage.folders.document});
  storage.folders.fileFor = async () => new Blob(['video']);
  storage.folders.save = async () => {};
  storage.notSubmitted = async () => [];
  storage.loadCatalog = async () => {};
  storage.makeThumbnail = async () => {};
  await storage.open([]);
  assert.equal(asset.source_missing, undefined);
  assert.equal(asset.error, undefined);
});
