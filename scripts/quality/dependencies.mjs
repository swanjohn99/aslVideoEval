import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import semver from 'semver';
export function audit(cwd) {
 const npmCli=process.env.npm_execpath || join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
 const command=process.platform==='win32' && existsSync(npmCli) ? process.execPath : 'npm';
 const prefix=command===process.execPath ? [npmCli] : [];
 const result=spawnSync(command,[...prefix,'audit','--json','--package-lock-only','--ignore-scripts'],{cwd,encoding:'utf8',timeout:120000,maxBuffer:64*1024*1024,env:{...process.env,npm_config_cache:join(tmpdir(),'quality-audit-cache')}});
 if(result.error||![0,1].includes(result.status))throw Error('npm audit unavailable: '+(result.error?.message||result.stderr));
 const data=JSON.parse(result.stdout);if(data.error||!data.vulnerabilities||!data.metadata)throw Error('Invalid audit response');return data;
}
export function compare(before,after,reports) {
 const advisories=new Map();for(const report of reports) for(const v of Object.values(report.vulnerabilities)) for(const a of v.via) if(typeof a==='object')advisories.set(a.source,a);
 const findings=lock=>{const values=[];for(const [path,p]of Object.entries(lock.packages||{})){if(!path||!p.version)continue;const name=p.name||path.split('node_modules/').at(-1);for(const a of advisories.values())if(a.name===name&&semver.satisfies(p.version,a.range,{includePrerelease:true}))values.push({name,version:p.version,advisory:a.source,severity:a.severity,path});}return values;};
 const prior=findings(before),current=findings(after), key=f=>JSON.stringify([f.name,f.version,f.advisory,f.path]);const keys=new Set(prior.map(key)),next=new Set(current.map(key));return {new:current.filter(f=>!keys.has(key(f))),existing:current.filter(f=>keys.has(key(f))),resolved:prior.filter(f=>!next.has(key(f))),critical:current.filter(f=>f.severity==='critical'),advisoryCount:advisories.size};
}
export function run(base='HEAD') {
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});base=git('rev-parse','--verify',base+'^{commit}').trim();
 const temp=mkdtempSync(join(tmpdir(),'quality-audit-'));
 try{for(const f of ['package.json','package-lock.json'])writeFileSync(join(temp,f),git('show',base+':'+f));const result=compare(JSON.parse(readFileSync(join(temp,'package-lock.json'))),JSON.parse(readFileSync('package-lock.json')),[audit(temp),audit(process.cwd())]);console.log(JSON.stringify({tool:'npm audit',base,scope:'root package-lock.json; current advisory union applied to both dependency trees',...result},null,2));if(result.critical.length)console.error('REVIEW REQUIRED: existing/current critical vulnerabilities',JSON.stringify(result.critical));return result.new.length?1:0;}finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{process.exitCode=run(process.argv[2]);}catch(e){console.error('Dependency scanner failed:',e.message);process.exitCode=2;}}
