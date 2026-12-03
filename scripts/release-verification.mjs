import {createHash} from 'node:crypto';
import {PROTECTED_RELEASE_ASSETS} from '../cloudflare/protected-release-assets.js';
import {setTimeout as delay} from 'node:timers/promises';

// A successful Worker deployment does not guarantee every edge immediately
// serves the new asset set. Never accept a partial or mismatched release.
// Canonical URLs are deliberately used (no cache-busting query parameters):
// the exact resources that normal clients request must pass verification.
// Allow several minutes for propagation instead of requiring all assets to
// converge within the original 17 seconds of backoff. Cap the total retry
// window so a persistent failure cannot consume the deployment job timeout.
export async function verifyDeployedRelease({origin,manifest,fetchImpl=fetch,
  delays=[2000,5000,10000,20000,30000,45000,60000],sleep=delay,log=console.warn,
  timeoutMs=240000,now=Date.now}){
  const started=now();
  const diagnostics=response=>{
    const fields=['cf-ray','cf-cache-status','age','etag'].map(name=>[name,response.headers.get(name)]).filter(([,value])=>value!=null);
    return fields.length?' ['+fields.map(([name,value])=>name+'='+value).join(', ')+']':'';
  };
  const get=async path=>{
    const remaining=timeoutMs-(now()-started);
    if(remaining<=0)throw new Error('Release verification propagation deadline exceeded.');
    let response;
    try{response=await fetchImpl(origin+path,{cache:'no-store',redirect:'error',
      headers:{'Cache-Control':'no-cache, no-store, max-age=0','Pragma':'no-cache'},signal:AbortSignal.timeout(Math.min(20000,remaining))});}catch(error){throw new Error('Could not fetch '+path+': '+error.message+(error.cause?.message?' ('+error.cause.message+')':''),{cause:error});}
    if(!response.ok)throw new Error('Deployed release asset unavailable: '+path+' (HTTP '+response.status+')'+diagnostics(response));
    return response;
  };
  for(let attempt=0;;attempt++){
    try{
      const workerResponse=await get('/api/lifecycle/release');
      const worker=await workerResponse.json();
      const browserResponse=await get('/lifecycle-release.json');
      const browser=await browserResponse.json();
      if(worker.release_id!==manifest.release_id||worker.schema_fingerprint!==manifest.schema_fingerprint||
        JSON.stringify(worker.contracts)!==JSON.stringify(manifest.contracts)||JSON.stringify(browser)!==JSON.stringify(manifest))
        throw new Error('Deployed Worker and browser do not match the reviewed release. Expected '+manifest.release_id+'; Worker '+(worker.release_id||'missing')+diagnostics(workerResponse)+'; browser '+(browser.release_id||'missing')+diagnostics(browserResponse)+'.');
      const entries=Object.entries(manifest.assets);
      for(let index=0;index<entries.length;index+=6){
        // Settle the entire batch before retrying to avoid overlapping requests.
        const results=await Promise.allSettled(entries.slice(index,index+6).map(async([path,expected])=>{
          const response=PROTECTED_RELEASE_ASSETS.includes(path)?null:await get(path);
          const actual=response?createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'):worker.protected_assets?.[path];
          if(actual!==expected)throw new Error('Deployed asset differs: '+path+' (expected '+expected+', received '+(actual||'missing')+')'+diagnostics(response||workerResponse));
        }));
        const failed=results.filter(r=>r.status==='rejected');
        if(failed.length)throw new Error(failed.map(r=>r.reason.message||String(r.reason)).join('; '));
      }
      return manifest;
    }catch(error){
      const remaining=timeoutMs-(now()-started);
      if(attempt>=delays.length||remaining<=0||delays[attempt]>=remaining)throw new Error('Release verification failed after '+(attempt+1)+' attempts. Maintenance remains enabled: '+error.message,{cause:error});
      log('Release verification attempt '+(attempt+1)+' failed: '+error.message+'; retrying in '+delays[attempt]+' ms.');
      await sleep(delays[attempt]);
    }
  }
}
