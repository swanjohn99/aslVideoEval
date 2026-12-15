import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {HtmlValidate} from 'html-validate';
const config = JSON.parse(readFileSync(new URL('../../config/quality/html.json', import.meta.url)));
export async function scanHtml(source) {
  const result = await new HtmlValidate(config).validateString(source.replace(/html-validate-/g, 'quality-check-'));
  return result.results.flatMap(r => r.messages.map(m => ({rule:m.ruleId, message:m.message, line:m.line, column:m.column})));
}
export function findingKeys(source, findings) {
  const lines = source.split('\n');
  return findings.map(f => JSON.stringify([f.rule, f.message, lines[f.line-1]?.trim()]));
}
export function compare(source, oldSource, current, prior) {
  const remaining = findingKeys(oldSource, prior);
  return current.filter((f,i) => {
    const index = remaining.indexOf(findingKeys(source,current)[i]);
    if(index < 0) return true;
    remaining.splice(index,1);
    return false;
  });
}
export async function runMarkup(scan, extension, base = process.argv[2] || 'HEAD') {
  const git = (...args) => execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024});
  base = git('rev-parse','--verify',base+'^{commit}').trim();
  const previous = new Set(git('ls-tree','-rz','--name-only',base).split('\0'));
  const tracked = git('ls-files','-z').split('\0');
  const untracked = git('ls-files','--others','--exclude-standard','-z').split('\0');
  const renames = new Map();
  const changes = git('diff','--name-status','-z','--find-renames',base).split('\0');
  for(let i=0;i<changes.length;) {
    const status=changes[i++];
    if(!status) break;
    const from=changes[i++];
    if(status.startsWith('R')) renames.set(changes[i++],from);
  }
  let existing=0, fresh=0, resolved=0, scanned=0;
  for(const file of new Set([...tracked,...untracked])) {
    if(!file.startsWith('web/') || !file.endsWith(extension) || /(^|\/)(vendor|dist|build)\//.test(file) || /\.min\./.test(file)) continue;
    let source;
    try {source=readFileSync(file,'utf8');} catch(error) {if(error.code==='ENOENT') continue; throw error;}
    const oldPath=renames.get(file)||file;
    const oldSource=previous.has(oldPath)?git('show',base+':'+oldPath):'';
    const current=await scan(source), prior=oldSource?await scan(oldSource):[];
    const added=compare(source,oldSource,current,prior);
    scanned++; fresh+=added.length; existing+=current.length-added.length;
    resolved+=prior.length-(current.length-added.length);
    for(const f of added) console.error(`${file}:${f.line}:${f.column} ${f.rule}: ${f.message}`);
  }
  const currentPaths=new Set([...tracked,...untracked]);
  const renamedPaths=new Set(renames.values());
  for(const file of previous) {
    if(currentPaths.has(file) || renamedPaths.has(file) || !file.startsWith('web/') || !file.endsWith(extension) || /(^|\/)(vendor|dist|build)\//.test(file) || /\.min\./.test(file)) continue;
    resolved+=(await scan(git('show',base+':'+file))).length;
  }
  console.log(JSON.stringify({tool:extension,base,scanned,new:fresh,existing,resolved}));
  if(!scanned) throw new Error('Scanner scope is empty');
  if(fresh) process.exitCode=1;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await runMarkup(scanHtml,'.html');} catch(error) {console.error('HTML scanner failed:',error);process.exitCode=2;}
}
