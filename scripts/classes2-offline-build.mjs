import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {join,relative,resolve} from 'node:path';

// Derive the exact Classes2 shell dependency closure from the built assets.
// Preserve query strings used by the HTML/CSS, match browser URL clamping for
// relative imports (e.g. ../../shared/classes-data/ -> /shared/classes-data/),
// and include local worker entry points referenced with new URL(..., import.meta.url).
export async function buildClasses2Offline(root='dist'){
  const absRoot=resolve(root);
  const origin='https://classes2.invalid', urls=new Set(), scripts=new Set();
  const pathFor=url=>join(absRoot,new URL(url,origin).pathname);
  async function add(ref,from='/classes2'){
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
    name:'classes2-browser-resolve',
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
  const html=await readFile(join(absRoot,'classes2.html'),'utf8');
  for(const m of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g))await add(m[1]);
  const processed=new Set();
  while([...scripts].some(s=>!processed.has(s))){
    const entryPoints=[...scripts].filter(s=>!processed.has(s));entryPoints.forEach(s=>processed.add(s));
    const result=await build({entryPoints,bundle:true,write:false,metafile:true,format:'esm',platform:'browser',outdir:join(absRoot,'__classes2_graph'),plugins:[browserResolve]});
    for(const input of Object.keys(result.metafile.inputs)){
      const absInput=resolve(input);
      const relInput=relative(absRoot,absInput).replaceAll('\\','/');
      if(relInput.startsWith('..')||relInput==='')throw Error('Classes2 dependency outside built assets: '+input);
      const path='/'+relInput;
      urls.add(path);
      if(/\.m?js$/.test(path)){
        const source=await readFile(absInput,'utf8');
        for(const m of source.matchAll(/new URL\(\s*['"]([^'"]+\.(?:m?js|css))['"]\s*,\s*import\.meta\.url\s*\)/g))await add(m[1],path);
      }
    }
  }
  const assets=[...urls].sort(), hash=createHash('sha256').update(html);
  for(const url of assets)hash.update(url).update(await readFile(pathFor(url)));
  const template=await readFile('scripts/classes2-offline-sw-template.js','utf8');
  hash.update(template);
  await writeFile(join(absRoot,'classes2-offline-sw.js'),template.replace('__CLASSES2_CACHE__',JSON.stringify('clipresponse-classes2-shell-'+hash.digest('hex'))).replace('__CLASSES2_ASSETS__',JSON.stringify(assets)));
  return assets;
}
