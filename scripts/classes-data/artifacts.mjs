import {mkdir,readFile,writeFile,rename,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {generate,VERSION,CLOCK,NORMAL,SMOKE,hash,json} from './generate.mjs';
import {stressCases} from './stress.mjs';

export async function atomic(path,bytes){await writeFile(path+'.tmp',bytes);await rename(path+'.tmp',path);}
export async function readJson(path){return JSON.parse(await readFile(path,'utf8'));}
export function safe(root,name){
  if(!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(name)||name.split('/').some(x=>x==='.'||x==='..'))throw new Error('Unsafe manifest path');
  return join(root,name);
}
export async function verified(root,file){
  const path=safe(root,file.path);
  if((await stat(path)).size!==file.bytes)throw new Error('Artifact length mismatch: '+file.path);
  const b=await readFile(path);if(hash(b)!==file.sha256)throw new Error('Artifact hash mismatch: '+file.path);return b;
}
export async function generateArtifacts(directory,{seed='20261204',mode='smoke',stress=true}={}){
  if(!['smoke','normal'].includes(mode))throw new Error('Unknown profile');
  const root=resolve(directory),profile=mode==='normal'?NORMAL:SMOKE;
  await mkdir(root,{recursive:true});
  const identity={synthetic:true,version:VERSION,clock:CLOCK,seed,mode,stress};
  const manifestPath=join(root,'manifest.json');
  let manifest;
  try{manifest=await readJson(manifestPath);}catch(e){if(e.code!=='ENOENT')throw e;manifest={identity,complete:false,teachers:[],stress:[],counts:{teachers:0,students:0,classes:0,items:0,memberships:0,events:0}};await atomic(manifestPath,json(manifest));}
  if(json(manifest.identity)!==json(identity))throw new Error('Fixture identity mismatch');
  if(manifest.complete){for(const f of [...manifest.teachers,...manifest.stress.flatMap(s=>s.files)])await verified(root,f);return manifest;}
  let i=0;
  for await(const teacher of generate({seed,profile})){
    const path='teacher-'+i+'.json.gz',raw=Buffer.from(json(teacher)),bytes=gzipSync(raw);
    const counts={teachers:1,students:teacher.students.length,classes:teacher.workspace.classes.length,items:teacher.workspace.classes.reduce((n,c)=>n+c.units.reduce((m,u)=>m+u.items.length,0),0),memberships:teacher.memberships.length,events:teacher.events.length};
    const entry={path,bytes:bytes.length,sha256:hash(bytes),raw_sha256:hash(raw),teacher_id:teacher.workspace.teacher_id,counts};
    if(manifest.teachers[i]){await verified(root,manifest.teachers[i]);if(manifest.teachers[i].raw_sha256!==entry.raw_sha256)throw new Error('Restart recipe differs');}
    else{await atomic(safe(root,path),bytes);manifest.teachers.push(entry);for(const k of Object.keys(counts))manifest.counts[k]+=counts[k];await atomic(manifestPath,json(manifest));}
    i++;
  }
  if(stress){
    manifest.stress=[];
    for await(const {files,...meta} of stressCases(seed)){
      await mkdir(safe(root,meta.name),{recursive:true});
      const entries=[];
      for(const f of files){const path=meta.name+'/'+f.name;await atomic(safe(root,path),f.bytes);entries.push({path,bytes:f.bytes.length,sha256:hash(f.bytes)});}
      manifest.stress.push({...meta,files:entries});
    }
  }
  manifest.complete=true;await atomic(manifestPath,json(manifest));return manifest;
}
export const fixtureFingerprint=manifest=>hash(json(manifest));
export async function readTeacher(root,entry){
  const raw=gunzipSync(await verified(root,entry),{maxOutputLength:128*1024*1024});
  if(hash(raw)!==entry.raw_sha256)throw new Error('Teacher raw digest mismatch');
  const data=JSON.parse(raw);
  if(data.workspace.teacher_id!==entry.teacher_id)throw new Error('Teacher identity mismatch');return data;
}
