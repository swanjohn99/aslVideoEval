import {readFile,writeFile,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {join,relative,resolve} from 'node:path';

// Derive the exact Classes shell dependency closure from the built assets.
// Preserve query strings used by the HTML/CSS, match browser URL clamping for
// relative imports (e.g. ../../shared/classes-data/ -> /shared/classes-data/),
// and include local worker entry points referenced with new URL(..., import.meta.url).
async function buildOffline(root='dist',page='classes'){
  const absRoot=await realpath(root);
  const origin='https://classes.invalid', urls=new Set(), scripts=new Set();
  const pathFor=url=>join(absRoot,new URL(url,origin).pathname);
  async function add(ref,from='/'+page){
    const url=new URL(ref,origin+from);
    if(url.origin!==origin||!['http:','https:'].includes(url.protocol))return;
    const key=url.pathname+url.search;
    if(urls.has(key))return;
    urls.add(key);
    const file=pathFor(key), content=await readFile(file);
    if(url.pathname.endsWith('.css')){
      for(const m of content.toString().matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/g))
        await add(m[1]||m[2],key);
    }
    if(/\.m?js$/.test(url.pathname))scripts.add(file);
  }
  const browserResolve={
    name:'classes-browser-resolve',
    setup(buildApi){
      buildApi.onResolve({filter:/^\.|^\//},args=>{
        if(!args.importer)return null;
        const relImporter=relative(absRoot,resolve(args.importer)).replaceAll('\\','/');
        if(relImporter.startsWith('..'))return null;
        const target=new URL(args.path,origin+'/'+relImporter);
        if(target.origin!==origin)return null;
        return {path:join(absRoot,target.pathname)};
      });
    }
  };
  const html=await readFile(join(absRoot,page==='studio'?'index.html':page+'.html'),'utf8');
  for(const m of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g))await add(m[1]);
  const processed=new Set();
  while([...scripts].some(s=>!processed.has(s))){
    const entryPoints=[...scripts].filter(s=>!processed.has(s));entryPoints.forEach(s=>processed.add(s));
    const result=await build({entryPoints,bundle:true,write:false,metafile:true,format:'esm',platform:'browser',outdir:join(absRoot,'__classes_graph'),plugins:[browserResolve]});
    for(const input of Object.keys(result.metafile.inputs)){
      const absInput=resolve(input);
      const relInput=relative(absRoot,absInput).replaceAll('\\','/');
      if(relInput.startsWith('..')||relInput==='')throw Error('Classes dependency outside built assets: '+input);
      const path='/'+relInput;
      urls.add(path);
      if(/\.m?js$/.test(path)){
        const source=await readFile(absInput,'utf8');
        for(const m of source.matchAll(/(?:from\s*|import\s*)['"]([^'"]+\?[^'"]+)['"]/g))if(m[1].startsWith('.')||m[1].startsWith('/'))await add(m[1],path);
        for(const m of source.matchAll(/new URL\(\s*['"]([^'"]+\.(?:m?js|css))['"]\s*,\s*import\.meta\.url\s*\)/g))await add(m[1],path);
      }
    }
  }
  const assets=[...urls].sort(), hash=createHash('sha256').update(html);
  for(const url of assets)hash.update(url).update(await readFile(pathFor(url)));
  let template=await readFile('scripts/classes-offline-sw-template.js','utf8');
  const prefix=page==='classes'?'clipresponse-classes2-shell-':'clipresponse-'+page+'-shell-';
  if(page!=='classes')template=template.replaceAll('clipresponse-classes2-shell-',prefix)
    .replaceAll('/classes','/'+page).replaceAll('Classes',page==='library'?'Library':'Studio');
  const releaseSource=assets.includes('/release-id.js')?await readFile(pathFor('/release-id.js'),'utf8'):'';
  const release=releaseSource.match(/RELEASE_ID\s*=\s*"([a-f0-9]{64})"/)?.[1]||null;
  template=template.replace('__SHELL_RELEASE__',JSON.stringify(release));
  hash.update(template);
  await writeFile(join(absRoot,page+'-offline-sw.js'),template.replace('__CLASSES_CACHE__',JSON.stringify(prefix+hash.digest('hex'))).replace('__CLASSES_ASSETS__',JSON.stringify(assets)));
  return assets;
}


export async function buildClassesOffline(root='dist'){
  const assets=await buildOffline(root,'classes');
  // Small test fixtures may contain only the Classes shell.
  const library=await readFile(join(root,'library.html')).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
  if(library)await buildOffline(root,'library');
  const studio=await readFile(join(root,'index.html')).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
  if(studio)await buildOffline(root,'studio');
  return assets;
}
