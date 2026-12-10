import {createAssessmentEditor} from '../assessment-editor.js';
import {createScheduleSection} from './schedule-section.js';
import {createClassSettingsSection} from './class-settings-section.js';
import {el,field,button,section} from './controls.js';

export function isLinkedLibraryItem(item){
  if(!item||typeof item!=='object')return false;
  const mode=item.source?.mode||item.reuse_mode||null;
  if(mode==='link')return true;
  if(mode==='copy')return false;
  return Boolean(item.library_id);
}

export function studioEditUrl({kind,item,unit,course}){
  if((kind!=='lesson'&&kind!=='assignment')||!item?.id||!unit?.id||!course?.id||isLinkedLibraryItem(item))return null;
  const query=new URLSearchParams({
    view:'teaching',
    tab:kind==='lesson'?'lessons':'assignments',
    class:course.id,
    unit:unit.id,
    edit:'1',
    from:'classes'
  });
  query.set(kind==='lesson'?'unit_lesson':'assignment',item.id);
  return '/studio?'+query.toString();
}

// Composition is deliberately ordered from the base node to its specialization.
// Dependency injection is limited to the view factories for DOM-free tests.
export function composeNodeSections({kind,item,course,unit,renameOnly=false,classOptions},factories={}){
  if(!item||renameOnly)return [];
  const classSettings=kind==='class'?(factories.classSettings||createClassSettingsSection)(item,classOptions):null;
  const schedule=(factories.schedule||createScheduleSection)(kind,item,course,kind==='class'?(classSettings||{}):{unit});
  const sections=[schedule];
  if(classSettings){sections.push(classSettings);classSettings.element?.addEventListener?.('input',()=>schedule.refresh?.());classSettings.element?.addEventListener?.('change',()=>schedule.refresh?.());}
  if(kind==='assignment'){
    sections.push((factories.assessment||createAssessmentEditor)(item));
    sections.push(schedule.assignmentDeadline);
  }
  return sections;
}
export function openNodeEditor({kind,item,course,unit,renameOnly=false,focus='details',classOptions,lockedActivity=null,canEdit,onDone,onEditInStudio}){
  const dialog=el('dialog','class-settings-dialog classes-node-editor'),form=el('form'),body=el('div','class-settings-body'),footer=el('footer','class-settings-footer'),msg=el('p','form-note');
  const headingText=(renameOnly?'Rename ':item?'Edit ':'Create ')+kind;
  dialog.setAttribute('aria-label',headingText);msg.setAttribute('role','alert');
  const title=el('input');title.required=true;title.maxLength=200;title.value=item?.title||'';
  const details=section('details',item&&!renameOnly?'Details':'');
  details.append(field(kind[0].toUpperCase()+kind.slice(1)+' name',title));
  const sections=composeNodeSections({kind,item,course,unit,renameOnly,classOptions});
  if(kind==='assignment'&&item&&!renameOnly&&Number(lockedActivity?.students_started||0)>0){
    const started=Number(lockedActivity.students_started);
    const submitted=Number(lockedActivity.students_submitted||0);
    const banner=el('div','classes-lock-banner');
    banner.setAttribute('role','note');
    banner.append(
      el('strong','',`Students have started this assignment (${started} started · ${submitted} submitted).`),
      el('p','','Title and schedule updates save on this version. Changing protected assignment settings will close this version to new submissions and create a new draft replacement for students who have not yet submitted.')
    );
    body.append(banner);
  }
  body.append(details,...sections.map(s=>s.element));
  if((kind==='lesson'||kind==='assignment')&&item&&!renameOnly&&onEditInStudio&&!isLinkedLibraryItem(item)){
    const callout=section('studio-authoring','Studio content');
    callout.classList.add('classes-studio-callout');
    callout.append(
      el('p','',kind==='assignment'?'Instruction text, video upload/recording, and timestamped quiz checkpoints are edited in Studio.':'Instruction text, video upload/recording, and timed comments are edited in Studio.'),
      button('Edit in Studio',()=>{dialog.close();onEditInStudio();},'secondary')
    );
    body.append(callout);
  }
  body.append(msg);
  const save=button(item?'Done':'Create '+kind,()=>{},'primary');save.type='submit';
  const cancel=button('Cancel',()=>dialog.close()),close=button('×',()=>dialog.close(),'quiet');close.setAttribute('aria-label','Close '+headingText);
  footer.append(cancel,save);
  const header=el('header','class-settings-head'),heading=el('div');heading.append(el('p','eyebrow',kind.toUpperCase()),el('h2','',headingText));
  header.append(heading,close);form.append(header,body,footer);dialog.append(form);document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  let saving=false;
  const updateSave=()=>{save.disabled=saving||sections.some(part=>part.valid&&!part.valid());};
  form.addEventListener('schedule-validity-change',updateSave);updateSave();
  dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});
  form.onsubmit=async e=>{
    e.preventDefault();if(!canEdit()||save.disabled)return;
    const name=title.value.trim();if(!name){msg.textContent='Name is required.';return;}
    const removeMemberIds=sections.flatMap(part=>part.selectedRemovalIds?.()||[]);
    if(removeMemberIds.length&&!confirm('Remove selected students? They will lose access and cannot rejoin this class using its invitation. Past submissions will be retained.'))return;
    saving=true;save.disabled=cancel.disabled=close.disabled=true;msg.textContent='';
    try{
      const patch={};if(item&&name!==item.title)patch.title=name;
      for(const part of sections)Object.assign(patch,part.changedPatch());
      if(await onDone({name,patch,removeMemberIds})!==false)dialog.close();
    }catch(e){msg.textContent=e.message;}
    finally{saving=false;cancel.disabled=close.disabled=false;updateSave();}
  };
  dialog.showModal();
  const rosterTarget=focus==='roster'?sections.find(s=>s.rosterHeading)?.rosterHeading:null;
  (rosterTarget||title).focus();
  return dialog;
}
