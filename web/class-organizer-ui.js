import {organizedClasses,organizerSelection,organizationStatus,semesterShortcuts,openAssignmentCount} from './class-organization.js';

const button=(text,click)=>{const node=document.createElement('button');node.type='button';node.textContent=text;node.onclick=click;return node;};
const option=(value,text)=>Object.assign(document.createElement('option'),{value,textContent:text});
export function createClassOrganizer({host,request,onChange,beforeChange=()=>true,onError}) {
  let account=null,view='teaching',labels=[],memberships=[],selection=organizerSelection(null,[],view),revision=0,courses=[];
  let saving=Promise.resolve(),unsynced=false,syncError=false,version=0;
  const write=(path,method,body)=>request(path,{method,body:JSON.stringify({...body,client_request_id:crypto.randomUUID()})});
  async function load(nextAccount,nextView,nextCourses){
    await saving;
    if(account!==nextAccount||view!==nextView){account=nextAccount;view=nextView;unsynced=false;syncError=false;version++;}
    courses=nextCourses;
    const [remote,prefs]=await Promise.all([request('/api/class-labels'),request('/api/class-organizer-preferences/'+view)]);
    labels=remote.labels;memberships=remote.memberships;revision=prefs.revision;
    selection=organizerSelection(unsynced?selection:prefs.value,labels,view);
    render();
  }
  function save(){
    unsynced=true;
    const generation=++version,snapshot={...selection};
    saving=saving.then(async()=>{
      try{
        const ack=await write('/api/class-organizer-preferences/'+view,'PUT',{value:snapshot,expected_revision:revision});
        revision=ack.revision;if(version===generation){unsynced=false;syncError=false;host.querySelector('[data-retry-sync]')?.remove();}
      }catch(error){
        // Keep the selected filters; a fresh revision permits an explicit retry.
        try{revision=(await request('/api/class-organizer-preferences/'+view)).revision;}catch{}
        onError(error.message+' Your selection is preserved. Use Retry sync.');
        syncError=true;render();
      }
    });
  }
  function change(patch){if(!beforeChange())return false;selection={...selection,...patch};save();render();onChange();return true;}
  function render(){
    host.replaceChildren();host.hidden=false;
    const mode=document.createElement('select');mode.setAttribute('aria-label','Class view');
    mode.append(option('teaching','Classes I teach'),option('participating','Classes I take'));mode.value=view;
    mode.onchange=()=>{if(!beforeChange()){mode.value=view;return;}const url=new URL(location.href);url.searchParams.set('view',mode.value);location.assign(url);};
    const tabs=document.createElement('div');tabs.className='organizer-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Class organization');
    for(const [id,name] of [...(view==='teaching'?[['draft','Draft']]:[]),['current','Current'],['inactive','Inactive'],...labels.map(label=>['label:'+label.id,label.name])]){
      const tab=button(name,()=>change({tab:id}));tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(selection.tab===id));tab.tabIndex=selection.tab===id?0:-1;tab.setAttribute('aria-controls','teaching-classes');tabs.append(tab);
      tab.onkeydown=event=>{const nodes=[...tabs.children],index=nodes.indexOf(tab);let next;if(event.key==='ArrowRight')next=nodes[(index+1)%nodes.length];if(event.key==='ArrowLeft')next=nodes[(index+nodes.length-1)%nodes.length];if(event.key==='Home')next=nodes[0];if(event.key==='End')next=nodes.at(-1);if(next){event.preventDefault();next.focus();next.click();host.querySelector('[aria-selected="true"]')?.focus();}};
    }
    host.append(mode,tabs,button('Manage private labels',manage));
    if(syncError){const retry=button('Retry sync',save);retry.dataset.retrySync='';host.append(retry);}
    if(selection.tab!=='inactive')return;
    const filters=document.createElement('div');filters.className='organizer-filters';
    const period=document.createElement('select');period.setAttribute('aria-label','Inactive period');period.append(option('all','All'),option('past','Past'),option('future','Future'));period.value=selection.period;period.onchange=()=>change({period:period.value});filters.append(period);
    for(const [key,title] of [['from','Start date from'],['to','Start date through']]){
      const label=document.createElement('label'),input=document.createElement('input');input.type='date';input.value=selection[key];input.onchange=()=>change({[key]:input.value});label.append(title,input);filters.append(label);
    }
    const semesters=document.createElement('select');semesters.setAttribute('aria-label','Calendar semester shortcut');semesters.append(option('','Calendar shortcuts'));
    const buckets=semesterShortcuts(courses.filter(course=>organizationStatus(course)==='inactive'));
    buckets.forEach((bucket,index)=>semesters.append(option(String(index),bucket.name)));
    semesters.onchange=()=>{if(semesters.value!==''){const bucket=buckets[Number(semesters.value)];change({from:bucket.from,to:bucket.to});}};
    filters.append(semesters,button('Clear date filters',()=>change({period:'all',from:'',to:''})));host.append(filters);
  }
  async function reloadLabels(){const remote=await request('/api/class-labels');labels=remote.labels;memberships=remote.memberships;const next=organizerSelection(selection,labels,view);if(next.tab!==selection.tab){selection=next;save();}render();onChange();}
  function manage(){
    if(!beforeChange())return;
    const dialog=document.createElement('dialog'),heading=document.createElement('h2'),list=document.createElement('div'),error=document.createElement('p');
    heading.textContent='Private class labels';error.setAttribute('role','alert');
    const run=async(action,success)=>{try{await action();await reloadLabels();success?.();error.textContent='';draw();}catch(e){error.textContent=e.message+' Your entered name is preserved.';try{await reloadLabels();}catch{}}};
    function draw(){
      list.replaceChildren();
      labels.forEach((label,index)=>{
        const row=document.createElement('div'),name=document.createElement('input');name.value=label.name;name.maxLength=80;name.setAttribute('aria-label','Label name');
        const reorder=offset=>{const ordered=[...labels];[ordered[index],ordered[index+offset]]=[ordered[index+offset],ordered[index]];return write('/api/class-labels/reorder','POST',{labels:ordered.map(({id,revision})=>({id,revision}))});};
        const up=button('Move up',()=>run(()=>reorder(-1))),down=button('Move down',()=>run(()=>reorder(1)));up.disabled=index===0;down.disabled=index===labels.length-1;
        row.append(name,button('Rename',()=>run(()=>write('/api/class-labels/'+label.id,'PATCH',{name:name.value,expected_revision:labels.find(l=>l.id===label.id)?.revision}))),up,down,
          button('Delete label',()=>{if(confirm('Delete this private label? Classes and access stay as they are.'))void run(()=>write('/api/class-labels/'+label.id,'DELETE',{expected_revision:labels.find(l=>l.id===label.id)?.revision}));}));list.append(row);
      });
    }
    const name=document.createElement('input');name.maxLength=80;name.setAttribute('aria-label','New label name');
    const close=button('Close',()=>dialog.close());
    dialog.append(heading,list,name,button('Create label',()=>run(()=>write('/api/class-labels','POST',{name:name.value,position:labels.length}),()=>{name.value='';})),error,close);
    dialog.className='class-label-dialog';dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);draw();dialog.showModal();name.focus();
  }
  function associations(course){
    const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent='Private labels';details.append(summary);
    if(!labels.length)details.append(button('Create a label',manage));
    for(const label of labels){
      const row=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=memberships.some(m=>m.label_id===label.id&&m.class_id===course.id);
      input.onchange=async()=>{const checked=input.checked;if(!beforeChange()){input.checked=!checked;return;}input.disabled=true;try{await write(`/api/class-labels/${label.id}/classes/${course.id}`,checked?'PUT':'DELETE',{expected_revision:labels.find(l=>l.id===label.id)?.revision});await reloadLabels();}catch(e){input.checked=!checked;onError(e.message);try{await reloadLabels();}catch{}}finally{input.disabled=false;}};
      row.append(input,label.name);details.append(row);
    }
    details.className='class-label-associations';return details;
  }
  return {load,associations,showDraft:()=>view==='teaching'&&change({tab:'draft'}),classes:()=>organizedClasses(courses,selection,memberships),get view(){return view;},badge(course){const span=document.createElement('span');span.className='content-badge';const count=openAssignmentCount(course);span.textContent=organizationStatus(course)==='inactive'?`${count} open assignment${count===1?'':'s'}`:'';return span;}};
}
