import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkerUploadManager} from '../web/media-sync-worker-client.js';

class MockWorker {
  static latest;
  constructor(url,options){this.url=url;this.options=options;this.calls=[];MockWorker.latest=this;}
  postMessage(message){
    this.calls.push(message);
    queueMicrotask(()=>this.onmessage({data:{id:message.id,result:message.method==='enqueue'?{id:'job-A'}:true}}));
  }
  terminate(){this.terminated=true;}
}
test('worker RPC preserves structured intent, and delivers independent job notifications',async()=>{
  const seen=[];
  const manager=await createWorkerUploadManager({accountId:'teacher-A',protocolVersion:2,onChange:job=>seen.push(job),WorkerClass:MockWorker});
  const worker=MockWorker.latest;
  assert.equal(worker.options.type,'module');
  assert.equal(worker.calls[0].method,'init');
  const intent={target:{id:'assignment-A'},record:{commentId:'c-A'}};
  const result=await manager.enqueue({blob:new Blob(['video']),commentPublication:intent});
  assert.equal(result.id,'job-A');
  assert.deepEqual(worker.calls[1].args[0].commentPublication,intent);
  worker.onmessage({data:{type:'job',job:{id:'job-A',status:'synced'}}});
  assert.equal(seen[0].status,'synced');
  await manager.stop();
  assert.equal(worker.terminated,true);
});
