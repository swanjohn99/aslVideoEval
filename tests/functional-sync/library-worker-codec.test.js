import test from 'node:test';
import assert from 'node:assert/strict';

test('Library worker entry registers the shared encoder and decoder and rejects corrupt bytes',async t=>{
  class Scope {
    postMessage(data){this.reply=data;}
    async send(data){await this.onmessage({data});return this.reply;}
  }
  globalThis.WorkerGlobalScope=Scope;
  globalThis.self=new Scope();
  t.after(()=>{delete globalThis.self;delete globalThis.WorkerGlobalScope;});
  await import('../../web/library-compression-worker.js');
  const entry={id:'lesson',revision:1,library_type:'lesson',title:'Saved',tags:[],favorite:false};
  const {result:bytes}=await self.send({operation:'encodeLibraryEntry',entry});
  assert.ok(bytes instanceof Uint8Array);
  const decoded=await self.send({operation:'decodeLibraryEntry',bytes});
  assert.equal(decoded.result.title,entry.title);
  const corrupt=await self.send({operation:'decodeLibraryEntry',bytes:new Uint8Array()});
  assert.match(corrupt.error.message,/Invalid compressed Library entry/);
});
