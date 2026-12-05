import {performance} from 'node:perf_hooks';
import {atomic} from './artifacts.mjs';
import {VERSION} from './generate.mjs';
export const PROFILES=['cold-open','warm-open','cached-expand','cached-search','cached-filter','cached-reorder','refresh','save-1','save-10','save-50','archive-search','archive-open','split-data','clients-1','clients-10','clients-50','clients-100','two-stale-drafts','activity-during-save'];
const metrics=['d1_queries','rows_read','rows_written','request_bytes','response_bytes','cpu_ms','browser_ms','errors','retries','storage_bytes','freshness_requests'];
const summarize=xs=>{const a=[...xs].sort((x,y)=>x-y);return {n:a.length,median:a.length%2?a[(a.length-1)/2]:(a[a.length/2-1]+a[a.length/2])/2,p95:a[Math.ceil(a.length*.95)-1]};};
// Drivers are supplied by integration; each must reset to the same fixture and
// disclose visible-output divergence. No guessed D1/CPU values are generated.
export async function measure({baseline,experiment,profiles,repetitions=30,output,maxErrors=0}){
  if(!Number.isInteger(repetitions)||repetitions<1||repetitions>30||!profiles.length||profiles.some(p=>!PROFILES.includes(p))||!Number.isInteger(maxErrors)||maxErrors<0)throw new Error('Invalid measurement scope');
  const [a,b]=await Promise.all([baseline.identity(),experiment.identity()]);
  for(const k of ['fixture_fingerprint','clock','accounts_hash','logical_tree_hash','actions_hash'])if(a[k]==null||a[k]!==b[k])throw new Error('Non-comparable '+k);
  if(!a.database_id||!b.database_id||a.database_id===b.database_id)throw new Error('Separate database identities required');
  const result={version:VERSION,identity:{baseline:a,experiment:b},requested_profiles:profiles,repetitions,raw:[],summary:[],stopped:null};
  const persist=()=>atomic(output,JSON.stringify(result,null,2));
  for(const profile of profiles){
    let errors=0;
    for(let i=0;i<repetitions;i++){
      for(const [name,driver] of i%2?[['experiment',experiment],['baseline',baseline]]:[['baseline',baseline],['experiment',experiment]]){
        try{
          await driver.prepare(profile,i); // setup, seed and cache controls outside timed sample
          const start=performance.now(),sample=await driver.run(profile,i),wall_ms=performance.now()-start;
          if(typeof sample.visible_output_hash!=='string')throw new Error('Missing visible output fingerprint');
          const observed={wall_ms};
          for(const k of metrics)if(sample[k]!=null){if(!Number.isFinite(sample[k])||sample[k]<0)throw new Error('Invalid metric '+k);observed[k]=sample[k];}
          errors+=observed.errors??0;
          result.raw.push({profile,i,driver:name,visible_output_hash:sample.visible_output_hash,...observed});
        }catch(e){errors++;result.raw.push({profile,i,driver:name,failure:String(e.message)});}
        if(errors>maxErrors){result.stopped={profile,i,driver:name,reason:'error threshold'};break;}
      }
      await persist();if(result.stopped)break;
    }
    const rows=result.raw.filter(r=>r.profile===profile&&!r.failure);
    const comparable=Array.from({length:repetitions},(_,i)=>rows.filter(r=>r.i===i)).every(pair=>pair.length===2&&pair[0].visible_output_hash===pair[1].visible_output_hash);
    for(const driver of ['baseline','experiment']){
      const samples=rows.filter(r=>r.driver===driver),summary={};
      for(const key of ['wall_ms',...metrics]){const xs=samples.map(r=>r[key]).filter(Number.isFinite);if(xs.length)summary[key]=summarize(xs);}
      result.summary.push({profile,driver,comparable,samples:samples.length,metrics:summary});
    }
    await persist();if(result.stopped)break;
  }
  return result;
}
