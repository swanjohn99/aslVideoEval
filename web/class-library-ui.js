import {listClassTemplates,saveLibraryEntry,deleteClassTemplate} from './classes-data/class-library-transport.js';
import {cloneHtmlTemplate} from './classes-data/views/controls.js';
import {refreshWithReleaseCheck} from './release-guard.js';

function outlineItem(label){
  const li=document.createElement('li');li.textContent=label;return li;
}
function renderOutline(entry,host){
  for(const unit of entry.units){
    const li=outlineItem(unit.title+(unit.library_id?' (linked unit)':''));
    const list=document.createElement('ul');
    for(const item of unit.items||[])list.append(outlineItem((item.type==='assignment'?'Assignment: ':'Lesson: ')+item.title+(item.library_id?' (linked)':'')));
    if(list.childElementCount)li.append(list);
    host.append(li);
  }
  if(!entry.units.length)host.append(outlineItem('No units in this template.'));
}
export function mountClassLibrary(host,{onChoose,onClose=()=>{}}={}){
  const page=cloneHtmlTemplate('class-library-browser-template');
  host.append(page);
  const get=part=>page.querySelector('[data-'+part+']');
  const search=get('search'),status=get('status'),entries=get('entries');
  const picker=typeof onChoose==='function';
  get('picker-note').hidden=!picker;get('manager-note').hidden=picker;
  let catalog=[],busy=false,closed=false;
  function render(){
    if(closed)return;
    const term=search.value.trim().toLocaleLowerCase();
    entries.replaceChildren();
    for(const entry of catalog.filter(x=>x.title.toLocaleLowerCase().includes(term))){
      const card=cloneHtmlTemplate('class-library-entry-template');
      const field=part=>card.querySelector('[data-'+part+']');
      field('title').textContent=entry.title;
      renderOutline(entry,field('outline'));
      field('copy').hidden=field('link').hidden=!picker;
      field('rename').hidden=field('delete').hidden=picker;
      field('copy').onclick=()=>void act(async()=>{
        if(await onChoose(entry)!==false){closed=true;onClose();}
      });
      field('rename').onclick=()=>void act(async()=>{
        const title=prompt('Rename class template',entry.title);
        if(title===null)return;
        if(!title.trim())throw Error('Template title is required.');
        const saved=await saveLibraryEntry({...entry,title:title.trim()});
        catalog=catalog.map(x=>x.id===saved.id?saved:x).sort((a,b)=>a.title.localeCompare(b.title));
        status.textContent='Template renamed.';
      });
      field('delete').onclick=()=>void act(async()=>{
        if(!confirm('Delete template "'+entry.title+'"? Independent classes are not deleted.'))return;
        await deleteClassTemplate(entry);
        catalog=catalog.filter(x=>x.id!==entry.id);
        status.textContent='Template deleted.';
      });
      for(const b of card.querySelectorAll('button'))b.disabled=busy||b.hasAttribute('data-link');
      entries.append(card);
    }
    if(!entries.childElementCount){
      const empty=document.createElement('p');empty.textContent=busy?'Loading templates…':term?'No matching templates.':'No saved class templates. Save a class from Classes first.';
      entries.append(empty);
    }
    get('refresh').disabled=busy;
    get('close').disabled=busy;
  }
  async function act(fn){
    if(busy||closed)return;
    busy=true;status.textContent='';render();
    try{await fn();}catch(error){status.textContent=error.message||'Class Library request failed.';}
    finally{busy=false;render();}
  }
  function refresh(){
    return act(async()=>{catalog=await listClassTemplates();status.textContent=catalog.length+' saved class templates.';});
  }
  get('refresh').onclick=()=>void refreshWithReleaseCheck(refresh);
  get('close').onclick=()=>{if(!busy){closed=true;onClose();}};
  search.oninput=render;
  void refresh();
  return {isBusy:()=>busy};
}
export function openClassLibraryPicker(onChoose){
  const dialog=document.createElement('dialog');
  dialog.className='unit-library-dialog';dialog.setAttribute('aria-label','Add class from Library');
  document.body.append(dialog);
  const browser=mountClassLibrary(dialog,{onChoose,onClose:()=>dialog.close()});
  dialog.addEventListener('cancel',event=>{if(browser.isBusy())event.preventDefault();});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}
