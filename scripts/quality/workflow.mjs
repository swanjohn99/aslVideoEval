import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync, mkdirSync, writeFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const config=JSON.parse(readFileSync(new URL('../../config/quality/workflow.json',import.meta.url)));
export function binary() {
  if(!['linux','win32'].includes(process.platform)||process.arch!=='x64') throw Error('Pinned actionlint bootstrap requires Linux or Windows amd64');
  const windows=process.platform==='win32', extension=windows?'zip':'tar.gz', executable=windows?'actionlint.exe':'actionlint';
  const dir=join(tmpdir(),'quality-actionlint-'+config.version+'-'+process.platform), path=join(dir,executable);
  mkdirSync(dir,{recursive:true});
  if(!existsSync(path)) {
    const archive=execFileSync('curl',['-fsSL','--max-time','60',`https://github.com/rhysd/actionlint/releases/download/v${config.version}/actionlint_${config.version}_${windows?'windows':'linux'}_amd64.${extension}`],{maxBuffer:8*1024*1024});
    if(createHash('sha256').update(archive).digest('hex')!==(windows?config.windowsSha256:config.sha256)) throw Error('actionlint checksum mismatch');
    const file=join(dir,'archive.'+extension);writeFileSync(file,archive);execFileSync('tar',['-xf',file,'-C',dir,executable]);
  }
  if(!execFileSync(path,['-version'],{encoding:'utf8'}).replaceAll('\r\n','\n').startsWith(config.version+'\n')) throw Error('Unexpected actionlint version');
  return path;
}
export function scan(source, scanner=binary()) {
  const result=spawnSync(scanner,['-shellcheck=','-pyflakes=','-format','{{json .}}','-'],{input:source,encoding:'utf8'});
  if(result.error||![0,1].includes(result.status)) throw Error('actionlint failed: '+(result.error?.message||result.stderr));
  if(result.status===1&&!result.stdout.trim()) throw Error('actionlint failed without diagnostics: '+result.stderr);
  const diagnostics=JSON.parse(result.stdout);if(!Array.isArray(diagnostics))throw Error('Invalid actionlint report');return diagnostics.map(f=>JSON.stringify([f.kind,f.message,source.split('\n')[f.line-1]?.trim()]));
}
export function compare(before,after) {const old=[...before];const added=after.filter(f=>{const i=old.indexOf(f);if(i<0)return true;old.splice(i,1);return false;});return {new:added,existing:after.length-added.length,resolved:old.length};}
export function run(base='HEAD') {
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8'});
 base=git('rev-parse','--verify',base+'^{commit}').trim();
 const files=new Set((git('ls-files','-z','.github/workflows')+git('ls-files','--others','--exclude-standard','-z','.github/workflows')).split('\0').filter(f=>/\.ya?ml$/.test(f)));
 const prior=new Set(git('ls-tree','-rz','--name-only',base).split('\0'));const report={tool:'actionlint',version:config.version,base,scope:[],new:[],existing:0,resolved:0};
 const scanner=binary();
 for(const f of files) {if(!existsSync(f))continue;const old=prior.has(f)?scan(git('show',base+':'+f),scanner):[];const result=compare(old,scan(readFileSync(f,'utf8'),scanner));report.scope.push(f);report.new.push(...result.new.map(x=>[f,x]));report.existing+=result.existing;report.resolved+=result.resolved;}
 if(!report.scope.length)throw Error('Empty workflow scope');console.log(JSON.stringify(report,null,2));return report.new.length?1:0;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{process.exitCode=run(process.argv[2]);}catch(e){console.error('Workflow scanner failed:',e.message);process.exitCode=2;}}
