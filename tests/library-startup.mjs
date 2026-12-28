// Standalone Chromium measurement. Serve only the checkout's public modules on loopback.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
const {launchBrowser}=createRequire(import.meta.url)('../scripts/browser-launch.cjs');
const root=resolve(process.argv[2]||'.');
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  const file=resolve(root,path.startsWith('/shared/')?'.'+path:'web'+path);
  try{
    if(!['web','shared'].some(dir=>file.startsWith(resolve(root,dir)+'/')))throw Error();
    const data=await readFile(file);
    res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(file)]||'application/octet-stream');
    res.end(path==='/library.html'?String(data).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,''):data);
  }catch{res.writeHead(404).end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const browser=await launchBrowser(chromium);
try{
  console.log(browser.version());
  const page=await browser.newPage();
  page.on('pageerror',e=>console.error(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port+'/library.html');
  console.log('audit',await page.evaluate(async()=>{
    const {createClassesAdapter}=await import('/classes-data/classes-adapter.js');
    const {teacherClassNamespace}=await import('/classes-data/workspace-store.js');
    const {CloudflareStorage}=await import('/cloudflare-storage.js');
    const {createStandaloneResponseRequest}=await import('/response-library-adapter.js');
    const wait=()=>new Promise(done=>setTimeout(done,100));
    const result=[];
    for(let i=0;i<3;i++){
      let reads=0,first;
      const adapter=createClassesAdapter({namespace:teacherClassNamespace({accountId:crypto.randomUUID()}),
        store:{async hydrate(){reads++;return {classes:{},meta:{}};}},
        gate:{acquire:()=>true,snapshot:()=>({active:true}),release(){}},
        onChange:()=>{first??=performance.now()-start;},online:()=>false});
      const start=performance.now();
      await adapter.load();
      adapter.close();
      const snapshot={courses:[],assets:[]};
      const storage=new CloudflareStorage();
      storage.studentClassStore=storage.teacherClassStore={hydrate:async()=>snapshot,sync:async()=>{await wait();return snapshot;}};
      const teacher=performance.now();
      await storage.loadTeacherClassBlobs();
      const student=performance.now();
      await storage.loadStudentClassBlobs({sync:false});
      const response=performance.now();
      const request=createStandaloneResponseRequest({request:async()=>{await wait();return {state:{library:Array.from({length:60},(_,id)=>({id,title:'Feedback'}))}};}});
      await request('/api/teaching-library');
      result.push([reads,first,student-teacher,response-student,performance.now()-response]);
    }
    return result;
  }));
  for(const type of ['class','assignment','lesson','unit'])
  for(const size of type==='unit'?[5,60]:[60])for(const reader of [false,true])for(const mode of ['warm','offline','cold','slow','pending']){
    if(reader&&mode==='pending'||type!=='unit'&&(mode!=='warm'||reader))continue;
    const samples=[];
    for(let i=0;i<3;i++)samples.push(await page.evaluate(async({size,reader,mode,type,check})=>{
      const {createLibraryWorkspace,libraryNamespace}=await import('/classes-data/library-workspace.js');
      const {createIndexedClassStorage}=await import('/classes-data/workspace-store.js');
      const {mountLibraryClassesView}=await import('/classes-data/library-classes-controller.js');
      const post=Worker.prototype.postMessage;
      Worker.prototype.postMessage=function(message,...args){
        if(message.operation==='decodeLibraryEntry')decodes++;
        return post.call(this,message,...args);
      };
      const accountId=crypto.randomUUID();
      const storage=createIndexedClassStorage(libraryNamespace({accountId,type}),indexedDB,{recordStore:'libraryEntries'});
      const docs=new Map(),entries=[];
      let bytes=0,decodes=0,downloads=0,requests=0,reads=0,active=0,peak=0;
      for(let j=0;j<size;j++){
        const id='unit-'+j;
        const entry={id,title:'Sample '+j,revision:1,library_type:type,tags:[],favorite:false,
          items:Array.from({length:8},(_,k)=>({id:'item-'+k,slot_id:'slot-'+k,title:'Lesson '+k,type:'lesson',description:'Practice '.repeat(50)}))};
        if(type!=='unit'){
          delete entry.items;
          if(type==='class')entry.units=[];
          else entry.description='Practice '.repeat(50);
        }
        const data=new Uint8Array(await new Response(new Blob([JSON.stringify(entry)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
        bytes+=data.length;
        docs.set(id,{revision:1,type,bytes:data});
        entries.push({entry_id:id,revision:1,library_type:type});
        if(mode!=='cold')await storage.updateClass(id,()=>({id,...docs.get(id),...(mode==='pending'&&!j?{status:'pending',outbox:{id,save_id:'sample',revision:1,bytes:data}}:{})}));
      }
      const delay=ms=>new Promise(done=>setTimeout(done,ms));
      let cacheVisible;
      const visible=()=>document.querySelector('[data-entries]').textContent.includes('Sample');
      const ws=createLibraryWorkspace({accountId,type,storage:{...storage,readAll(...args){reads++;return storage.readAll(...args);}},
        canWrite:()=>!reader,online:()=>mode!=='offline',
        transport:{
          async manifest(){cacheVisible??=visible();requests++;await delay(mode==='slow'?600:20);return {library_revision:1,entries};},
          async read(id){downloads++;peak=Math.max(peak,++active);await delay(20);active--;return docs.get(id);},
          async commit(){cacheVisible=visible();await delay(600);throw Error('Upload unavailable');}
        }});
      document.querySelector('header')?.remove();
      Object.defineProperty(navigator,'onLine',{value:mode!=='offline',configurable:true});
      const start=performance.now();
      const view=mountLibraryClassesView({main:document.querySelector('main'),workspace:ws,type,routeType:'composition',accountId});
      const grid=document.querySelector('[data-entries]');
      while(!grid.textContent.includes('Sample')){
        if(performance.now()-start>15000)throw Error(document.querySelector('#notice').parentElement.textContent);
        await delay(5);
      }
      grid.getBoundingClientRect();
      const first=Math.round(performance.now()-start);
      while(view.isBusy()||document.querySelector('#refresh').disabled)await delay(5);
      const total=Math.round(performance.now()-start);
      const sample={first,total,bytes,decodes,downloads,requests,reads,peak};
      if(check){
        if(mode!=='cold'&&mode!=='offline'&&!cacheVisible)throw Error('Cache blocked on transport');
        if(requests!==Number(mode!=='offline')||downloads!==(mode==='cold'?size:0)||decodes!==size||peak>4)throw Error(JSON.stringify({mode,size,requests,downloads,decodes,peak}));
        if(mode==='warm'){
          await view.refresh();
          if(downloads||decodes!==size||requests!==2)throw Error('Redundant refresh work');
          const search=document.querySelector('#class-search');
          search.value='Sample 1';
          search.dispatchEvent(new Event('input'));
          if(grid.textContent.includes('Sample 0')||!grid.textContent.includes('Sample 1'))throw Error('Search failed');
          search.value='';
          search.dispatchEvent(new Event('input'));
        }
      }
      view.dispose();ws.close();Worker.prototype.postMessage=post;
      return sample;
    },{size,reader,mode,type,check:!process.argv[2]}));
    console.log(type,size,reader?'reader':'editor',mode,JSON.stringify(samples));
  }
  if(!process.argv[2])await page.evaluate(async()=>{
    const {createLibraryWorkspace}=await import('/classes-data/library-workspace.js');
    const {createMemoryClassStorage}=await import('/classes-data/workspace-store.js');
    const {mountLibraryClassesView}=await import('/classes-data/library-classes-controller.js');
    const accountId=crypto.randomUUID(),type='unit',id='draft';
    const storage=createMemoryClassStorage();
    const entry={id,title:'Video draft',library_type:type,revision:0,tags:[],favorite:false,items:[]};
    const media=Promise.withResolvers();
    const ws=createLibraryWorkspace({accountId,type,storage,decode:()=>entry,
      resolveMedia:(_entry,{wait})=>wait?media.promise:{ready:false},
      transport:{async manifest(){throw Error('Network unavailable');}}});
    document.querySelector('header')?.remove();
    const view=mountLibraryClassesView({main:document.querySelector('main'),workspace:ws,type,accountId});
    const start=performance.now();
    while(document.querySelector('#refresh').disabled){
      if(performance.now()-start>15000)throw Error('Refresh stalled');
      await new Promise(done=>setTimeout(done,5));
    }
    const grid=document.querySelector('[data-entries]');
    if(grid.textContent||document.querySelector('#error').hidden)throw Error('False empty state');
    await storage.updateClass(id,()=>({id,type,revision:0,bytes:new Uint8Array([1]),outbox:{id,save_id:'pending'},status:'pending'}));
    await view.refresh();
    if(!grid.textContent.includes(entry.title)||document.querySelector('#error').hidden)throw Error('Pending draft unavailable');
    media.resolve({ready:false});
    view.dispose();
    ws.close();
  });
}finally{await browser.close();server.close();}
