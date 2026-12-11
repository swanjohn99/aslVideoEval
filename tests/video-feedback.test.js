import test from 'node:test';
import assert from 'node:assert/strict';
import {validateVideoFeedback,publicVideoFeedback} from '../shared/classes-data/video-feedback.js';
import {projectStudentClass,collectStudentAssetIds} from '../shared/classes-data/class-projection.js';
import {collectStudentPrefetchAssets} from '../web/student-media-prefetch.js';

const entry={id:'f1',start:1.5,end:2,purpose:'Correction',category:'General feedback',label:'',note:'Watch',private_note:'Private',clips:[{id:'c1',asset_id:'clip-public',title:'Example',library_id:'lib1'}]};
test('legacy feedback entries retain their original shape and reject invalid ranges',()=>{
  assert.equal(validateVideoFeedback([entry])[0],entry);
  assert.throws(()=>validateVideoFeedback([{...entry,end:1}]),/timestamp/);
  assert.throws(()=>validateVideoFeedback([entry,entry]),/Duplicate/);
});
test('instruction feedback projection hides drafts and private metadata and includes public clips in asset sets',()=>{
  const comments=[{id:'video1',asset_id:'instruction',status:'published',feedback:[entry,{...entry,id:'f2',status:'draft',clips:[{id:'c2',asset_id:'clip-draft'}]}]}];
  const item={id:'l1',type:'lesson',title:'Lesson',publication_state:'published',comments};
  const course={id:'class1',title:'Class',publication_state:'published',units:[{id:'u1',title:'Unit',publication_state:'published',items:[item]}]};
  const projected=projectStudentClass(course);
  const [visible]=projected.units[0].items[0].comments;
  assert.deepEqual(visible.feedback,publicVideoFeedback([entry]));
  assert.equal(visible.feedback.length,1);
  assert.equal('private_note' in visible.feedback[0],false);
  assert.equal('library_id' in visible.feedback[0].clips[0],false);
  assert.equal(entry.private_note,'Private');
  assert.deepEqual(collectStudentAssetIds(projected),['clip-public','instruction']);
  assert.deepEqual(collectStudentPrefetchAssets({unitVideos:[{comments:visible? [visible]:[]}],knownAssetIds:['instruction','clip-public','clip-draft']}),['instruction','clip-public']);
});
