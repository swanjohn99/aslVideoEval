import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

// A successful Worker deployment does not guarantee every edge immediately
// serves the new asset set. Never accept a partial or mismatched release.
export async function verifyDeployedRelease({origin,manifest,fetchImpl=fetch,
  delays=[2000,5000,10000],sleep=delay,log=console.warn}){
  const get=async path=>{
    const response=await fetchImpl(origin+path,{cache:'no-store',redirect:'error',
      headers:{'Cache-Control':'no-cache, no-store'},signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error('Deployed release asset unavailable: '+path+' (HTTP '+response.status+')');
    return response;
  };
  for(let attempt=0;;attempt++){
    try{
      const worker=await (await get('/api/lifecycle/release')).json();
      const browser=await (await get('/lifecycle-release.json')).json();
      if(worker.release_id!==manifest.release_id||worker.schema_fingerprint!==manifest.schema_fingerprint||
        JSON.stringify(worker.contracts)!==JSON.stringify(manifest.contracts)||JSON.stringify(browser)!==JSON.stringify(manifest))
        throw new Error('Deployed Worker and browser do not match the reviewed release.');
      const entries=Object.entries(manifest.assets);
      for(let index=0;index<entries.length;index+=6){
        // Settle the entire batch before retrying to avoid overlapping requests.
        const results=await Promise.allSettled(entries.slice(index,index+6).map(async([path,expected])=>{
          const actual=path==='/library.html'?worker.protected_assets?.[path]:
            createHash('sha256').update(Buffer.from(await (await get(path)).arrayBuffer())).digest('hex');
          if(actual!==expected)throw new Error('Deployed asset differs: '+path+' (expected '+expected+', received '+(actual||'missing')+')');
        }));
        const failed=results.filter(r=>r.status==='rejected');
        if(failed.length)throw new Error(failed.map(r=>r.reason.message||String(r.reason)).join('; '));
      }
      return manifest;
    }catch(error){
      if(attempt>=delays.length)throw new Error('Release verification failed after '+(attempt+1)+' attempts. Maintenance remains enabled: '+error.message,{cause:error});
      log('Release verification attempt '+(attempt+1)+' failed: '+error.message+'; retrying in '+delays[attempt]+' ms.');
      await sleep(delays[attempt]);
    }
  }
}
