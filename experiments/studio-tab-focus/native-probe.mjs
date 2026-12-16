// Native desktop control: no Playwright connection or DevTools focus emulation.
import {createServer} from 'node:http';
import {spawn, execFileSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';

const worker = `
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('message', e => e.waitUntil((async () => {
  const result = {};
  try {
    const clients = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const target = clients.find(c => new URL(c.url).pathname === '/studio');
    result.clients = clients.map(c => ({url:c.url, focused:c.focused, visibility:c.visibilityState}));
    if (!target) throw new Error('Studio not found');
    target.postMessage({request:'assignment-123'});
    const focused = await target.focus();
    result.focus = {focused:focused.focused, visibility:focused.visibilityState};
  } catch(error) { result.error = {name:error.name, message:error.message}; }
  e.source.postMessage({result});
})()));
`;
const page = `<!doctype html><meta charset="utf-8"><title>Native focus probe</title>
<style>html,body,button{margin:0;width:100%;height:100%;}button{font-size:32px;}</style>
<button>Open Studio</button>
<script>
const role = location.pathname.slice(1);
const params = new URLSearchParams(location.search);
const mode = params.get('mode');
const id = params.get('id');
document.title = 'Native focus probe ' + id + ' ' + role;
let received = false, result = null, clicked = false, activation = null, requestActivation = null, ready = false;
let sequence = 0;
function send(event) {
  fetch('/report', {method:'POST', body:JSON.stringify({id,role,sequence:++sequence,event,
    focus:document.hasFocus(), visibility:document.visibilityState, opener:!!window.opener,
    received,result,clicked,activation,requestActivation,ready})}).catch(()=>{});
}
for(const event of ['focus','blur','visibilitychange']) {
  (event==='visibilitychange'?document:window).addEventListener(event,()=>send(event));
}
const channel=new BroadcastChannel('native-probe');
navigator.serviceWorker.addEventListener('message',e=>{
  if(e.data.request) received=true;
  if(e.data.result) result=e.data.result;
  send('worker-message');
});
if(role==='studio'){
  window.name='independent-studio';
  document.querySelector('button').textContent='Studio';
  channel.onmessage=()=>{received=true;window.focus();send('broadcast');};
  ready=true;
} else {
  (async()=>{
    try{
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      if(!navigator.serviceWorker.controller) await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
      ready=true;
    }catch(e){result={setupError:String(e)};}
    send('ready');
  })();
  function askWorker(){
    requestActivation=navigator.userActivation.isActive;
    navigator.serviceWorker.controller.postMessage({request:'assignment-123'});
    send('worker-request');
  }
  document.querySelector('button').onclick=()=>{
    clicked=true; activation=navigator.userActivation.isActive;
    if(mode==='worker-immediate') askWorker();
    if(mode==='worker-expired') setTimeout(askWorker,7000);
    if(mode==='broadcast') channel.postMessage({request:'assignment-123'});
    if(mode==='named'){
      const tab=window.open('','independent-studio');
      let targetUrl = null;
      try { targetUrl = tab?.location.href ?? null; } catch { /* inaccessible target */ }
      tab?.focus(); result={handle:!!tab,targetUrl,originalStudio:targetUrl?.includes('/studio?id='+id)??false};
    }
    send('click');
  };
}
setInterval(()=>send('sample'),250);
send('load');
</script>`;
const events=[];
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.url==='/sw.js'){res.setHeader('Content-Type','application/javascript');res.end(worker);return;}
  if(req.url==='/report' && req.method==='POST'){
    let body='';for await(const chunk of req) body+=chunk;
    try{events.push(JSON.parse(body));}catch{}
    res.end('ok');return;
  }
  res.setHeader('Content-Type','text/html');res.end(page);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const x=(...args)=>execFileSync('xdotool',args,{timeout:10000,encoding:'utf8'}).trim();
const latest=(id,role)=>events.filter(e=>e.id===id&&e.role===role).sort((a,b)=>a.sequence-b.sequence).at(-1);
async function until(fn,ms=15000){
  const stop=Date.now()+ms;
  while(Date.now()<stop){const v=fn();if(v)return v;await delay(100);}
  throw new Error('Timed out waiting for browser observation');
}
const rows=[];
try{
  for(const mode of ['noop','worker-immediate','worker-expired','broadcast','named']){
    for(let trial=1;trial<=3;trial++){
      const id=mode+'-'+trial;
      const profile=await mkdtemp(join(tmpdir(),'native-focus-'));
      const result={mode,trial};
      const browser=spawn(chromium.executablePath(),['--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check','--disable-search-engine-choice-screen','--start-maximized','--user-data-dir='+profile,origin+'/studio?id='+id],{stdio:'ignore'});
      try{
        await until(()=>latest(id,'studio')?.ready);
        const wid=await until(()=>{
          try { return x('search','--onlyvisible','--name','Native focus probe '+id+' studio').split('\n').at(-1); }
          catch { return null; } // Chrome may report page readiness before X11 exposes its title.
        },20000);
        x('windowactivate','--sync',wid);
        x('mousemove','500','400','click','1');
        await until(()=>latest(id,'studio')?.focus && latest(id,'studio')?.visibility==='visible');
        result.calibrationStudio=latest(id,'studio');
        x('key','ctrl+t');
        x('type','--clearmodifiers',origin+'/launcher?id='+id+'&mode='+mode);
        x('key','Return');
        await until(()=>latest(id,'launcher')?.ready);
        await until(()=>latest(id,'studio')?.visibility==='hidden' && !latest(id,'studio')?.focus && latest(id,'launcher')?.focus && latest(id,'launcher')?.visibility==='visible');
        result.before={studio:latest(id,'studio'),launcher:latest(id,'launcher')};
        x('mousemove','500','400','click','1'); // actual experiment click
        await until(()=>events.some(e=>e.id===id&&e.role==='launcher'&&e.clicked));
        const click=events.find(e=>e.id===id&&e.role==='launcher'&&e.clicked);
        if(mode.startsWith('worker')) {
          await until(()=>latest(id,'launcher')?.result && latest(id,'studio')?.received,20000);
        } else if(mode==='broadcast') {
          await until(()=>latest(id,'studio')?.received);
        } else if(mode==='named') {
          await until(()=>latest(id,'launcher')?.result);
        }
        await delay(2000);
        result.after={studio:latest(id,'studio'),launcher:latest(id,'launcher')};
        result.valid=Boolean(result.before.studio?.visibility==='hidden'&&!result.before.studio?.focus
          && result.before.launcher?.visibility==='visible'&&result.before.launcher?.focus
          && result.calibrationStudio.opener===false&&click.activation===true
          && (mode!=='worker-expired'||result.after.launcher?.requestActivation===false)
          && (mode!=='worker-immediate'||result.after.launcher?.requestActivation===true));
        result.foregroundObserved=Boolean(result.after.studio?.focus&&result.after.studio?.visibility==='visible'
          && !result.after.launcher?.focus&&result.after.launcher?.visibility==='hidden');
        // Positive control AFTER the observation: a native tab selection must foreground Studio.
        x('windowactivate','--sync',wid);
        x('key','ctrl+1');
        await until(()=>latest(id,'studio')?.focus && latest(id,'studio')?.visibility==='visible');
        result.positiveControl=true;
        result.outcome=!result.valid?'inconclusive':result.foregroundObserved?'foreground-observed':'not-foregrounded';
      }catch(e){result.error=String(e.stack||e);result.outcome='harness-error';}
      finally{
        if(browser.exitCode===null && browser.signalCode===null) {
          const closed=new Promise(resolve=>browser.once('exit',resolve));
          browser.kill('SIGTERM');
          await Promise.race([closed,delay(3000)]);
          if(browser.exitCode===null && browser.signalCode===null) browser.kill('SIGKILL');
        }
        await delay(500);
        await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
      }
      rows.push(result);console.log(JSON.stringify(result));
    }
  }
}finally{
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  await writeFile('native-focus-results.json',JSON.stringify({rows,events},null,2));
}
const summary=['# Native Chromium / Xvfb + Openbox','',
  '| Method | Trial | Valid | Message | Foreground | API error | Outcome |','|---|---:|---|---|---|---|---|',
  ...rows.map(r=>'| '+[r.mode,r.trial,r.valid??false,r.after?.studio?.received??false,r.foregroundObserved??false,r.after?.launcher?.result?.error?.name??'-',r.outcome].join(' | ')+' |')].join('\n');
await writeFile('native-focus-summary.md',summary+'\n');
if(rows.some(r=>r.outcome==='harness-error'||!r.valid)) process.exitCode=1;
