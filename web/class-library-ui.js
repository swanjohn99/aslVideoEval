import {cloneHtmlTemplate,button,el} from './classes-data/views/controls.js';
import {exportBranchToLibrary,validateLibraryEntry} from '../shared/classes-data/library-model.js';
import {EXPECTED_RESPONSE_FORMAT_OPTIONS} from '../shared/classes-data/instructional-content.js';
import {libraryStudioUrl} from './classes-data/library-catalog.js';
import {libraryStudioDisabledReason} from './classes-data/library-authoring-source.js';
import {refreshWithReleaseCheck} from './release-guard.js';

// All tree operations work on an independent Library document, not a class.
const directLink=node=>node?.reuse_mode==='copy'||node?.source?.mode==='copy'?false:node?.reuse_mode==='link'||node?.source?.mode==='link'||Boolean(node?.library_id);
const children=node=>node.units||node.items||[];
export function editLibraryTree(entry,command,{allocate=()=>crypto.randomUUID()}={}){
  const next=structuredClone(entry);
  function locate(node,parent=null,index=-1){
    if(node.id===command.id)return {node,parent,index};
    if(!directLink(node))for(const [i,child] of children(node).entries()){
      const found=locate(child,node,i);if(found)return found;
    }
    return null;
  }
  const hit=locate(next);
  if(!hit)throw Error('Library item no longer exists.');
  const {node,parent,index}=hit;
  const kind=node.library_type||node.type||(Array.isArray(node.items)?'unit':'class');
  const siblings=parent&&children(parent);
  if(directLink(node)&&!['move','remove','detach'].includes(command.type))throw Error('Edit the original linked Library entry instead.');
  switch(command.type){
    case 'rename':
      node.title=String(command.title||'').trim();break;
    case 'format':
      if(kind!=='assignment'||node.quiz)throw Error('Only submission assignments have a response format.');
      node.expected_response_format=command.value;break;
    case 'favorite':
      if(parent)throw Error('Only Library entries can be favorited.');
      node.favorite=Boolean(command.value);break;
    case 'tags':
      if(parent)throw Error('Only Library entries can be tagged.');
      node.tags=command.tags;break;
    case 'add':{
      const type=command.kind;
      if(!(kind==='class'&&type==='unit'||kind==='unit'&&['lesson','assignment'].includes(type)))throw Error('Invalid Library child type.');
      const child={id:allocate(),slot_id:allocate(),title:String(command.title||'').trim()};
      if(type==='unit')child.items=[];
      else{child.type=type;child.comments=[];if(type==='assignment')child.expected_response_format='choice';}
      children(node).push(child);break;
    }
    case 'insert':{
      const child=structuredClone(command.child),type=child.library_type;
      if(command.mode==='link'&&child.revision<1)throw Error('Save this entry online before linking it.');
      if(!(kind==='class'&&type==='unit'||kind==='unit'&&['lesson','assignment'].includes(type)))throw Error('Invalid Library child type.');
      const inserted=command.mode==='link'?{id:allocate(),slot_id:allocate(),title:child.title,library_id:child.id,reuse_mode:'link',...(type==='unit'?{}:{type})}:
        (type==='unit'?exportBranchToLibrary({title:'Copy',units:[child]},'class',{allocate}).units[0]:exportBranchToLibrary({title:'Copy',items:[{...child,type}]},'unit',{allocate}).items[0]);
      children(node).push(inserted);break;
    }
    case 'detach':{
      if(!parent||!directLink(node)||!command.resolved)throw Error('Linked source is unavailable.');
      const source=command.resolved,type=source.library_type;
      const detached=type==='unit'?exportBranchToLibrary({title:'Copy',units:[source]},'class',{allocate}).units[0]:exportBranchToLibrary({title:'Copy',items:[{...source,type}]},'unit',{allocate}).items[0];
      siblings[index]={...detached,id:node.id,slot_id:node.slot_id};break;
    }
    case 'remove':
      if(!siblings)throw Error('Use Delete to remove a Library entry.');
      siblings.splice(index,1);break;
    case 'move':{
      if(!siblings||![-1,1].includes(command.direction))throw Error('Invalid move.');
      const to=index+command.direction;
      if(to<0||to>=siblings.length)throw Error('Item cannot move further.');
      siblings.splice(to,0,siblings.splice(index,1)[0]);break;
    }
    case 'duplicate':{
      if(!siblings)throw Error('Duplicate requires a nested owned item.');
      // Export via the domain model to allocate new identities and preserve nested links.
      const wrapper=kind==='unit'?exportBranchToLibrary({title:'Copy',units:[node]},'class',{allocate}):
        exportBranchToLibrary({title:'Copy',items:[node]},'unit',{allocate});
      const duplicate=(wrapper.units||wrapper.items)[0];
      duplicate.title=node.title+' copy';siblings.splice(index+1,0,duplicate);break;
    }
    default:throw Error('Unknown Library edit.');
  }
  return validateLibraryEntry(next);
}
function treeControls(entry,host,{mutate,busy,catalog,act,workspace,onOpenStudio=null,onStatus=null}){
  const notifyStudio=message=>onStatus?.(message);
  const readOnly=()=>workspace.isReadOnly?.()===true;
  const editButton=(label,action,style)=>button(label,event=>{
    if(busy||readOnly())return;
    return action(event);
  },style);
  const add=(parent,kind)=>editButton('+ '+kind,()=>{
    const title=prompt('New '+kind+' name');
    if(title!==null&&title.trim())mutate({type:'add',id:parent.id,kind,title});
  });
  const rename=node=>editButton('Rename',()=>{
    const title=prompt('Rename Library item',node.title);
    if(title!==null&&title.trim()&&title.trim()!==node.title)mutate({type:'rename',id:node.id,title});
  });
  const format=(node,actions)=>{
    if((node.type||node.library_type)!=='assignment'||node.quiz||directLink(node))return;
    const label=el('label','','Expected response format '),select=el('select');
    for(const [value,name] of EXPECTED_RESPONSE_FORMAT_OPTIONS){
      const option=el('option','',name);option.value=value;select.append(option);
    }
    select.value=node.expected_response_format||'choice';
    select.onchange=()=>mutate({type:'format',id:node.id,value:select.value});
    label.append(select);actions.append(label);
  };
  const source=node=>catalog?.workspace(node.type||'unit');
  const edit=(node,actions)=>{
    const url=libraryStudioUrl(entry,node);
    if(url){
      const disabled=busy;
      const reason=disabled?libraryStudioDisabledReason({readOnly:readOnly(),blocked:busy&&!readOnly()}):'';
      const action=button(readOnly()?'View in Studio':'Edit in Studio',async()=>{
        if(busy||action.disabled||typeof onOpenStudio!=='function')return;
        action.disabled=true;
        try{
          await onOpenStudio({entry,node,returnFocus:action});
        }catch(error){
          notifyStudio(error?.message||'Could not open Studio.');
        }finally{
          if(action.isConnected){
            const stillDisabled=busy;
            action.disabled=stillDisabled;
            action.textContent=readOnly()?'View in Studio':'Edit in Studio';
            const nextReason=stillDisabled?libraryStudioDisabledReason({readOnly:readOnly(),blocked:busy&&!readOnly()}):'';
            if(nextReason){action.title=nextReason;action.setAttribute('aria-description',nextReason);}
            else{action.title='';action.removeAttribute?.('aria-description');}
          }
        }
      });
      action.dataset.studioOpen='true';
      action.disabled=disabled;
      if(reason){action.title=reason;action.setAttribute('aria-description',reason);}
      actions.append(action);
    }
  };
  const reuse=(node,actions)=>{
    const kinds=(node.library_type==='class')?['unit']:Array.isArray(node.items)?['lesson','assignment']:[];
    for(const kind of kinds)actions.append(editButton('Add '+kind+' from Library',()=>openLibraryPicker({catalog,type:kind,onChoose:async(child,mode)=>{await mutate({type:'insert',id:node.id,child,mode});}})));
  };
  const walk=(parent,target)=>{
    for(const [index,node] of children(parent).entries()){
      const linked=directLink(node),li=el('li'),label=el('span','',node.title+(linked?' · Linked':''));
      const row=el('div','hierarchy-row-actions');li.append(label,row);
      if(!linked){
        row.append(rename(node),editButton('Duplicate',()=>mutate({type:'duplicate',id:node.id})));format(node,row);edit(node,row);reuse(node,row);
        row.append(editButton('Add to Library',()=>void act(async()=>{
          const kind=node.type||(node.items?'unit':null);
          if(readOnly())throw Error('This Library tab is read-only.');
          const result=await catalog.addCopy(node,kind);
          onStatus?.(result.status==='saved'?'Copy saved to Library.':result.status==='pending'?'Copy saved locally; sync pending. See Activity.':'Copy needs attention. See Activity.');
        })));
      }else{
        const link=el('a','button secondary','Open source');link.href='/library?'+new URLSearchParams({type:node.type||'unit',entry:node.library_id});row.append(link);
        row.append(editButton('Detach',()=>void act(async()=>{
          const kind=node.type||'unit';await catalog.entries(kind);
          const resolved=await source(node).get(node.library_id);
          if(!resolved)throw Error('Library source no longer exists.');
          await mutate({type:'detach',id:node.id,resolved});
        })));
      }
      const up=editButton('↑',()=>mutate({type:'move',id:node.id,direction:-1})),down=editButton('↓',()=>mutate({type:'move',id:node.id,direction:1}));
      up.setAttribute('aria-label','Move '+node.title+' up');down.setAttribute('aria-label','Move '+node.title+' down');
      up.disabled=index===0;down.disabled=index===children(parent).length-1;
      row.append(up,down,editButton(linked?'Remove link':'Delete',()=>{
        if(confirm('Remove '+node.title+' from this template?'))mutate({type:'remove',id:node.id});
      },'secondary danger'));
      if(!linked&&Array.isArray(node.items)){
        row.append(add(node,'lesson'),add(node,'assignment'));
        const list=el('ul');walk(node,list);li.append(list);
      }
      target.append(li);
    }
  };
  const root=el('li'),actions=el('div','hierarchy-row-actions');
  if(entry.library_type==='class')actions.append(add(entry,'unit'));
  if(entry.library_type==='unit')actions.append(add(entry,'lesson'),add(entry,'assignment'));
  actions.append(editButton(entry.favorite?'★ Favorite':'☆ Favorite',()=>mutate({type:'favorite',id:entry.id,value:!entry.favorite})),editButton('Edit tags',()=>{
    const value=prompt('Tags, comma separated',entry.tags.join(', '));
    if(value!==null)mutate({type:'tags',id:entry.id,tags:[...new Set(value.split(',').map(s=>s.trim()).filter(Boolean))]});
  }));
  if(entry.tags.length)actions.append(el('span','',entry.tags.join(', ')));
  actions.append(editButton('Duplicate',()=>void act(async()=>{const duplicate=exportBranchToLibrary({...entry,title:entry.title+' copy'},entry.library_type,{tags:entry.tags,favorite:entry.favorite});await workspace.save(duplicate);})));
  edit(entry,actions);reuse(entry,actions);format(entry,actions);root.append(actions);host.append(root);walk(entry,host);
  if(busy||readOnly())for(const control of host.querySelectorAll('button,select')){
    if(control.dataset.studioOpen)continue;
    control.disabled=true;
    if(readOnly()&&!control.title)control.title='Editing is unavailable in this read-only Library tab.';
  }
}

function outlineItem(label){
  const li=document.createElement('li');li.textContent=label;return li;
}
function renderOutline(entry,host){
  for(const unit of entry.units||entry.items||[]){
    const li=outlineItem(unit.title+(unit.library_id?' (linked unit)':''));
    const list=document.createElement('ul');
    for(const item of unit.items||[])list.append(outlineItem((item.type==='assignment'?'Assignment: ':'Lesson: ')+item.title+(item.library_id?' (linked)':'')));
    if(list.childElementCount)li.append(list);
    host.append(li);
  }
  if(!(entry.units||entry.items||[]).length)host.append(outlineItem('No units in this template.'));
}
export function mountClassLibrary(host,{onChoose,onClose=()=>{},onOpenStudio=null,workspace,deletionImpact,catalog:libraryCatalog,type='class',selectedEntryId=null}={}){
  if(!workspace)throw Error('An account-scoped Library workspace is required.');
  const page=cloneHtmlTemplate('class-library-browser-template');
  host.append(page);
  const get=part=>page.querySelector('[data-'+part+']');
  const search=get('search'),status=get('status'),entries=get('entries');
  const catalogService=libraryCatalog;
  const heading=type[0].toUpperCase()+type.slice(1)+' Library';
  page.querySelector('h1').textContent=heading;page.setAttribute('aria-label',heading);
  get('close').textContent='Close';get('close').setAttribute('aria-label','Close '+heading);
  search.placeholder='Search titles or tags';
  const picker=typeof onChoose==='function';
  const readOnly=()=>workspace.isReadOnly?.()===true;
  const reader=()=>!picker&&readOnly();
  const manager=()=>!picker&&!reader();
  const controlsDisabled=id=>busy||reader()||blocked(id);
  const emptyMessage=term=>busy?'Loading templates…':term?'No matching templates.':reader()?'No saved entries.':'No saved entries. Create one or add teaching material from Classes.';
  get('picker-note').hidden=!picker;get('manager-note').hidden=picker;
  if(workspace&&!picker)get('manager-note').textContent=reader()
    ?'Read-only tab. Browse saved content; close the other editor and reload this tab to edit.'
    :'Create or expand an entry to manage reusable content. Linked children are edited at their source.';
  let catalog=[],busy=false,refreshing=false,closed=false;
  const expanded=new Set(selectedEntryId?[selectedEntryId]:[]);
  let favoritesOnly=false;
  const favoriteFilter=button('Favorites only',()=>{favoritesOnly=!favoritesOnly;favoriteFilter.setAttribute('aria-pressed',String(favoritesOnly));render();});
  favoriteFilter.setAttribute('aria-pressed','false');get('refresh').after(favoriteFilter);
  if(manager()){
    const create=button('+ Create '+type,()=>void act(async()=>{
      if(!manager())return;
      const title=prompt('New '+type+' name');
      if(title===null||!title.trim())return;
      const entry=exportBranchToLibrary({title,...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{comments:[]})},type);
      await workspace.save(entry);expanded.add(entry.id);await localCatalog();status.textContent=pendingSummary()||'Template created.';
    }),'primary');
    create.dataset.createTemplate='';get('refresh').after(create);
  }
  const pending=new Map();
  async function localCatalog(){catalog=await workspace.list();pending.clear();if(!readOnly())for(const rec of await workspace.records())if(rec.outbox)pending.set(rec.id,rec);}
  const blocked=id=>pending.has(id)&&pending.get(id).attempted!==false;
  function pendingSummary(){return [...pending.values()].map(rec=>rec.status==='pending'?'Saved locally; sync pending.':rec.status+': '+(rec.error||'Review required.')).join(' ');}
  function renderEntryCard(entry){
    const card=cloneHtmlTemplate('class-library-entry-template');
    card.dataset.libraryEntryId=entry.id;
    const field=part=>card.querySelector('[data-'+part+']');
    const copyPending=pending.get(entry.id);
    field('title').textContent=entry.title+(copyPending?.outbox?.addCopy?' · '+(copyPending.status==='pending'?'Sync pending':'Needs attention'):'');
    const details=card.querySelector('details');
    details.open=expanded.has(entry.id);
    details.ontoggle=()=>{if(details.open)expanded.add(entry.id);else expanded.delete(entry.id);};
    if(workspace&&!picker){
      treeControls(entry,field('outline'),{catalog:catalogService,workspace,act,busy:busy||(!reader()&&blocked(entry.id)),onOpenStudio,onStatus:message=>{status.textContent=message;},mutate:async command=>{
        const change=async()=>{
          if(reader())throw Error('This Library tab is read-only.');
          const next=editLibraryTree(entry,command);
          await workspace.save(next);expanded.add(entry.id);await localCatalog();
          status.textContent=pendingSummary()||'Template updated.';
        };
        if(busy)return change();
        return act(change);
      }});
    }else renderOutline(entry,field('outline'));
    field('copy').hidden=field('link').hidden=!picker;
    field('rename').hidden=field('delete').hidden=!manager();
    field('copy').onclick=()=>void act(async()=>{
      if(await onChoose(entry,'copy')!==false){closed=true;unwatchCopies?.();onClose();}
    });
    field('link').disabled=entry.revision<1||pending.has(entry.id);
    field('link').title=entry.revision<1?'Save online before linking':'Follows source updates while active';
    field('link').onclick=()=>void act(async()=>{if(await onChoose(entry,'link')!==false){closed=true;unwatchCopies?.();onClose();}});
    field('rename').onclick=()=>void act(async()=>{
      if(reader())throw Error('This Library tab is read-only.');
      const title=prompt('Rename '+type,entry.title);
      if(title===null)return;
      if(!title.trim())throw Error('Template title is required.');
      if(workspace){await workspace.save({...entry,title:title.trim()});await localCatalog();status.textContent=pendingSummary()||'Template renamed.';return;}
    });
    field('delete').onclick=()=>void act(async()=>{
      if(reader())throw Error('This Library tab is read-only.');
      let warning='Deletion impact is unavailable; open Teacher Classes to refresh its local cache first.';
      if(deletionImpact){
        try{
          const impact=await deletionImpact(entry.id);
          warning='Cached saved classes: '+impact.class_count+' affected active classes, '+impact.assignment_occurrence_count+' affected assignment occurrences. Counts may be stale if Teacher Classes has not refreshed.';
        }catch{/* Never imply that an unavailable cache contains zero affected classes. */}
      }
      if(!confirm('Delete template "'+entry.title+'"? Independent classes are not deleted.\n\n'+warning))return;
      if(workspace){await workspace.remove(entry);await localCatalog();status.textContent=pendingSummary()||'Template deleted.';return;}
    });
    for(const b of card.querySelectorAll('button'))if(!b.dataset.studioOpen)b.disabled=b.disabled||controlsDisabled(entry.id);
    return card;
  }
  function reconcileVisibleCards(oldCards,visible,copyId){
    if(copyId)for(const card of oldCards.values())if(!visible.includes(card))card.remove();
    for(const [index,card] of visible.entries()){
      if(entries.children[index]!==card)entries.insertBefore(card,entries.children[index]||null);
    }
  }
  function render(copyId=null){
    if(closed)return;
    page.querySelector('.teaching-library-toolbar').toggleAttribute('data-read-only',reader());
    const term=search.value.trim().toLocaleLowerCase();
    const oldCards=new Map([...entries.querySelectorAll(':scope > [data-library-entry-id]')].map(card=>[card.dataset.libraryEntryId,card]));
    const visible=[];
    if(!copyId)entries.replaceChildren();
    else for(const child of [...entries.children])if(!child.dataset.libraryEntryId)child.remove();
    for(const entry of catalog.filter(x=>(!favoritesOnly||x.favorite)&&(x.title+' '+x.tags.join(' ')).toLocaleLowerCase().includes(term))){
      visible.push(copyId&&entry.id!==copyId&&oldCards.has(entry.id)?oldCards.get(entry.id):renderEntryCard(entry));
    }
    // A background addition keeps existing card nodes (and their controls) in
    // place. Only the affected card is inserted/replaced in sorted order.
    reconcileVisibleCards(oldCards,visible,copyId);
    if(!entries.childElementCount){
      const empty=document.createElement('p');empty.textContent=emptyMessage(term);
      entries.append(empty);
    }
    if(manager())for(const rec of pending.values())if(['conflict','rejected'].includes(rec.status)){
      const button=document.createElement('button');button.textContent='Discard local change: '+rec.id;button.disabled=busy;
      button.onclick=()=>void act(async()=>{if(confirm('Discard this local change and reload the saved entry?')){await workspace.discard(rec.id);await localCatalog();status.textContent=pendingSummary();}});entries.append(button);
    }
    get('refresh').disabled=busy||refreshing;
    const create=page.querySelector('[data-create-template]');if(create)create.disabled=controlsDisabled();
    get('close').disabled=busy;
  }
  async function act(fn){
    if(busy||closed)return;
    busy=true;status.textContent='Saving Library changes… Please wait before closing.';render();
    try{await fn();if(workspace)await localCatalog();}catch(error){status.textContent=error.message||'Class Library request failed.';}
    finally{busy=false;render();}
  }
  async function refresh(){
    if(busy||refreshing||closed)return;
    refreshing=true;status.textContent='Refreshing Library…';render();
    try{
      await localCatalog();render();
      await workspace.refresh();
      if(closed)return;
      await localCatalog();
      if(!closed)status.textContent=pendingSummary()||catalog.length+' cached templates.';
    }catch(error){if(!closed)status.textContent=error.message||'Could not refresh Library. Retry Refresh.';}
    finally{refreshing=false;render();}
  }
  async function syncLocal(){
    if(closed||!workspace)return;
    await localCatalog();
    render();
  }
  let copyUpdates=Promise.resolve();
  const unwatchCopies=workspace.watchCopies?.(id=>{
    copyUpdates=copyUpdates.catch(()=>{}).then(async()=>{
      if(closed)return;
      await localCatalog();
      if(closed)return;
      if(!busy&&!refreshing){
        render(id);
        status.textContent=pendingSummary()||catalog.length+' cached templates.';
      }
    });
  });
  get('refresh').onclick=()=>void refreshWithReleaseCheck(refresh);
  function close(){
    if(busy){status.textContent='Saving Library changes… Please wait before closing.';return false;}
    closed=true;unwatchCopies?.();onClose();return true;
  }
  get('close').onclick=close;
  search.oninput=render;
  void refresh();
  return {isBusy:()=>busy,refresh,syncLocal,close};
}
export function openLibraryPicker({catalog,type,onChoose}){
  const dialog=document.createElement('dialog');dialog.className='unit-library-dialog';
  document.body.append(dialog);
  const browser=mountClassLibrary(dialog,{type,workspace:catalog.workspace(type),catalog,onChoose,onClose:()=>dialog.close()});
  dialog.addEventListener('cancel',e=>{e.preventDefault();browser.close();});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
}
