import {createWorkspaceStore} from './workspace-store.js';
import {createClassesAdapter} from './classes-adapter.js';
import {request,createPreviewTransport,preparePreviewSave} from './preview-transport.js';
import {createClassOrganizer} from '../class-organizer-ui.js';
import {browserSortHeader,contentKindIcon,decorateMenuIcons,renderBrowserRows,jumpToClassYear,decorateTeacherContentRow} from '../class-browser.js';
import {searchTeachingClasses,branchExpanded,setBranchExpanded,findCurrentClassNameMatch} from '../cloud-portal-order.js';
import {createSliderPeriod} from '../schedule-period-fields.js';
import {scheduleDate,scheduleTimestamp} from '../schedule-dates.js';
import {lifecycleDate} from '../schedule-summary.js';

const $=id=>document.getElementById(id);
const el=(tag,cls='',value='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value)n.textContent=value;return n;};
const notice=message=>{$('notice').textContent=message;};
const saveStatus=el('div','classes2-save-status');
saveStatus.setAttribute('role','status');saveStatus.setAttribute('aria-live','polite');
$('save').before(saveStatus);
const saveLabel=el('span'),saveTime=el('small');saveStatus.append(saveLabel,saveTime);
const error=message=>{$('error').textContent=message||'';$('error').hidden=!message;};
const comparison=new URL(location.href).searchParams.get('comparison');
const periods=new Set(['current','past','future','archived','draft','inactive']);
let adapter,latest=null,account,writes=false,busy=false,savingWorkspace=false,organizerReady=false,loadChain=Promise.resolve(),prefRevision=0,prefValue=null;
const openClasses=new Set(),openUnits=new Set(),searchClasses=new Map(),searchUnits=new Map();
const query=()=>$('class-search').value.trim();
const canEdit=()=>Boolean(writes&&latest?.editable&&!busy&&!comparison);
const courses=()=>latest?.dashboard?.classes_teaching||[];
const button=(label,fn,cls='secondary',disabled=false)=>{const b=el('button',cls,label);b.type='button';b.disabled=disabled;b.onclick=fn;return b;};
const command=async value=>{if(!canEdit())throw Error('This workspace is read-only.');await adapter.edit(value);};
function refreshOrganizer(){
  if(!adapter||!latest?.dashboard)return;
  loadChain=loadChain.catch(()=>{}).then(async()=>{
    await organizer.load(account,'teaching',courses());organizerReady=true;renderRows();
  }).catch(e=>error(e.message));
}
// This is an in-process compatibility port, not a network request. No legacy
// endpoint is ever fetched. Unknown methods/paths fail closed.
async function organizerRequest(path,options={}){
  const method=options.method||'GET',body=options.body?JSON.parse(options.body):{};
  if(path==='/api/class-labels'&&method==='GET')return adapter.organizer();
  if(path==='/api/class-organizer-preferences/teaching'){
    if(method==='GET')return {revision:prefRevision,value:prefValue||adapter.organizer().selection};
    if(method==='PUT'){
      prefValue=body.value;
      if(canEdit())await adapter.setOrganizerPreferences('teaching',body.value);
      return {revision:++prefRevision,value:prefValue};
    }
  }
  const match=/^\/api\/class-labels\/classes\/([^/]+)\/(tags|favorite)$/.exec(path);
  if(match&&method==='PUT'){
    const id=decodeURIComponent(match[1]);
    if(!courses().some(c=>c.id===id&&!c.archived_at))throw Error('Class is unavailable.');
    if(match[2]==='tags')await command({type:'tags',target_id:id,tags:body.tags});
    else await command({type:'favorite',target_id:id,favorite:body.favorite});
    refreshOrganizer();
    return {favorite:body.favorite};
  }
  throw Error('Unsupported Classes 2 operation.');
}
const organizer=createClassOrganizer({host:$('class-organizer'),request:organizerRequest,onChange:()=>renderRows(),onClearSearch:()=>{$('class-search').value='';searchClasses.clear();searchUnits.clear();},onError:error,onJump:year=>jumpToClassYear($('teaching-classes'),year)});
async function run(fn){
  if(busy)return;
  error('');try{await fn();}catch(e){error(e.message);}finally{renderControls();refreshOrganizer();}
}
async function serverAction(fn,{saving=false}={}){busy=true;savingWorkspace=saving;renderControls();renderRows();try{await fn();}finally{busy=false;savingWorkspace=false;renderControls();renderRows();}}
function renderSaveStatus(){
  const s=latest,confirmed=s?.serverConfirmed,last=s?.lastServerSave;
  let label='',tone='neutral';
  if(s?.readOnly||!writes){label='';}
  else if(confirmed){label=busy?'Successfully saved · Syncing…':'Successfully saved · Refresh needed';tone='success';}
  else if(savingWorkspace||s?.status==='sending'){label='Saving workspace…';}
  else if(s?.status==='pending-offline'||(s?.dirty&&navigator.onLine===false&&!s.pending)){label='Saved locally · Not synced';tone='warning';}
  else if(s?.status==='pending'||s?.status==='unknown'||s?.pending&&!['conflict','rejected'].includes(s.status)){label='Save not confirmed · Retry to verify';tone='warning';}
  else if(s?.status==='conflict'){label='Save conflict · Local changes retained';tone='warning';}
  else if(s?.status==='rejected'){label='Save rejected · Local changes retained';tone='warning';}
  else if(s?.dirty){label='Unsaved changes';tone='warning';}
  else if(last){label='Successfully saved';tone='success';}
  else if(s?.dashboard){label='No unsaved changes';}
  saveLabel.textContent=label;saveStatus.dataset.tone=tone;saveStatus.hidden=!label;
  saveTime.textContent=label&&Number.isSafeInteger(last?.accepted_at)?'Last confirmed: '+new Date(last.accepted_at).toLocaleString()+' · Rev '+last.committed_revision:'';
  saveTime.hidden=!saveTime.textContent;
  $('save').textContent=confirmed?(busy?'Syncing…':'Sync workspace'):savingWorkspace?'Saving…':'Save workspace';
}
function renderControls(){
  renderSaveStatus();
  $('add-class').disabled=!canEdit();
  $('save').disabled=!writes||busy||!latest||latest.readOnly||(!latest.dirty&&!latest.pending)||['conflict','rejected','reviewing'].includes(latest.status);
  $('refresh').disabled=busy||!latest?.dashboard;
  $('compare').hidden=latest?.status!=='conflict';$('review').hidden=!writes||!['conflict','reviewing'].includes(latest?.status);
  $('correct').hidden=!writes||latest?.status!=='rejected';
  if(latest)notice(latest.serverConfirmed?'Workspace saved on the server. Refreshing the browser copy is a separate step.':'Workspace: '+latest.status+(latest.dirty?' · Unsaved changes':'')+(!writes?' · Experiment writes disabled':latest.readOnly?' · Read-only tab':''));
}
function receive(s){
  latest=s;$('dashboard').hidden=!s.dashboard;renderControls();refreshOrganizer();
}
function marked(node,yes){if(yes)node.classList.add('class-search-match');}
function menu(label,choices,cls=''){
  const d=el('details','row-menu '+cls),summary=el('summary','',label),options=el('div','row-menu-options');
  for(const [text,fn,disabled] of choices)options.append(button(text,()=>{d.open=false;run(fn);},'secondary',disabled));
  d.append(summary,options);return d;
}
function addMenu(kind,parent,enabled){return menu('+'+kind[0].toUpperCase()+kind.slice(1)+' ⌄',[
  ['Create new '+kind,()=>editDialog({kind,parent}),!enabled],
  ['Add from '+(kind==='unit'?'unit':kind)+' library',()=>{},true]
],'hierarchy-add-menu');}
function lifecycle(kind,item,course,enabled){
  const host=el('div','content-lifecycle-controls schedule-controls compact-lifecycle'),primary=el('div','lifecycle-primary-actions');
  const dateLabel=kind==='assignment'?'Due: '+lifecycleDate(item.due_at,course.timezone,'No due date'):lifecycleDate(item.ends_at,course.timezone,'No end date');
  const date=button(dateLabel,()=>editDialog({kind,item,course}),'schedule-date-button browser-text-target',!enabled);
  const status=menu(item.publication_state==='published'?'Published ▾':'Draft ▾',[
    ['Publish',()=>command({type:'lifecycle',target_id:item.id,operation:'publish'}),!enabled||item.publication_state==='published'],
    ['Draft',()=>command({type:'lifecycle',target_id:item.id,operation:'draft'}),!enabled||item.publication_state==='draft']
  ],'publication-status-menu');
  const target=status.querySelector('summary');target.className='browser-status-target';target.dataset.publicationState=item.publication_state;target.setAttribute('aria-label','Publication options for '+item.title+', currently '+item.publication_state);
  primary.append(status);
  if(kind==='class'||kind==='unit')primary.append(button('Publish All',()=>run(()=>command({type:'lifecycle',target_id:item.id,operation:'publish_all'})),'secondary',!enabled));
  primary.append(button('Close for Submission',()=>run(()=>command({type:'lifecycle',target_id:item.id,operation:'close'})),'secondary',!enabled));
  host.append(date,primary);return host;
}
function options(kind,item,enabled){
  const choices=[];
  if(kind==='class')choices.push(['Copy class',()=>command({type:'copy',target_id:item.id}),!enabled],['Download class outline',()=>downloadOutline(item),false]);
  choices.push(['Delete '+kind,()=>{if(confirm('Delete '+item.title+' and its descendants from this experiment?'))return command({type:'delete',target_id:item.id});},!enabled]);
  return menu('More options ⌄',choices);
}
function downloadOutline(course){
  const lines=[course.title];for(const unit of course.units||[]){lines.push('  '+unit.title);for(const item of unit.content_items||[])lines.push('    '+item.kind+': '+item.title);}
  const url=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/plain'})),a=el('a');a.href=url;a.download='class-outline.txt';a.click();URL.revokeObjectURL(url);
}
function nameControl(kind,item,open,enabled,branch=false,expanded=false){
  const n=el('div',branch?'accordion-name':'content-outline-name');n.append(contentKindIcon(kind));
  const title=button(item.title||item.name,open,branch?'secondary accordion-name-button':'content-title');
  if(branch)title.setAttribute('aria-expanded',String(expanded));n.append(title);
  const rename=button('✎',()=>editDialog({kind,item,renameOnly:true}),'rename-trigger',!enabled);rename.setAttribute('aria-label','Rename '+item.title);n.append(rename);return n;
}
function branchRow(kind,item,course,expanded,toggle,enabled){
  const row=el('div','accordion-row '+kind+'-accordion-row');row.dataset.accordionId=item.id;
  const expander=button('',toggle,'accordion-toggle');expander.append(el('span','chevron','›'));expander.dataset.classFocusKey=kind+':'+item.id;expander.setAttribute('aria-expanded',String(expanded));if(kind==='class')expander.setAttribute('aria-controls','class-panel-'+item.id);expander.setAttribute('aria-label',(expanded?'Collapse ':'Expand ')+item.title);
  const name=nameControl(kind,item,toggle,enabled,true,expanded);
  const actions=el('div','hierarchy-row-actions');actions.append(button('Edit',()=>editDialog({kind,item,course}),'primary',!enabled));
  if(kind==='class'){
    actions.append(addMenu('unit',item,enabled));
    if(!expanded){const favorite=organizer.favorite(item);favorite.disabled=!enabled;name.append(favorite,el('span','browser-text-target',String(item.members?.length||0)+' students'));}
  }else actions.append(addMenu('assignment',item,enabled),addMenu('lesson',item,enabled));
  actions.append(options(kind,item,enabled));
  const meta=el('div',kind==='class'?'class-row-metadata':'schedule-controls');
  if(kind==='class'){meta.append(button('Set dates',()=>editDialog({kind,item,course}),'secondary',!enabled));if(!expanded)meta.append(organizer.associations(item,null,{clickable:enabled,showEditButton:false}));}
  meta.append(lifecycle(kind,item,course,enabled));row.append(expander,name,meta,actions);return row;
}
function contentRow(item,course,enabled,match){
  const group=el('div','ordered-content-group'),row=el('div','ordered-content-row');
  const open=()=>{if(enabled)editDialog({kind:item.kind,item,course});};
  const name=nameControl(item.kind,item,open,enabled);
  row.append(name,lifecycle(item.kind,item,course,enabled));marked(row,match?.items.has(item.id));
  // The shared decorator moves the real status and date controls, not clones.
  decorateTeacherContentRow(row,item,name,open);
  for(const b of row.querySelectorAll('.hierarchy-row-actions button'))if(!enabled)b.disabled=true;
  const more=row.querySelector('.browser-actions .row-menu-options');if(more)more.append(button('Delete '+item.kind,()=>run(()=>{if(confirm('Delete '+item.title+'?'))return command({type:'delete',target_id:item.id});}),'secondary',!enabled));
  group.append(row);return group;
}
function renderClass(match){
  const c=match.course,searching=!!query(),expanded=branchExpanded(openClasses,searchClasses,c.id,searching,match.units.size>0),enabled=canEdit()&&!c.archived_at;
  const card=el('article','cloud-class teaching-class'+(c.archived_at?' is-archived':''));
  const toggle=()=>{setBranchExpanded(openClasses,searchClasses,c.id,searching,!expanded);renderRows();};
  const row=branchRow('class',c,c,expanded,toggle,enabled);marked(row,match.title);card.append(row);
  if(expanded){
    const panel=el('div','class-expanded-panel'),units=el('div','teaching-units');panel.id='class-panel-'+c.id;
    const fullTitle=el('div','hierarchy-full-title',c.title);fullTitle.hidden=true;panel.append(fullTitle);
    if(c.units.length)units.append(browserSortHeader(organizer,'units'));
    for(const u of organizer.sortItems(c.units,'units')){
      const m=match.units.get(u.id),open=branchExpanded(openUnits,searchUnits,u.id,searching,!!m?.items.size),box=el('section','teaching-unit');
      const toggleUnit=()=>{setBranchExpanded(openUnits,searchUnits,u.id,searching,!open);renderRows();};
      const ur=branchRow('unit',u,c,open,toggleUnit,enabled);marked(ur,m?.title);box.append(ur);
      if(open){const contents=el('div','unit-expanded-panel'),list=el('div','ordered-teaching-content');if(u.content_items.length)list.append(browserSortHeader(organizer,'content'));for(const item of organizer.sortItems(u.content_items,'content'))list.append(contentRow(item,c,enabled,m));if(!u.content_items.length)list.append(el('p','empty-card','No lessons or assignments yet. Use the buttons above to add content.'));contents.append(list);box.append(contents);}
      units.append(box);
    }
    if(!c.units.length)units.append(el('p','empty-card','No units yet. Add a unit to organize lessons and assignments.'));
    panel.append(units);card.append(panel);
  }
  return card;
}
function renderRows(){
  if(!organizerReady||!latest?.dashboard)return;
  const results=searchTeachingClasses(organizer.classes(),periods,query(),c=>c.tag_names||[]);
  renderBrowserRows($('teaching-classes'),results,renderClass);
  for(const card of $('teaching-classes').querySelectorAll('.teaching-class')){const title=card.querySelector('.class-accordion-row .accordion-name-button'),full=card.querySelector('.hierarchy-full-title');if(title&&full)full.hidden=title.clientWidth===0||title.scrollWidth<=title.clientWidth;}
  if(!results.length)$('teaching-classes').append(el('p','empty-card',query()?'No matching classes.':'No classes in this view. Create a synthetic class or clear filters.'));
  $('class-search-status').textContent=query()?results.length+' matching classes':'';
}
function field(label,input){const l=el('label','',label);l.append(input);return l;}
function editDialog({kind,item,parent,course,renameOnly=false}){
  if(!canEdit())return;
  const dialog=el('dialog','class-settings-dialog'+(kind==='unit'?' unit-settings-dialog':'')),form=el('form'),body=el('div','class-settings-body'),fields=el('section','class-settings-section classes2-edit-fields'),footer=el('footer','class-settings-footer'),msg=el('p','form-note');
  dialog.setAttribute('aria-label',(item?'Edit ':'Create ')+kind);msg.setAttribute('role','alert');
  const title=el('input');title.required=true;title.maxLength=200;title.value=item?.title||'';fields.append(field(kind[0].toUpperCase()+kind.slice(1)+' name',title));
  let start,period,grace,description,zone,deadline,originalDescription;
  if(item&&!renameOnly){
    zone=item.timezone||course?.timezone||'UTC';deadline=item.deadline_time||course?.deadline_time||'23:59';
    start=el('input');start.type='date';start.value=scheduleDate(item.starts_at,zone);
    period=createSliderPeriod({kind,start:item.starts_at,end:kind==='assignment'?item.due_at:item.ends_at,timezone:zone,deadlineTime:deadline,startInput:start,endLabel:kind==='assignment'?'Due date':'End date'});
    fields.append(period.group);
    if(kind==='assignment'){grace=el('input');grace.type='number';grace.min='0';grace.step='1';grace.value=item.grace_days||0;fields.append(field('Grace period (days)',grace));}
    if(kind==='lesson'||kind==='assignment'){
      description=el('textarea');originalDescription=typeof item.description==='string'?item.description:'';
      description.value=originalDescription;
      if(item.description!==null&&typeof item.description!=='string'){description.disabled=true;description.placeholder='Structured description is retained; rich-text editing is not connected in this experiment.';}
      fields.append(field('Description',description),el('p','form-note','Video, library and quiz authoring are not connected in Classes 2.'));
    }
  }
  const save=button(item?'Done':'Create '+kind,()=>{},'primary');save.type='submit';
  footer.append(button('Cancel',()=>dialog.close()),save);const header=el('header','class-settings-head'),heading=el('div');heading.append(el('p','eyebrow',kind.toUpperCase()),el('h2','',(renameOnly?'Rename ':item?'Edit ':'Create ')+kind));header.append(heading,button('×',()=>dialog.close(),'quiet'));body.append(fields,msg);form.append(header,body,footer);dialog.append(form);document.body.append(dialog);dialog.onclose=()=>dialog.remove();
  form.onsubmit=async e=>{
    e.preventDefault();if(!canEdit()||save.disabled)return;
    const name=title.value.trim();if(!name){msg.textContent='Name is required.';return;}
    if(kind==='class'&&findCurrentClassNameMatch(courses(),name,{excludeId:item?.id,lifecycleActive:true})&&!confirm('A current class already has this name. Continue?'))return;
    save.disabled=true;
    try{
      if(!item){
        await command({type:'create',kind,...(parent?{target_id:parent.id}:{}),entity:{title:name}});
        if(kind==='class')organizer.showDraft();
        if(parent)(kind==='unit'?openClasses:openUnits).add(parent.id);
      }else{
        const patch={};if(name!==item.title)patch.title=name;
        if(period){if(!period.valid())throw Error('Choose a valid schedule.');
          if(start.value!==scheduleDate(item.starts_at,zone))patch.starts_at=scheduleTimestamp(start.value,zone);
          const end=period.changedEnd();if('end' in end)patch[kind==='assignment'?'due_at':'ends_at']=scheduleTimestamp(end.end,zone,true,deadline);
          if(grace&&Number(grace.value)!==item.grace_days)patch.grace_days=Number(grace.value);
          if(description&&!description.disabled&&description.value!==originalDescription)patch.description=description.value||null;
        }
        if(renameOnly&&name!==item.title)await command({type:'rename',target_id:item.id,title:name});
        else if(Object.keys(patch).length)await command({type:'patch',target_id:item.id,fields:patch});
      }
      dialog.close();refreshOrganizer();
    }catch(e){msg.textContent=e.message;}finally{save.disabled=false;}
  };
  dialog.showModal();title.focus();
}
async function start(){
  const status=await request('/status');account=status.account_id;writes=status.writes_available===true;
  $('tools').hidden=false;
  $('init').hidden=status.initialized||!!comparison;$('init').disabled=!writes;
  if(!status.initialized){notice(writes?'No isolated workspace exists yet. Initialize it to start.':'Experiment writes disabled. Initialization is unavailable until the isolated experiment is enabled.');return;}
  const namespace={environment:'staging-classes2',origin:location.origin,accountId:account,fixture:'basic',schema:1};
  adapter=createClassesAdapter({namespace,store:createWorkspaceStore(namespace),transport:createPreviewTransport(),prepareSave:preparePreviewSave,comparisonGeneration:comparison,onChange:receive,onError:e=>error(latest?.serverConfirmed?'Saved on server; browser refresh incomplete: '+e.message:e.message),openTab:url=>window.open(url,'_blank','noopener')});
  await adapter.load();
}
$('init').onclick=()=>run(()=>serverAction(async()=>{await request('/bootstrap',{});await start();}));
$('add-class').onclick=()=>editDialog({kind:'class'});
$('save').onclick=()=>run(()=>serverAction(()=>adapter.save(),{saving:true}));
$('refresh').onclick=()=>run(()=>serverAction(()=>adapter.refresh()));
$('compare').onclick=()=>run(()=>adapter.openComparison());
$('review').onclick=()=>run(()=>serverAction(async()=>{const revision=latest.conflict?.current_revision;if(Number.isInteger(revision)&&confirm('Have you reviewed the conflicting saved revision? Save against revision '+revision+'?'))await adapter.saveAnyway(revision);},{saving:true}));
$('correct').onclick=()=>run(()=>serverAction(()=>adapter.correctRejected()));
$('class-search').oninput=()=>{searchClasses.clear();searchUnits.clear();renderRows();};
document.addEventListener('click',e=>{for(const d of document.querySelectorAll('.row-menu[open]'))if(!d.contains(e.target))d.open=false;});
window.addEventListener('offline',renderControls);
window.addEventListener('online',()=>{if(adapter)run(()=>serverAction(()=>adapter.refresh()));});
window.addEventListener('pagehide',()=>{organizer.dispose();adapter?.close();});
decorateMenuIcons(document.querySelector('.portal-topbar'));
run(start);
