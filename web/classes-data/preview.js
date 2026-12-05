import {createWorkspaceStore} from './workspace-store.js';
import {createClassesAdapter} from './classes-adapter.js';
import {request,createPreviewTransport,preparePreviewSave} from './preview-transport.js';
const $=id=>document.getElementById(id),notice=message=>{$('notice').textContent=message;};
let adapter,busy=false,latest=null;
const comparison=new URL(location.href).searchParams.get('comparison');
function button(label,handler){const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();run(handler);});return b;}
async function run(fn){if(busy)return;busy=true;try{await fn();}catch(e){notice(e.message);}finally{busy=false;if(latest)render(latest);}}
async function create(kind,parent){const title=prompt('Name of '+kind);if(title?.trim())await adapter.edit({type:'create',kind,...(parent?{target_id:parent}:{}),entity:{title:title.trim()}});}
async function rename(entity){const title=prompt('Rename',entity.title||entity.name);if(title?.trim())await adapter.edit({type:'rename',target_id:entity.id,title});}
function render(s){
  latest=s;const courses=s.dashboard?.classes_teaching||[];
  const edit=s.editable&&!busy&&!comparison;
  $('add').hidden=!s.dashboard;$('add').disabled=!edit;
  $('save').hidden=!s.dashboard||s.readOnly;$('save').disabled=busy||(!s.dirty&&!s.pending)||['conflict','rejected','reviewing'].includes(s.status);
  $('refresh').hidden=!s.dashboard;$('refresh').disabled=busy;
  $('compare').hidden=s.status!=='conflict';$('review').hidden=s.status!=='conflict'&&s.status!=='reviewing';
  $('correct').hidden=s.status!=='rejected';
  notice('Workspace: '+s.status+(s.dirty?' · local changes not yet confirmed by server':'')+(s.readOnly?' · read-only tab':''));
  const q=$('search').value.trim().toLowerCase(),container=$('classes');container.replaceChildren();
  const expanded=new Set();
  for(const c of courses){
    if(q&&!JSON.stringify(c).toLowerCase().includes(q))continue;
    const archived=c.status==='past'||c.status==='archived';
    const article=document.createElement('article'),heading=document.createElement('h2');heading.textContent=c.name;
    const editable=edit&&!archived;
    const meta=document.createElement('span');meta.className='state';meta.textContent=c.status;heading.append(meta);
    if(editable)heading.append(button('Rename',()=>rename(c)),button('+ Unit',()=>create('unit',c.id)));
    article.append(heading);
    for(const u of c.units||[]){
      const details=document.createElement('details');details.open=true;
      const summary=document.createElement('summary');summary.textContent=u.name;
      if(editable)summary.append(button('Rename',()=>rename(u)),button('+ Lesson',()=>create('lesson',u.id)),button('+ Assignment',()=>create('assignment',u.id)));
      details.append(summary);
      for(const item of u.content_items||[]){
        const row=document.createElement('div');row.className='item';row.textContent=(item.type==='lesson'?'Lesson: ':'Assignment: ')+item.name;
        if(editable)row.append(button('Rename',()=>rename(item)));
        details.append(row);
      }article.append(details);
    }container.append(article);
  }
  if(!container.children.length){const p=document.createElement('p');p.textContent=q?'No matching classes.':'No classes yet. Create a synthetic class to start testing.';container.append(p);}
}
async function start(){
  const status=await request('/status');$('tools').hidden=false;
  if(!status.initialized){$('init').hidden=false;notice('No isolated workspace exists yet. Initialize it to start.');return;}
  $('init').hidden=true;
  const namespace={environment:'staging-classes2',origin:location.origin,accountId:status.account_id,fixture:'basic',schema:1};
  const store=createWorkspaceStore(namespace);
  adapter=createClassesAdapter({namespace,store,transport:createPreviewTransport(),prepareSave:preparePreviewSave,comparisonGeneration:comparison,onChange:render,onError:e=>notice(e.message),openTab:url=>window.open(url,'_blank','noopener')});
  await adapter.load();
}
$('init').onclick=()=>run(async()=>{await request('/bootstrap',{});await start();});
$('add').onclick=()=>run(()=>create('class'));
$('save').onclick=()=>run(()=>adapter.save());
$('refresh').onclick=()=>run(()=>adapter.refresh());
$('compare').onclick=()=>run(()=>adapter.openComparison());
$('review').onclick=()=>run(async()=>{const revision=latest.conflict?.current_revision;if(Number.isInteger(revision)&&confirm('Confirm that you have reviewed the conflicting saved revision. Save your local snapshot against revision '+revision+'?'))await adapter.saveAnyway(revision);});
$('correct').onclick=()=>run(()=>adapter.correctRejected());
$('search').oninput=()=>{if(latest)render(latest);};
window.addEventListener('online',()=>{if(adapter)run(()=>adapter.refresh());});
window.addEventListener('pagehide',()=>adapter?.close());
run(start);
