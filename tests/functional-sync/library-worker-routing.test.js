import test from 'node:test';
import assert from 'node:assert/strict';
import {inWorker} from '../../web/classes-data/preview-transport.js';

test('compression uses the current shell worker scope even for cross-workspace operations',async t=>{
  const {Worker,location}=Object.getOwnPropertyDescriptors(globalThis);
  t.after(()=>{
    for(const [key,descriptor] of Object.entries({Worker,location})){
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  const terminated=[];
  globalThis.Worker=class {
    constructor(url,options){
      assert.equal(options.type,'module');
      this.url=url;
    }
    postMessage(){this.onmessage({data:{result:this.url}});}
    terminate(){terminated.push(this.url);}
  };
  const results=[];
  for(const [pathname,script] of [['/classes','classes-data/workspace-compression-worker.js'],['/library','library-compression-worker.js']]){
    globalThis.location={pathname};
    const result=await inWorker({operation:'decodeLibraryEntry'});
    assert.equal(result.href,new URL('../../web/'+script,import.meta.url).href);
    results.push(result);
  }
  assert.equal(terminated.pop(),results[0]);
});
