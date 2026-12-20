import {execFileSync, spawnSync} from 'node:child_process';
import {readFileSync, mkdirSync, writeFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const config=JSON.parse(readFileSync(new URL('../../config/quality/workflow.json',import.meta.url)));
const targets={
  'linux:x64':{os:'linux',arch:'amd64',ext:'tar.gz',exe:'actionlint',sha:'sha256'},
  'win32:x64':{os:'windows',arch:'amd64',ext:'zip',exe:'actionlint.exe',sha:'windowsSha256'},
  'darwin:arm64':{os:'darwin',arch:'arm64',ext:'tar.gz',exe:'actionlint',sha:'darwinArm64Sha256'},
  'darwin:x64':{os:'darwin',arch:'amd64',ext:'tar.gz',exe:'actionlint',sha:'darwinAmd64Sha256'}
};
export function binary() {
  const target=targets[process.platform+':'+process.arch];
  if(!target) throw Error('Pinned actionlint bootstrap requires Linux amd64, Windows amd64, or macOS arm64/amd64');
  const dir=join(tmpdir(),'quality-actionlint-'+config.version+'-'+process.platform+'-'+process.arch), path=join(dir,target.exe);
  mkdirSync(dir,{recursive:true});
  if(!existsSync(path)) {
    const archive=execFileSync('curl',['-fsSL','--max-time','60',`https://github.com/rhysd/actionlint/releases/download/v${config.version}/actionlint_${config.version}_${target.os}_${target.arch}.${target.ext}`],{maxBuffer:8*1024*1024});
    if(createHash('sha256').update(archive).digest('hex')!==config[target.sha]) throw Error('actionlint checksum mismatch');
    const file=join(dir,'archive.'+target.ext);writeFileSync(file,archive);execFileSync('tar',['-xf',file,'-C',dir,target.exe]);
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
