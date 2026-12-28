import {removeSnapshot} from '../remove-snapshot.mjs';
import ts from 'typescript';
import {boundaries} from './module-scope.mjs';
import {readFileSync, readdirSync, mkdtempSync, symlinkSync} from 'node:fs';
import {resolve, relative, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const canonicalPath = path => resolve(path).replaceAll('\\', '/');
const config = JSON.parse(readFileSync(new URL('../../config/quality/types.json', import.meta.url)));
function filesUnder(root) {
  try { return readdirSync(root, {withFileTypes:true}).flatMap(e => e.isDirectory() ? filesUnder(resolve(root,e.name)) : /\.js$/.test(e.name) ? [resolve(root,e.name)] : []); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
export function scan(root, settings = config) {
  const all = settings.roots.flatMap(p => filesUnder(resolve(root,p))).map(canonicalPath);
  const scope = new Set(settings.entries.map(p => canonicalPath(resolve(root,p))));
  const imports = new Map(all.map(file => [file, ts.preProcessFile(readFileSync(file,'utf8'),true,true).importedFiles.map(i => canonicalPath(resolve(dirname(file),i.fileName)))]));
  let changed = true;
  while (changed) { changed = false; for (const [file,deps] of imports) if (!scope.has(file) && deps.some(d=>scope.has(d))) {scope.add(file);changed=true;} }
  const parsed = ts.convertCompilerOptionsFromJson(settings.compilerOptions,root);
  if (parsed.errors.length) throw Error(ts.flattenDiagnosticMessageText(parsed.errors[0].messageText,' '));
  // A sibling .d.ts or .ts can otherwise silently replace the JS contract for callers.
  for (const entry of settings.entries.filter(file => Object.hasOwn(boundaries, file))) {
    const target = ts.resolveModuleName('./' + entry, resolve(root, 'caller.js'), parsed.options, ts.sys).resolvedModule;
    if (!target || canonicalPath(target.resolvedFileName) !== canonicalPath(resolve(root, entry))) {
      throw Error('Missing or shadowed module contract: ' + entry);
    }
  }
  const program = ts.createProgram([...scope],parsed.options);
  const findings = ts.getPreEmitDiagnostics(program).filter(d=>!d.file || scope.has(canonicalPath(d.file.fileName))).map(d=>{
    const file = d.file ? relative(root,d.file.fileName).replaceAll('\\','/') : '<compiler>';
    const source = d.file;
    let node = source;
    function visit(n) { if (d.start >= n.getStart(source) && d.start < n.getEnd()) {node=n;ts.forEachChild(n,visit);} }
    if (source && d.start !== undefined) ts.forEachChild(source,visit);
    const anchor = node?.getText(source).replace(/\s+/g,' ') || '';
    const owners = [];
    for (let parent = node; parent; parent = parent.parent) {
      if ((ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name) owners.unshift(parent.name.getText(source));
    }
    return {file,code:d.code,message:ts.flattenDiagnosticMessageText(d.messageText,' ').replaceAll(canonicalPath(root),'<root>').replaceAll(root,'<root>'),anchor,owner:owners.join('/'),line:source && d.start !== undefined ? source.getLineAndCharacterOfPosition(d.start).line+1:0};
  });
  return {scope:[...scope].map(f=>relative(root,f).replaceAll('\\','/')),findings};
}
export function compare(before, after, renames = new Map()) {
  const key = f => JSON.stringify([renames.get(f.file)||f.file,f.code,f.message,f.anchor,f.owner]);
  const old = before.map(key);
  const added=[];
  for (const f of after) {const i=old.indexOf(key(f));if(i<0)added.push(f);else old.splice(i,1);}
  return {added,existing:after.length-added.length,resolved:old.length};
}
export function run(base='HEAD',root=process.cwd()) {
  const git=(...args)=>execFileSync('git',args,{cwd:root,maxBuffer:64*1024*1024});
  const sha=git('rev-parse','--verify',base+'^{commit}').toString().trim();
  const temp=mkdtempSync(resolve(tmpdir(),'quality-types-'));
  try {
    execFileSync('tar',['-x','-C',temp],{input:git('-c', 'core.autocrlf=false', 'archive',sha)});
    symlinkSync(resolve(root,'node_modules'),resolve(temp,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
    const before=scan(temp),after=scan(root);
    const renames=new Map(git('diff','--name-status','--find-renames',sha).toString().trim().split('\n').filter(l=>l.startsWith('R')).map(l=>l.split('\t').slice(1)));
    const result=compare(before.findings,after.findings,renames);
    console.log(JSON.stringify({tool:'typescript',version:ts.version,base:sha,scope:after.scope,...result},null,2));
    return result.added.length ? 1 : 0;
  } finally {removeSnapshot(temp);}
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {process.exitCode=run(process.argv[2]);} catch(error) {console.error('Type scanner failed:',error.message);process.exitCode=2;}
}
