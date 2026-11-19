import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('private small/large JPEGs are owner-writable and can be read without fetching videos', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('thumb-teacher');
    const outsider = await app.account('thumb-outsider');
    const uploaded = await app.upload(teacher, {kind:'reference',filename:'library.webm'});
    const id=uploaded.asset.id;
    const base=`/api/thumbnails/${id}`;
    const jpeg=new Uint8Array([255,216,1,2,3,4,255,217]);
    const missingHead = await app.api(`${base}/small`,{cookie:teacher.cookie,method:'HEAD'});
    assert.equal(missingHead.status,204);
    assert.equal(missingHead.headers.get('x-thumbnail-missing'),'1');
    const absent = await app.api(`${base}/large`,{cookie:teacher.cookie});
    assert.equal(absent.status,200,'missing thumbnails render a safe placeholder');
    assert.equal(absent.headers.get('content-type'),'image/svg+xml');
    assert.equal(absent.headers.get('x-thumbnail-missing'),'1');
    assert.equal((await app.api(`${base}/small`,{cookie:outsider.cookie})).status,403);
    assert.equal((await app.api(`${base}/small`,{cookie:outsider.cookie,method:'PUT',
      body:jpeg,headers:{'Content-Type':'image/jpeg'}})).status,403);
    assert.equal((await app.api(`${base}/small`,{cookie:teacher.cookie,method:'PUT',
      body:jpeg,headers:{'Content-Type':'image/png'}})).status,415);
    assert.equal((await app.api(`${base}/small`,{cookie:teacher.cookie,method:'PUT',
      body:new Uint8Array([1,2,3]),headers:{'Content-Type':'image/jpeg'}})).status,400);
    for (const size of ['small','large']) {
      const result=await app.api(`${base}/${size}`,{cookie:teacher.cookie,method:'PUT',
        body:jpeg,headers:{'Content-Type':'image/jpeg'}});
      assert.equal(result.status,201);
      const head=await app.api(`${base}/${size}`,{cookie:teacher.cookie,method:'HEAD'});
      assert.equal(head.status,200);
      assert.equal(head.headers.get('content-length'),String(jpeg.length));
      const image=await app.api(`${base}/${size}`,{cookie:teacher.cookie});
      assert.equal(image.status,200);
      assert.equal(image.headers.get('content-type'),'image/jpeg');
      assert.equal(image.headers.get('cache-control'),'private, no-store');
      assert.deepEqual(new Uint8Array(await image.arrayBuffer()),jpeg);
      assert.equal((await app.api(`${base}/${size}`,{cookie:outsider.cookie})).status,403);
    }
    assert.equal((await app.api(`${base}/small`,{cookie:teacher.cookie,method:'POST'})).status,405);
  } finally {await app.close();}
});
