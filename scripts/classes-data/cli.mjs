import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {generateArtifacts} from './artifacts.mjs';
import {hash,json} from './generate.mjs';
import {loadLocal} from './load-local.mjs';
import {measure} from './measure.mjs';
const [command,...args]=process.argv.slice(2);
let result;
if(command==='generate'&&args.length>=1&&args.length<=3){
  const [out,mode='smoke',seed='20261204']=args;
  const manifest=await generateArtifacts(out,{mode,seed});result={counts:manifest.counts,identity:manifest.identity,fingerprint:hash(json(manifest.identity)),complete:manifest.complete};
}else if(command==='load-local'&&args.length===3){
  result=await loadLocal(...args);
}else if(command==='measure'&&args.length===5){
  const [baseline,experiment,output,profiles,repetitions]=args;
  const [a,b]=await Promise.all([import(pathToFileURL(resolve(baseline)).href),import(pathToFileURL(resolve(experiment)).href)]);
  result=await measure({baseline:a.default,experiment:b.default,output,profiles:profiles.split(','),repetitions:Number(repetitions)});
}else throw new Error('Usage: generate OUT [smoke|normal] [seed] | load-local OUT DB FINGERPRINT | measure BASELINE.mjs EXPERIMENT.mjs OUTPUT PROFILE,PROFILE REPETITIONS');
console.log(JSON.stringify(result,null,2));
