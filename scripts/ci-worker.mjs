// Offline simulation only. The callbacks belong to the trusted test harness.
export function pilot({authenticate,current,simulate,ttl=60000,now=Date.now}={}) {
  const jobs=new Map();
  let tail=Promise.resolve();
  const fallback=reason=>({hosted:true,observed:false,reason});
  async function submit(input,identity) {
    try {
      const {repository,head,base}=input;
      if(repository!=='swanjohn99/aslVideoEval' || Object.keys(input).sort().join()!=='base,head,repository' ||
        ![head,base].every(s=>typeof s==='string' && /^[a-f0-9]{40}$/.test(s))) return fallback('unsupported');
      const request=Object.freeze({repository,head,base});
      if(await authenticate?.(identity,request)!==true) return fallback('unauthorized');
      if(!simulate || !current) return fallback('offline');
      const key=head+':'+base;
      if(jobs.has(key)) return jobs.get(key);
      const deadline=now()+ttl;
      const fresh=async()=>{
        const tips=await current();
        return now()<deadline && tips.head===head && tips.base===base && tips.repository===repository;
      };
      const task=tail.then(async()=>{
        if(!await fresh()) return fallback('expired-or-stale');
        const observed=await simulate(request);
        return observed===true && await fresh()?{hosted:true,observed:true}:fallback('incomplete');
      }).catch(()=>fallback('crash')).finally(()=>jobs.delete(key));
      jobs.set(key,task);
      tail=task;
      return task;
    } catch { return fallback('unavailable'); }
  }
  return {submit,pending:()=>jobs.size};
}
