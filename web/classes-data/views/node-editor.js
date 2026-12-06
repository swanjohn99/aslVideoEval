import {isInstructionalContent} from '../../../shared/classes-data/instructional-content.js';
import {createInstructionalEditor} from '../instructional-editor.js';
import {createAssessmentEditor} from '../assessment-editor.js';
import {createScheduleSection} from './schedule-section.js';
import {createClassSettingsSection} from './class-settings-section.js';
import {el,field,button,section} from './controls.js';

// Composition is deliberately ordered from the base node to its specialization.
// Dependency injection is limited to the view factories for DOM-free tests.
export function composeNodeSections({kind,item,course,renameOnly=false,classOptions},factories={}){
  if(!item||renameOnly)return [];
  const classSettings=kind==='class'?(factories.classSettings||createClassSettingsSection)(item,classOptions):null;
  const schedule=(factories.schedule||createScheduleSection)(kind,item,course,classSettings||{});
  const sections=[schedule];
  if(classSettings)sections.push(classSettings);
  if(isInstructionalContent(kind))sections.push((factories.instructional||createInstructionalEditor)(item));
  if(kind==='assignment'){
    sections.push((factories.assessment||createAssessmentEditor)(item));
    sections.push(schedule.assignmentDeadline);
  }
  return sections;
}
export function openNodeEditor({kind,item,course,renameOnly=false,focus='details',classOptions,canEdit,onDone}){
  const dialog=el('dialog','class-settings-dialog classes2-node-editor'),form=el('form'),body=el('div','class-settings-body'),footer=el('footer','class-settings-footer'),msg=el('p','form-note');
  const headingText=(renameOnly?'Rename ':item?'Edit ':'Create ')+kind;
  dialog.setAttribute('aria-label',headingText);msg.setAttribute('role','alert');
  const title=el('input');title.required=true;title.maxLength=200;title.value=item?.title||'';
  const details=section('details',item&&!renameOnly?'Details':'');
  details.append(field(kind[0].toUpperCase()+kind.slice(1)+' name',title));
  const sections=composeNodeSections({kind,item,course,renameOnly,classOptions});
  body.append(details,...sections.map(s=>s.element),msg);
  const save=button(item?'Done':'Create '+kind,()=>{},'primary');save.type='submit';
  const cancel=button('Cancel',()=>dialog.close()),close=button('×',()=>dialog.close(),'quiet');close.setAttribute('aria-label','Close '+headingText);
  footer.append(cancel,save);
  const header=el('header','class-settings-head'),heading=el('div');heading.append(el('p','eyebrow',kind.toUpperCase()),el('h2','',headingText));
  header.append(heading,close);form.append(header,body,footer);dialog.append(form);document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  dialog.addEventListener('cancel',e=>{if(save.disabled)e.preventDefault();});
  form.onsubmit=async e=>{
    e.preventDefault();if(!canEdit()||save.disabled)return;
    const name=title.value.trim();if(!name){msg.textContent='Name is required.';return;}
    const removeMemberIds=sections.flatMap(part=>part.selectedRemovalIds?.()||[]);
    if(removeMemberIds.length&&!confirm('Remove selected students? They will lose access and cannot rejoin this class using its invitation. Past submissions will be retained.'))return;
    save.disabled=cancel.disabled=close.disabled=true;msg.textContent='';
    try{
      const patch={};if(item&&name!==item.title)patch.title=name;
      for(const part of sections)Object.assign(patch,part.changedPatch());
      if(await onDone({name,patch,removeMemberIds})!==false)dialog.close();
    }catch(e){msg.textContent=e.message;}
    finally{save.disabled=cancel.disabled=close.disabled=false;}
  };
  dialog.showModal();
  const rosterTarget=focus==='roster'?sections.find(s=>s.rosterHeading)?.rosterHeading:null;
  (rosterTarget||title).focus();
  return dialog;
}
