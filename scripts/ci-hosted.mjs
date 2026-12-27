// Shadow models only. Ordered suites are indivisible units.
export function balance(units,durations,width) {
  if(!Number.isSafeInteger(width) || width<1 || new Set(units).size!==units.length) throw Error('Invalid inventory');
  const cost=name=>Number.isFinite(durations[name]) && durations[name]>0?durations[name]:1;
  const bins=Array.from({length:Math.min(width,units.length)},()=>({items:[],ms:0}));
  for(const unit of [...units].sort((a,b)=>cost(b)-cost(a))) {
    const bin=bins.reduce((a,b)=>a.ms<=b.ms?a:b);
    bin.items.push(unit);
    bin.ms+=cost(unit);
  }
  return bins.map(bin=>bin.items);
}

export async function runGroup(names,execute) {
  const results=[];
  for(const name of names) {
    try {results.push({name,status:await execute(name)});}
    catch(error) {results.push({name,status:null,error:String(error)});}
  }
  return {results,passed:results.length>0 && results.every(r=>r.status===0)};
}

export function benchmark(groups,width) {
  if(!groups.length || groups.some(g=>!Number.isFinite(g.setupMs) || !Number.isFinite(g.durationMs) ||
    g.setupMs<0 || g.durationMs<g.setupMs)) throw Error('Incomplete timing');
  const work=groups.map(g=>g.durationMs-g.setupMs);
  const times=balance(groups.map((_,i)=>i),work,width).map(ids=>
    Math.max(...ids.map(i=>groups[i].setupMs))+ids.reduce((ms,i)=>ms+work[i],0));
  return {before:groups.reduce((ms,g)=>ms+g.durationMs,0),
    estimated:times.reduce((a,b)=>a+b),criticalPath:Math.max(...times)};
}
