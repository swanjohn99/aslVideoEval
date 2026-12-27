// Diagnostic only. No execution path consumes these suggestions.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {posix} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {parse} from 'yaml';
import {plan, validationPlan} from './preflight-plan.mjs';
import {originalCommands} from './original-test-integrity.mjs';

const hash = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function trace(commands,files,scripts) {
  const dependencies=new Set();
  const expanded=new Set();
  const gaps=new Set();
  function visit(file) {
    if(dependencies.has(file)) return;
    if(!Object.hasOwn(files,file)) {
      gaps.add('missing dependency '+file);
      return;
    }
    dependencies.add(file);
    if(!/\.[cm]?js$/.test(file)) return;
    const source=files[file];
    if(/\b(?:require|import)\s*\(\s*(?!\s*['"])|\b(?:readFileSync|readFile|fetch|globSync|Worker|URL)\s*\(/.test(source))
      gaps.add('runtime dependency '+file);
    for(const {fileName} of ts.preProcessFile(source,true,true).importedFiles) {
      if(fileName.startsWith('.')) visit(posix.join(posix.dirname(file),fileName));
      else if(!fileName.startsWith('node:')) gaps.add('external import '+file);
    }
  }
  function expand(command) {
    if(expanded.has(command)) return;
    expanded.add(command);
    for(const part of command.split(' && ')) {
      const script=/^npm run ([\w:-]+)(?: -- .*)?$/.exec(part)?.[1];
      if(script && Object.hasOwn(scripts,script)) {
        expand(scripts[script]);
        continue;
      }
      if(!/^node --test(?: tests\/[\w./-]+\.test\.[cm]?js)+$/.test(part)) gaps.add('opaque command '+part);
      for(const [root] of part.matchAll(/tests\/[\w./-]+\.test\.[cm]?js\b/g)) visit(root);
    }
  }
  commands.forEach(expand);
  const paths=[...dependencies].sort();
  if(!paths.length) gaps.add('no test roots');
  return {paths,gaps:[...gaps].sort(),digest:hash([commands,[...expanded],paths.map(p=>[p,files[p]])])};
}

export function impact({files,scripts,suites,paths,forceFull=false}) {
  const names=Object.keys(suites).sort();
  const groups=Object.fromEntries(names.map(name=>[name,trace(suites[name],files,scripts)]));
  const reasons=new Set();
  if(forceFull) reasons.add('forced');
  if(!names.length || !paths.length) reasons.add('missing inventory or empty change');
  for(const name of names) if(groups[name].gaps.length) reasons.add('incomplete graph '+name);
  const affected=new Set();
  for(const {path,status,before,after} of paths) {
    if(status!=='M' || (before && (before!=='100644' || after!==before)) ||
       !/^(shared|tests|web)\/.+\.(?:[cm]?js|json)$/.test(path) ||
       /(?:help-content|auth|permission|policy|generated|service-worker|config)/i.test(path))
      reasons.add('critical or structural change '+path);
    const matches=names.filter(name=>groups[name].paths.includes(path));
    if(!matches.length) reasons.add('unmapped '+path);
    matches.forEach(name=>affected.add(name));
  }
  const full=reasons.size>0;
  const direct=[...affected].sort();
  return {full,reasons:[...reasons],groups,direct,suggested:full?names:direct,mandatory:names};
}

const fields=['base','policy','toolchain','os','browser','runner','lockfile','environment','trust','repository','context'];
const present=value=>typeof value==='string' && value.trim().length>0;

// Only a protected observer can supply lookup. Never accept a provider from CLI input.
export function shadow(report,inputs,checks,lookup) {
  const complete=[...fields,'candidate'].every(field=>present(inputs[field])) &&
    ['candidate','original'].includes(inputs.context) &&
    report.mandatory.every(name=>typeof checks[name]?.passed==='boolean');
  const missedFailures=report.mandatory.filter(name=>!report.suggested.includes(name) && checks[name]?.passed===false);
  let potentialMs=0;
  const decisions=report.mandatory.map(name=>{
    const key=hash([name,report.groups[name].digest,...fields.map(field=>inputs[field])]);
    const decision={name,key,candidate:inputs.candidate,action:'run'};
    if(!complete || report.full || /live|manual|random|stress|nondeterministic/i.test(name)) return decision;
    try {
      const entry=lookup?.(key);
      if(entry?.key===key && entry.stale!==true && entry.cancelled!==true && entry.result==='success' && entry.trust===inputs.trust && present(entry.run)) {
        decision.run=entry.run;
        decision.discrepancy=!checks[name].passed;
        const duration=checks[name].durationMs;
        if(!decision.discrepancy && Number.isFinite(duration) && duration>0) potentialMs+=duration;
      }
    } catch { decision.unavailable=true; }
    return decision;
  });
  const hits=decisions.filter(d=>d.run && !d.discrepancy).length;
  return {complete,decisions,missedFailures,hitRate:hits/(decisions.length||1),potentialMs,savedMs:0};
}

function inspect(base,forceFull) {
  const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:32*1024*1024});
  if(git('status','--porcelain')) throw Error('Use a clean checkout for the diagnostic.');
  const head=git('rev-parse','HEAD').trim();
  const comparison=validationPlan(git('rev-parse','--verify','--end-of-options',base+'^{commit}').trim(),head);
  const workflow=parse(readFileSync('.github/workflows/pr-acceptance.yml','utf8'));
  const suites=Object.fromEntries(plan(workflow,originalCommands));
  const {scripts}=JSON.parse(readFileSync('package.json','utf8'));
  const files={};
  for(const row of git('ls-files','-s','-z').split('\0')) {
    const path=/^100644 [a-f0-9]+ 0\t((?:tests|web|shared|cloudflare)\/.+\.(?:[cm]?js|json))$/.exec(row)?.[1];
    if(path) files[path]=readFileSync(path,'utf8');
  }
  const report=impact({files,scripts,suites,paths:comparison.paths,forceFull});
  if(head!==git('rev-parse','HEAD').trim() || git('status','--porcelain')) throw Error('Checkout moved');
  return {comparison,report};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [base='origin/main',...args]=process.argv.slice(2);
  const output=inspect(base,args.includes('--force-full'));
  const file=args.find(arg=>arg.startsWith('--results='))?.slice(10);
  if(file) {
    const {head,base:testedBase,checks}=JSON.parse(readFileSync(file,'utf8'));
    if(head!==output.comparison.head || testedBase!==output.comparison.base) throw Error('Stale full run');
    output.missedFailures=output.report.mandatory.filter(name=>
      checks[name]?.passed===false && !output.report.suggested.includes(name));
    output.missing=output.report.mandatory.filter(name=>typeof checks[name]?.passed!=='boolean');
  }
  console.log(JSON.stringify(output,null,2));
}
