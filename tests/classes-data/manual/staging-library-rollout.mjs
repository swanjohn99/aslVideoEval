// Non-destructive authenticated staging smoke test. Never reset data or
// print session credentials, account IDs, Library IDs, or document content.
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const secret=String(process.env.STAGING_TEST_AUTH_SECRET||'').trim();
assert.ok(secret.length>=32,'Missing staging test authentication secret');
const request=async(path,options={})=>fetch(origin+path,{...options,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
const auth=await request('/api/auth/test-session',{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify({user:'teacher'})});
assert.equal(auth.status,200,'Staging test authentication failed');
const cookie=auth.headers.get('set-cookie')?.split(';')[0];
assert.ok(cookie,'Missing test session cookie');
const get=async(path,{metrics=false}={})=>{
  const r=await request(path,{headers:{Cookie:cookie}});
  assert.equal(r.status,200,'Request failed: '+path.replace(/\/teacher\/library\/[^?]+$/, '/teacher/library/:entry'));
  if(metrics){
    const summary={};
    for(const name of ['Queries','Rows-Read','Rows-Written','Unmeasured-Queries']){
      const value=r.headers.get('X-D1-'+name);
      assert.ok(value!==null&&/^\d+$/.test(value),'Missing or invalid D1 metric: '+name);
      summary[name]=Number(value);
    }
    console.log(JSON.stringify({step:path.replace(/\/teacher\/library\/[^?]+$/, '/teacher/library/:entry'),metrics:summary}));
    return {response:r,summary};
  }
  return r;
};
const caps=await (await get('/api/lifecycle/capabilities')).json();
assert.equal(caps.writes_available,true,'Staging is not in accepting preview');
const release=await (await get('/api/lifecycle/release')).json();
console.log(JSON.stringify({step:'preview',release_id:release.release_id}));
// First manifest may perform queued backfill. Subsequent manifests must be read-only.
const manifestPath='/api/classes-data/teacher/library/revisions';
const warm=await get(manifestPath,{metrics:true});
const first=await warm.response.json();
assert.ok(Number.isSafeInteger(first.library_revision)&&first.library_revision>=0);
assert.ok(Array.isArray(first.entries));
const stable=await get(manifestPath,{metrics:true});
const manifest=await stable.response.json();
assert.equal(stable.summary['Rows-Written'],0,'Repeated manifest unexpectedly wrote D1 rows');
assert.equal(manifest.library_revision,first.library_revision,'Concurrent Library change; rerun against a quiet test account');
assert.deepEqual(manifest.entries,first.entries);
for(const type of ['class','unit','assignment','lesson']){
  const page=await get('/library?type='+type);
  assert.match(page.headers.get('content-type')||'',/text\/html/i);
  const typed=await get(manifestPath+'?type='+type,{metrics:true});
  const data=await typed.response.json();
  assert.equal(data.library_revision,manifest.library_revision);
  assert.equal(typed.summary['Rows-Written'],0);
  assert.deepEqual(data.entries,manifest.entries.filter(e=>e.library_type===type));
  if(data.entries.length){
    const entry=data.entries[0];
    const loaded=await get('/api/classes-data/teacher/library/'+encodeURIComponent(entry.entry_id),{metrics:true});
    const bytes=Buffer.from(await loaded.response.arrayBuffer());
    const doc=JSON.parse(gunzipSync(bytes).toString('utf8'));
    assert.equal(doc.id,entry.entry_id);
    assert.equal(doc.library_type,type);
    assert.equal(Number(loaded.response.headers.get('X-Library-Revision')),entry.revision);
  }
  console.log(JSON.stringify({step:'library-type',type,count:data.entries.length}));
}
for(const path of ['/api/classes-data/teacher/classes/revisions','/api/classes-data/studio/sync?role=teacher']){
  const measured=await get(path,{metrics:true});
  const body=await measured.response.json();
  assert.equal(body.library_revision,manifest.library_revision);
  assert.equal(measured.summary['Rows-Written'],0,'Unchanged sync unexpectedly wrote D1 rows');
}
console.log(JSON.stringify({step:'verified',entries:manifest.entries.length,note:'Empty test-account manifests do not prove legacy data migration or retention for other accounts.'}));
