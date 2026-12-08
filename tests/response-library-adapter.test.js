import test from 'node:test';
import assert from 'node:assert/strict';
import {createResponseLibraryRequest,responseLibraryEntry,createStandaloneResponseRequest} from '../web/response-library-adapter.js';

test('response adapter preserves legacy IDs, rich metadata and reusable asset references',async()=>{
  let rows=[{id:'legacy',title:'Old response',description:'Old caption',asset_id:'asset1',aliases:['alias']}];
  const request=createResponseLibraryRequest({read:()=>rows,write:async value=>{rows=value;},remove:async entry=>{rows=rows.filter(row=>row.id!==entry.id);}});
  const result=await request('/api/teaching-library');
  assert.equal(result.entries[0].library_type,'response');
  assert.equal(result.entries[0].description[0].children[0].text,'Old caption');
  const rich=[{type:'p',children:[{type:'strong',children:[{type:'text',text:'Edited'}]}]}];
  await request('/api/teaching-library/legacy',{method:'PATCH',body:JSON.stringify({description:rich,favorite:true})});
  assert.equal(rows[0].asset_id,'asset1');assert.deepEqual(rows[0].aliases,['alias']);
  assert.deepEqual(rows[0].rich_description,rich);assert.equal(rows[0].description,'Edited');
  await request('/api/teaching-library',{method:'POST',body:JSON.stringify({id:'text',title:'Text only',description:rich})});
  assert.equal(rows.find(row=>row.id==='text').asset_id,null);
  await assert.rejects(request('/api/teaching-library',{method:'POST',body:JSON.stringify({id:'duplicate',title:'Text only',description:rich})}),/already exists/);
  await request('/api/teaching-library/legacy',{method:'DELETE'});
  assert.deepEqual(rows.map(row=>row.id),['text']);
});
test('local responses retain the existing media job instead of duplicating the video',()=>{
  const entry=responseLibraryEntry({id:'pending',asset_id:'local:one',job_id:'job',title:'Pending'});
  assert.equal(entry.asset_id,null);assert.equal(entry.local_id,'local:one');assert.equal(entry.job_id,'job');
});

test('standalone response mutations read the current library revision and preserve Studio session',async()=>{
  let revision=2,session={assignment_id:'a',submission_id:'s'},rows=[{id:'existing',title:'Existing',asset_id:'asset'}];
  const request=createStandaloneResponseRequest({requestId:()=> 'request-id',request:async(path,options={})=>{
    if(path==='/api/teacher/workspace-metadata'&&(!options.method||options.method==='GET'))return {revision,state:{library:structuredClone(rows),session:structuredClone(session)}};
    const body=JSON.parse(options.body);
    assert.equal(body.revision,revision);
    if(path==='/api/teacher/workspace-metadata'){
      assert.deepEqual(body.state.session,session);
      rows=body.state.library;
    }else if(path==='/api/library/existing')rows=rows.filter(row=>row.id!=='existing');
    else throw Error('Unexpected path '+path);
    return {revision:++revision};
  }});
  assert.equal((await request('/api/teaching-library')).entries.length,1);
  // Studio adds another entry and changes selection after the list was loaded.
  rows.push({id:'other',title:'Other',asset_id:'asset2'});session={assignment_id:'b'};revision++;
  await request('/api/teaching-library/existing',{method:'PATCH',body:JSON.stringify({favorite:true})});
  assert.equal(rows.find(row=>row.id==='existing').favorite,true);
  assert.equal(rows.find(row=>row.id==='other').title,'Other');
  await request('/api/teaching-library/existing',{method:'DELETE'});
  assert.deepEqual(rows.map(row=>row.id),['other']);
});
