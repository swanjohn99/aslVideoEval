import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const evaluation='web/teacher-studio-evaluation.js';
const app='web/app.js';
const library='web/teaching-library.js';

// Each pattern is a single statement or the opening of a guarded block.
export const controls={
  'evaluation-choose':[evaluation,/chooseLibrary\?\.\(entry=>\{/, 'return;'],
  'evaluation-save':[evaluation,/saveLibrary\??\.?\((?:clip|item\.clips\[0\]),item\.note\|\|''\);/, 'void 0;'],
  'studio-choose':[app,/openSharedResponseLibrary\(\{select:true,onChoose:entry=>\{/, 'return;'],
  'studio-save':[app,/(?:return )?openSharedResponseLibrary\(\{initial:\{title:clip\.title/, 'return false;'],
  'shared-open':[app,/return sharedResponseLibrary\.open\('response',\{select,navigate:false,initial\}\)!==false;/, 'return false;'],
  'library-open':[library,/onOpen\?\.\(\{type,selecting:choosing,navigate\}\);/, 'return;'],
  'authoring-back':['web/studio-authoring.js',/else exit\(\);/, 'else return;'],
  'outer-dialog':[app,/openDialog\('shared-response-library-dialog'\);/, 'return;']
};

export function injectedRead(root,key) {
  const control=controls[key];
  if(!control)throw Error('Unknown #659 mutation '+key);
  const [file,pattern,replacement]=control;
  const target=resolve(root,file),original=readFileSync(target,'utf8');
  const matches=[...original.matchAll(new RegExp(pattern.source,'g'))];
  if(matches.length!==1)throw Error('Expected one #659 mutation anchor, got '+matches.length+' for '+key);
  let changed;
  if(key==='studio-save')changed=original.replace(pattern,match=>replacement+'\n  '+match);
  else if(key==='evaluation-choose'||key==='studio-choose')changed=original.replace(pattern,match=>replacement+'\n    '+match);
  else changed=original.replace(pattern,replacement);
  if(file!==app)registerHooks({load(url,context,next){
    const loaded=next(url,context);
    if(url.startsWith('file:')&&fileURLToPath(url)===target)return {...loaded,source:changed};
    return loaded;
  }});
  console.log('#659 mutation applied once: '+key);
  return path=>resolve(root,path)===target ? changed : readFileSync(resolve(root,path),'utf8');
}
