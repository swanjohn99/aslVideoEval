import {cloneHtmlTemplate} from './classes-data/views/controls.js';

// The Unit Library is a composition layer over ready Lesson and Assignment
// Library definitions. Class material is materialized by the server as copies.
export function createUnitLibrary({request,notify,onInsert,onOpen,onClose}){
  const dialog=cloneHtmlTemplate('unit-library-dialog-template');
  document.body.append(dialog);
  dialog.addEventListener('close',()=>onClose?.());
  const $=selector=>dialog.querySelector(selector);let unitId=null,targetUnitId=null,targetClassId=null,currentUnitId=null,revision=0,entries=[],units=[],selected=new Set(),busy=false;
  const status=value=>{$('[data-status]').textContent=value;};
  function renderChildren(){
    const host=$('[data-children]');host.replaceChildren();
    for(const item of entries.filter(row=>row.readiness==='ready')){
      const label=cloneHtmlTemplate('unit-library-child-template'),input=label.querySelector('input');
      input.checked=selected.has(item.id);
      input.onchange=()=>input.checked?selected.add(item.id):selected.delete(item.id);
      label.querySelector('span').textContent=(item.library_type==='unit'?'Lesson · ':'Assignment · ')+item.title;
      host.append(label);
    }
  }
  function renderUnits(){
    const host=$('[data-units]'),query=$('[data-search]').value.trim().toLocaleLowerCase();host.replaceChildren();
    for(const unit of units.filter(row=>(row.title+' '+row.items.map(item=>item.title).join(' ')).toLocaleLowerCase().includes(query))){
      const card=cloneHtmlTemplate('unit-library-card-template'),use=card.querySelector('[data-insert]');
      card.querySelector('h3').textContent=unit.title;
      card.querySelector('p').textContent=unit.items.length+' items · '+unit.items.map(item=>item.title).join(', ');
      use.onclick=()=>void insert(unit);
      if(!targetUnitId&&!targetClassId)use.remove();
      card.querySelector('[data-edit]').onclick=()=>editUnit(unit);
      card.querySelector('[data-delete]').onclick=()=>void deleteUnit(unit);
      host.append(card);
    }
    if(!host.childElementCount)host.textContent='No Units match. Create one below.';
  }
  async function refresh(){try{const [childResult,unitResult]=await Promise.all([request('/api/teaching-library'),request('/api/unit-library')]);entries=childResult.entries||[];units=unitResult.entries||[];renderChildren();renderUnits();}catch(error){status('Could not load libraries: '+error.message);}}
  function editUnit(unit){unitId=unit.id;revision=unit.revision;$('[data-title]').value=unit.title;$('[data-tags]').value=(unit.tags||[]).join(', ');selected=new Set(unit.items.map(item=>item.id));renderChildren();$('.unit-library-editor').open=true;$('[data-title]').focus();}
  async function insert(unit){if(!targetUnitId&&!targetClassId)return;const button=dialog.querySelector('button[data-save]');button.disabled=true;status('Adding unit content…');try{const result=await request('/api/unit-library/'+encodeURIComponent(unit.id)+'/insert',{method:'POST',body:JSON.stringify(targetUnitId?{unit_id:targetUnitId}:{class_id:targetClassId})});dialog.close();notify('Added '+result.inserted+' items from '+unit.title+'.');await onInsert?.();}catch(error){status(error.message);notify(error.message,true);}finally{button.disabled=false;}}
  async function deleteUnit(unit){if(!confirm('Delete “'+unit.title+'” from the Unit Library?'))return;try{await request('/api/unit-library/'+encodeURIComponent(unit.id),{method:'DELETE'});await refresh();status('Unit removed from the Library.');}catch(error){notify(error.message,true);}}
  $('[data-search]').addEventListener('input',renderUnits);
  $('[data-save]').onclick=async()=>{if(busy)return;const title=$('[data-title]').value.trim(),tags=$('[data-tags]').value.split(',').map(value=>value.trim()).filter(Boolean);if(!title){$('[data-error]').textContent='Enter a unit title.';return;}busy=true;$('[data-save]').disabled=true;try{if(currentUnitId){const result=await request('/api/unit-library/from-class/'+encodeURIComponent(currentUnitId),{method:'POST',body:JSON.stringify({id:crypto.randomUUID(),title,tags})});currentUnitId=null;await refresh();status('Unit saved. '+result.saved+' child entries added; '+result.reused+' reused.');}else{const payload={title,tags,items:[...selected].map(id=>({id}))};if(unitId){await request('/api/unit-library/'+encodeURIComponent(unitId),{method:'PATCH',body:JSON.stringify({...payload,revision})});}else{payload.id=crypto.randomUUID();await request('/api/unit-library',{method:'POST',body:JSON.stringify(payload)});}unitId=null;revision=0;selected.clear();await refresh();status('Unit saved.');}$('[data-title]').value='';$('[data-tags]').value='';}catch(error){$('[data-error]').textContent=error.message;}finally{busy=false;$('[data-save]').disabled=false;}};
  return {open:async unit=>{targetUnitId=unit.id||null;targetClassId=unit.classId||null;currentUnitId=null;unitId=null;revision=0;selected.clear();$('[data-title]').value='';$('[data-tags]').value='';$('[data-children]').parentElement.hidden=false;$('.unit-library-editor').open=false;onOpen?.();dialog.showModal();status('');await refresh();},saveCurrent:async unit=>{targetUnitId=targetClassId=null;currentUnitId=unit.id;unitId=null;revision=0;selected.clear();$('[data-title]').value=unit.title||'';$('[data-tags]').value='';$('[data-children]').parentElement.hidden=true;$('.unit-library-editor').open=true;onOpen?.();dialog.showModal();status('');await refresh();},setAccount:()=>{units=[];entries=[];selected.clear();}};
}
