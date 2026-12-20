import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {patchLibraryEntryContent} from '../../web/classes-data/library-instructional-patch.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {encodeLibraryEntry,decodeLibraryEntry} from '../../web/classes-data/workspace-compression-worker.js';

function makeDirectAssignment(){
  return {
    id:'lib-assign-1',
    library_type:'assignment',
    title:'Original Assignment',
    tags:['asl-1','week-1'],
    favorite:true,
    revision:3,
    description:[{type:'paragraph',children:[{text:'Initial prompt'}]}],
    asset_id:null,
    comments:[{id:'c-0',body:'Existing comment',meta:{pin:true}}],
    quiz:{questions:[{id:'q-1',prompt:'Sign hello',choices:['A','B'],correct_choice:0}]},
    assessment:{type:'submission',response_mode:'video',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:2}
  };
}

function makeClassDocument(){
  return {
    id:'lib-class-1',
    library_type:'class',
    title:'ASL 101 Template',
    tags:['core'],
    favorite:false,
    revision:4,
    units:[
      {
        id:'unit-owned',
        type:'unit',
        title:'Owned Unit',
        items:[
          {
            id:'lesson-owned',
            type:'lesson',
            title:'Owned Lesson',
            description:[{type:'paragraph',children:[{text:'Lesson text'}]}],
            asset_id:'vid-1',
            comments:[{id:'c-1',body:'Note'}],
            quiz:null
          },
          {
            id:'assignment-sibling',
            type:'assignment',
            title:'Sibling Assignment',
            description:[{type:'paragraph',children:[{text:'Keep me'}]}],
            asset_id:'vid-sib',
            comments:[],
            assessment:{type:'submission',response_mode:'both',continuous_recording:true,timed_recording:false,time_limit_seconds:null,max_attempts:1}
          },
          {
            id:'lesson-copied',
            type:'lesson',
            title:'Copied Lesson',
            reuse_mode:'copy',
            library_id:'src-lesson-1',
            source:{mode:'copy',library_id:'src-lesson-1'},
            description:[],
            asset_id:'vid-copy',
            comments:[]
          },
          {
            id:'lesson-linked',
            type:'lesson',
            title:'Linked Lesson',
            reuse_mode:'link',
            library_id:'src-lesson-2',
            description:[],
            asset_id:'vid-link',
            comments:[]
          },
          {
            id:'lesson-legacy-link',
            type:'lesson',
            title:'Legacy Linked Lesson',
            library_id:'src-lesson-3',
            description:[],
            asset_id:'vid-legacy',
            comments:[]
          }
        ]
      },
      {
        id:'unit-linked',
        type:'unit',
        title:'Linked Unit',
        source:{mode:'link',library_id:'src-unit-1'},
        items:[
          {
            id:'lesson-under-linked-unit',
            type:'lesson',
            title:'Descendant Under Link',
            description:[],
            asset_id:'vid-nested',
            comments:[]
          }
        ]
      }
    ]
  };
}

test('patchLibraryEntryContent patches direct Library targets, preserves metadata, and handles default arguments',()=>{
  const entry=makeDirectAssignment();

  const untouched=patchLibraryEntryContent(entry);
  assert.notEqual(untouched,entry);
  assert.deepEqual(untouched,entry);

  const patched=patchLibraryEntryContent(entry,{
    title:'Updated Assignment',
    description:[{type:'paragraph',children:[{text:'New prompt'}]}],
    asset_id:'vid-1',
    comments:[{id:'c-1',body:'Updated comment'}],
    quiz:{questions:[{id:'q-2',prompt:'Sign thanks',choices:['X','Y'],correct_choice:1}]}
  },{nodeId:'lib-assign-1',now:1000});

  assert.equal(patched.title,'Updated Assignment');
  assert.deepEqual(patched.description,[{type:'paragraph',children:[{text:'New prompt'}]}]);
  assert.equal(patched.asset_id,'vid-1');
  assert.equal(patched.video_replaced_at,undefined);
  assert.deepEqual(patched.comments,[{id:'c-1',body:'Updated comment'}]);
  assert.deepEqual(patched.quiz,{questions:[{id:'q-2',prompt:'Sign thanks',choices:['X','Y'],correct_choice:1}]});
  assert.deepEqual(patched.tags,['asl-1','week-1']);
  assert.equal(patched.revision,3);
  assert.deepEqual(patched.assessment,entry.assessment);
});

test('patchLibraryEntryContent patches only the selected nested owned or copied node and keeps siblings and config untouched',()=>{
  const doc=makeClassDocument();
  const originalSnapshot=structuredClone(doc);

  const patchedOwned=patchLibraryEntryContent(doc,{
    title:'Renamed Owned Lesson',
    description:[{type:'paragraph',children:[{text:'Revised'}]}],
    comments:[{id:'c-2',body:'Added'}]
  },{nodeId:'lesson-owned',now:2000});

  assert.equal(patchedOwned.title,'ASL 101 Template');
  assert.deepEqual(patchedOwned.tags,['core']);
  assert.equal(patchedOwned.favorite,false);
  assert.equal(patchedOwned.revision,4);
  assert.equal(patchedOwned.units[0].title,'Owned Unit');
  assert.equal(patchedOwned.units[0].items[0].title,'Renamed Owned Lesson');
  assert.deepEqual(patchedOwned.units[0].items[0].description,[{type:'paragraph',children:[{text:'Revised'}]}]);
  assert.equal(patchedOwned.units[0].items[0].asset_id,'vid-1');
  assert.deepEqual(patchedOwned.units[0].items[1],originalSnapshot.units[0].items[1]);
  assert.deepEqual(patchedOwned.units[1],originalSnapshot.units[1]);
  assert.deepEqual(doc,originalSnapshot);

  const patchedCopy=patchLibraryEntryContent(doc,{title:'Edited Copy'},{nodeId:'lesson-copied',now:2500});
  assert.equal(patchedCopy.units[0].items[2].title,'Edited Copy');
  assert.equal(patchedCopy.units[0].items[2].reuse_mode,'copy');
  assert.equal(patchedCopy.units[0].items[2].library_id,'src-lesson-1');
  assert.deepEqual(patchedCopy.units[0].items[0],originalSnapshot.units[0].items[0]);
});

test('patchLibraryEntryContent ignores non-allowlisted and inherited fields so payloads cannot alter links, ancestry, or config',()=>{
  const doc=makeClassDocument();
  const proto={title:'Inherited Title',asset_id:'vid-inherited'};
  const payload=Object.assign(Object.create(proto),{
    description:[{type:'paragraph',children:[{text:'Allowed change'}]}],
    id:'hijacked-id',
    type:'assignment',
    library_type:'unit',
    library_id:'injected-link',
    reuse_mode:'link',
    source:{mode:'link',library_id:'injected-link'},
    revision:999,
    tags:['injected'],
    units:[],
    items:[],
    assessment:{type:'quiz'},
    video_replaced_at:12345,
    extra:'ignored'
  });

  const patched=patchLibraryEntryContent(doc,payload,{nodeId:'lesson-owned',now:3000});
  const node=patched.units[0].items[0];
  assert.equal(node.id,'lesson-owned');
  assert.equal(node.type,'lesson');
  assert.equal(node.title,'Owned Lesson');
  assert.equal(node.asset_id,'vid-1');
  assert.deepEqual(node.description,[{type:'paragraph',children:[{text:'Allowed change'}]}]);
  assert.equal(node.library_type,undefined);
  assert.equal(node.library_id,undefined);
  assert.equal(node.reuse_mode,undefined);
  assert.equal(node.source,undefined);
  assert.equal(node.revision,undefined);
  assert.equal(node.tags,undefined);
  assert.equal(node.units,undefined);
  assert.equal(node.items,undefined);
  assert.equal(node.assessment,undefined);
  assert.equal(node.video_replaced_at,undefined);
  assert.equal(node.extra,undefined);
});

test('patchLibraryEntryContent rejects linked targets, linked ancestry, and missing nodes without mutating input',()=>{
  const doc=makeClassDocument();
  const snapshot=structuredClone(doc);

  for(const badNodeId of ['lesson-linked','lesson-legacy-link','unit-linked','lesson-under-linked-unit','missing-node']){
    assert.throws(
      ()=>patchLibraryEntryContent(doc,{title:'Should fail',asset_id:'vid-new'},{nodeId:badNodeId,now:4000}),
      /Owned Library item is unavailable/
    );
  }
  assert.throws(
    ()=>patchLibraryEntryContent(null,{title:'Should fail'}),
    /Owned Library item is unavailable/
  );
  assert.deepEqual(doc,snapshot);
});

test('patchLibraryEntryContent preserves unchanged video, replacement, explicit clears, and deep-copy immutability',()=>{
  const entry=makeDirectAssignment();

  // Setting initial video from null does not set video_replaced_at.
  const first=patchLibraryEntryContent(entry,{asset_id:'vid-1'},{now:1000});
  assert.equal(first.asset_id,'vid-1');
  assert.equal(first.video_replaced_at,undefined);

  // Saving the exact same asset_id does not set video_replaced_at.
  const same=patchLibraryEntryContent(first,{asset_id:'vid-1'},{now:2000});
  assert.equal(same.asset_id,'vid-1');
  assert.equal(same.video_replaced_at,undefined);

  // Replacing an existing video sets video_replaced_at to now (and defaults to Date.now() when omitted).
  const replaced=patchLibraryEntryContent(same,{asset_id:'vid-2'},{now:3000});
  assert.equal(replaced.asset_id,'vid-2');
  assert.equal(replaced.video_replaced_at,3000);

  const beforeDefaultNow=Date.now();
  const replacedDefaultNow=patchLibraryEntryContent(replaced,{asset_id:'vid-3'});
  assert.equal(replacedDefaultNow.asset_id,'vid-3');
  assert.ok(replacedDefaultNow.video_replaced_at>=beforeDefaultNow);

  // Explicit clears apply to all allowlisted fields and clearing an existing video records video_replaced_at.
  const cleared=patchLibraryEntryContent(replaced,{
    title:'',
    description:[],
    asset_id:null,
    comments:[],
    quiz:null
  },{now:4000});
  assert.equal(cleared.title,'');
  assert.deepEqual(cleared.description,[]);
  assert.equal(cleared.asset_id,null);
  assert.equal(cleared.video_replaced_at,4000);
  assert.deepEqual(cleared.comments,[]);
  assert.equal(cleared.quiz,null);

  // Clearing an already-null video does not overwrite video_replaced_at.
  const clearedAgain=patchLibraryEntryContent(cleared,{asset_id:''},{now:5000});
  assert.equal(clearedAgain.asset_id,'');
  assert.equal(clearedAgain.video_replaced_at,4000);

  // Deep copies prevent post-call mutations of patch inputs or output from leaking.
  const patch={
    description:[{type:'paragraph',children:[{text:'Original'}]}],
    comments:[{id:'c-9',body:'Safe',nested:{count:1}}],
    quiz:{questions:[{id:'q-9',choices:['One','Two'],correct_choice:0}]}
  };
  const cloned=patchLibraryEntryContent(entry,patch,{now:6000});
  patch.description[0].children[0].text='Mutated input';
  patch.comments[0].nested.count=99;
  patch.quiz.questions[0].choices.push('Three');

  assert.deepEqual(cloned.description,[{type:'paragraph',children:[{text:'Original'}]}]);
  assert.deepEqual(cloned.comments,[{id:'c-9',body:'Safe',nested:{count:1}}]);
  assert.deepEqual(cloned.quiz,{questions:[{id:'q-9',choices:['One','Two'],correct_choice:0}]});

  cloned.tags.push('mutated-output');
  cloned.comments[0].body='Mutated output';
  assert.deepEqual(entry.tags,['asl-1','week-1']);
  assert.deepEqual(entry.comments,[{id:'c-0',body:'Existing comment',meta:{pin:true}}]);
});

test('caller save path performs zero workspace saves on rejected lookup and preserves workspace save/get on owned target',async t=>{
  const storage=createMemoryClassStorage();
  const commits=[];
  let revision=0;
  const transport={
    async manifest(){return {library_revision:revision,entries:[]};},
    async read(){return null;},
    async commit(box){
      commits.push(box);
      revision++;
      return {entry_id:box.id,library_type:'class',revision,save_id:box.save_id};
    }
  };
  const workspace=createLibraryWorkspace({
    accountId:'teacher-1',
    type:'class',
    storage,
    transport,
    online:()=>true,
    canWrite:()=>true,
    encode:encodeLibraryEntry,
    decode:decodeLibraryEntry
  });
  t.after(()=>workspace.close());

  const initial={
    id:'lib-class-stored',
    library_type:'class',
    title:'ASL 101 Stored',
    tags:['core'],
    favorite:false,
    revision:0,
    units:[
      {
        id:'unit-owned',
        slot_id:'slot-u1',
        title:'Owned Unit',
        items:[
          {
            id:'lesson-owned',
            slot_id:'slot-l1',
            type:'lesson',
            title:'Owned Lesson',
            description:[{type:'paragraph',children:[{text:'Lesson text'}]}],
            asset_id:'vid-1',
            comments:[]
          },
          {
            id:'assignment-sibling',
            slot_id:'slot-a1',
            type:'assignment',
            title:'Sibling Assignment',
            expected_response_format:'both',
            asset_id:'vid-sib'
          },
          {
            id:'lesson-linked',
            slot_id:'slot-l2',
            type:'lesson',
            title:'Linked Lesson',
            reuse_mode:'link',
            library_id:'src-lesson-2'
          }
        ]
      },
      {
        id:'unit-linked',
        slot_id:'slot-u2',
        title:'Linked Unit',
        reuse_mode:'link',
        library_id:'src-unit-1'
      }
    ]
  };
  await workspace.save(initial);
  const initialCommitCount=commits.length;
  let saveCalls=0;
  const monitoredWorkspace={
    async save(doc){saveCalls++;return workspace.save(doc);},
    get:id=>workspace.get(id)
  };

  async function saveViaCaller(currentDoc,nodeId,patch,now){
    const next=patchLibraryEntryContent(currentDoc,patch,{nodeId,now});
    const result=await monitoredWorkspace.save(next);
    const reloaded=await monitoredWorkspace.get(next.id);
    return {document:reloaded,result};
  }

  const storedBefore=await workspace.get(initial.id);
  for(const rejectedId of ['lesson-linked','unit-linked','missing-node']){
    await assert.rejects(
      ()=>saveViaCaller(storedBefore,rejectedId,{title:'Blocked edit'},7000),
      /Owned Library item is unavailable/
    );
  }
  assert.equal(saveCalls,0);
  assert.equal(commits.length,initialCommitCount);
  assert.deepEqual(await workspace.get(initial.id),storedBefore);

  const saved=await saveViaCaller(storedBefore,'lesson-owned',{title:'Saved Owned Lesson',asset_id:'vid-2'},8000);
  assert.equal(saveCalls,1);
  assert.equal(commits.length,initialCommitCount+1);
  assert.equal(saved.document.units[0].items[0].title,'Saved Owned Lesson');
  assert.equal(saved.document.units[0].items[0].asset_id,'vid-2');
  assert.equal(saved.document.units[0].items[0].video_replaced_at,8000);
  assert.equal(saved.document.units[0].items[1].title,'Sibling Assignment');
  assert.equal(saved.document.units[0].items[1].expected_response_format,'both');
  assert.deepEqual(saved.document.tags,['core']);
});

test('library-authoring-source delegates blob patching before workspace.save and web/app.js retires studioBlobLibrary',()=>{
  const adapter=readFileSync(new URL('../../web/classes-data/library-authoring-source.js',import.meta.url),'utf8');
  assert.match(adapter,/import \{patchLibraryEntryContent\} from '\.\/library-instructional-patch\.js';/);
  const start=adapter.indexOf('export async function saveLibraryAuthoringPatch(');
  assert.ok(start!==-1);
  const body=adapter.slice(start,start+2400);
  const patchPos=body.indexOf('patchLibraryEntryContent(entry, patch, {nodeId, now})');
  const savePos=body.indexOf('workspace.save(next)');
  const getPos=body.indexOf('workspace.get(entryId)',savePos);
  assert.ok(patchPos!==-1&&savePos>patchPos&&getPos>savePos);
  const app=readFileSync(new URL('../../web/app.js',import.meta.url),'utf8');
  assert.doesNotMatch(app,/studioBlobLibrary|openBlobLibrary|saveLibraryEntryContent/);
});
