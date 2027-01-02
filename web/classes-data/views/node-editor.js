import {createAssessmentEditor} from '../assessment-editor.js';
import {isDirectLink} from '../../../shared/classes-data/instructional-permissions.js';
import {isCanonicalQuizAssignment} from '../../../shared/classes-data/studio-records.js';
import {createScheduleSection} from './schedule-section.js';
import {createClassSettingsSection} from './class-settings-section.js';
import {button,cloneHtmlTemplate} from './controls.js';
import {planChildDates} from '../child-dates.js';

export const isLinkedLibraryItem=isDirectLink;

export function studioEditUrl({kind,item,unit,course}){
  if((kind!=='lesson'&&kind!=='assignment')||!item?.id||!unit?.id||!course?.id||isLinkedLibraryItem(item)||isLinkedLibraryItem(unit)||isLinkedLibraryItem(course))return null;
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

function composeLibraryNodeSections(kind,item,factories){
  return kind==='assignment'&&!isCanonicalQuizAssignment(item)?[(factories.assessment||createAssessmentEditor)(item,{libraryMode:true})]:[];
}
function resolveInheritedResponseMode(item){
  return item.expected_response_format??(item.response_mode_override===null?item.assessment?.response_mode:null);
}
// Composition is deliberately ordered from the base node to its specialization.
// Dependency injection is limited to the view factories for DOM-free tests.
export function composeNodeSections({kind,item,course,unit,renameOnly=false,classOptions,mode='classes'},factories={}){
  if(!item||renameOnly)return [];
  if(mode==='library')return composeLibraryNodeSections(kind,item,factories);
  const classSettings=kind==='class'?(factories.classSettings||createClassSettingsSection)(item,classOptions):null;
  const schedule=(factories.schedule||createScheduleSection)(kind,item,course,kind==='class'?(classSettings||{}):{unit});
  const sections=[schedule];
  if(classSettings){sections.push(classSettings);classSettings.element?.addEventListener?.('input',()=>schedule.refresh?.());classSettings.element?.addEventListener?.('change',()=>schedule.refresh?.());}
  if(kind==='assignment'){
    if(!isCanonicalQuizAssignment(item)){
      sections.push((factories.assessment||createAssessmentEditor)(item,{inheritedResponseMode:resolveInheritedResponseMode(item)}));
    }
    sections.push(schedule.assignmentDeadline);
  }
  return sections;
}
export function bindStudioAuthoringCallout({callout,kind,item,unit,course,renameOnly,canEdit,onEditInStudio,editInStudioDisabledReason,studioLabel=null,studioReadOnly=false,dialog}){
  const isLeaf=(kind==='lesson'||kind==='assignment')&&Boolean(item)&&!renameOnly;
  const linked=isLinkedLibraryItem(item)||isLinkedLibraryItem(unit)||isLinkedLibraryItem(course);
  const viewOnly=Boolean(studioReadOnly||linked);
  const eligible=isLeaf&&(Boolean(onEditInStudio)||Boolean(editInStudioDisabledReason));
  if(!eligible){
    callout.remove();
    return ()=>{};
  }
  callout.querySelector('p').textContent=viewOnly
    ? (kind==='assignment'
      ? 'Instruction text, video, and timestamped quiz checkpoints are controlled by the linked Library source. View them in Studio.'
      : 'Instruction text, video, and timed comments are controlled by the linked Library source. View them in Studio.')
    : (kind==='assignment'
      ? 'Instruction text, video upload/recording, and timestamped quiz checkpoints are edited in Studio.'
      : 'Instruction text, video upload/recording, and timed comments are edited in Studio.');
  const studioBtn=callout.querySelector('[data-edit-studio]');
  studioBtn.textContent=studioLabel||(viewOnly?'View in Studio':'Edit in Studio');
  const sync=()=>{
    const rawReason=typeof editInStudioDisabledReason==='function'?editInStudioDisabledReason():(editInStudioDisabledReason||'');
    const reason=rawReason||(!viewOnly&&!canEdit()?'This workspace tab is read-only. Use the active editor tab to edit in Studio.':'');
    const disabled=Boolean(reason)||!onEditInStudio;
    studioBtn.disabled=disabled;
    if(disabled&&reason){
      studioBtn.title=reason;
      studioBtn.setAttribute('aria-description',reason);
    }else{
      studioBtn.removeAttribute('title');
      studioBtn.removeAttribute('aria-description');
    }
  };
  studioBtn.onclick=()=>{sync();if(studioBtn.disabled||(!viewOnly&&!canEdit()))return;dialog.close();onEditInStudio();};
  sync();
  return sync;
}

function mountAccessCallout(callout, assignmentAccessOptions) {
  const accessCallout=cloneHtmlTemplate('node-editor-access-callout-template');
  const summaryEl=accessCallout.querySelector('[data-access-summary]');
  const manageBtn=accessCallout.querySelector('[data-manage-access]');
  const updateSummary=text=>{if(typeof text==='string')summaryEl.textContent=text;};
  updateSummary(assignmentAccessOptions.summaryText?.()||'All students');
  manageBtn.onclick=()=>assignmentAccessOptions.onOpenAccess?.(updateSummary);
  callout.before(accessCallout);
}

function mountAccommodationsCallout(callout, assignmentAccommodationsOptions) {
  const accCallout=cloneHtmlTemplate('node-editor-accommodations-callout-template');
  const manageBtn=accCallout.querySelector('[data-manage-accommodations]');
  manageBtn.onclick=()=>assignmentAccommodationsOptions.onOpenAccommodations?.();
  callout.before(accCallout);
}

function configureClassesAssignmentExtras({body,callout,mode,kind,item,renameOnly,lockedActivity,splitNotice,assignmentAccessOptions,assignmentAccommodationsOptions}){
  const banner=body.querySelector('.classes-lock-banner');
  const isClassesAssignment=mode!=='library'&&kind==='assignment'&&Boolean(item)&&!renameOnly;
  const started=Number(lockedActivity?.students_started||0);
  if(isClassesAssignment&&(started>0||splitNotice)){
    const submitted=Number(lockedActivity?.students_submitted||0);
    banner.querySelector('strong').textContent=splitNotice?.title
      || `Students have started this assignment (${started} started · ${submitted} submitted).`;
    const note=banner.querySelector('p');
    if(note&&splitNotice?.message)note.textContent=splitNotice.message;
  }else banner.remove();
  if(!isClassesAssignment)return;
  if(assignmentAccessOptions)mountAccessCallout(callout,assignmentAccessOptions);
  if(!isCanonicalQuizAssignment(item)&&assignmentAccommodationsOptions){
    mountAccommodationsCallout(callout,assignmentAccommodationsOptions);
  }
}

const NODE_EDITOR_DEFAULTS={
  item:null,
  course:null,
  unit:null,
  renameOnly:false,
  mode:'classes',
  classOptions:undefined,
  assignmentAccessOptions:null,
  assignmentAccommodationsOptions:null,
  lockedActivity:null,
  splitNotice:null,
  onEditInStudio:null,
  editInStudioDisabledReason:null,
  studioLabel:null,
  studioReadOnly:false
};

function confirmChildDates(plan,requestAll){
  const dialog=cloneHtmlTemplate('child-date-reset-template');
  const {all,conflicts}=plan;
  const counts=['unit','lesson','assignment'].map(kind=>{
    const count=conflicts.filter(entry=>entry.kind===kind).length;
    return count?count+' '+kind+(count===1?'':'s'):'';
  }).filter(Boolean);
  dialog.querySelector('[data-reset-summary]').textContent=counts.length?
    'Schedules outside the new dates — '+counts.join(', ')+'.':
    'This will reset every scheduled item below this level and save your edits.';
  dialog.querySelector('[data-all-count]').textContent=String(all.length);
  dialog.querySelector('[data-conflict-count]').textContent=String(conflicts.length);
  if(!conflicts.length)dialog.querySelector('[data-conflict-option]').remove();
  if(requestAll)dialog.querySelector('input[value="all"]').checked=true;
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      const scope=dialog.querySelector('input:checked').value;
      dialog.remove();
      resolve(dialog.returnValue==='apply'?{scope,entries:plan[scope]}:null);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function openNodeEditor(options){
  const {kind,item,course,unit,renameOnly,mode,classOptions,assignmentAccessOptions,assignmentAccommodationsOptions,lockedActivity,splitNotice,canEdit,onDone,onEditInStudio,editInStudioDisabledReason,studioLabel,studioReadOnly}={...NODE_EDITOR_DEFAULTS,...options};
  if(!canEdit())return;
  const dialog=cloneHtmlTemplate('classes-node-editor-template'),form=dialog.querySelector('form'),body=dialog.querySelector('.class-settings-body'),msg=body.querySelector('[role="alert"]');
  const headingText=(renameOnly?'Rename ':item?'Edit ':'Create ')+kind;
  dialog.setAttribute('aria-label',headingText);
  dialog.querySelector('.eyebrow').textContent=kind.toUpperCase();
  dialog.querySelector('h2').textContent=headingText;
  const title=body.querySelector('[data-name]');title.value=item?.title||'';
  title.readOnly=!canEdit()||(kind!=='class'&&Boolean(isLinkedLibraryItem(item)||isLinkedLibraryItem(unit)||isLinkedLibraryItem(course)));
  body.querySelector('[data-name-label]').textContent=kind[0].toUpperCase()+kind.slice(1)+' name';
  if(!item||renameOnly)body.querySelector('[data-editor-section="details"] h3').remove();
  const sections=composeNodeSections({kind,item,course,unit,renameOnly,classOptions,mode});
  const callout=body.querySelector('[data-editor-section="studio-authoring"]');
  callout.before(...sections.map(s=>s.element));
  configureClassesAssignmentExtras({body,callout,mode,kind,item,renameOnly,lockedActivity,splitNotice,assignmentAccessOptions,assignmentAccommodationsOptions});
  const syncStudioLauncher=bindStudioAuthoringCallout({callout,kind,item,unit,course,renameOnly,canEdit,onEditInStudio,editInStudioDisabledReason,studioLabel,studioReadOnly,dialog});
  const save=dialog.querySelector('[data-save]'),cancel=dialog.querySelector('[data-cancel]'),close=dialog.querySelector('[data-close]');
  const canReset=mode==='classes'&&item&&!renameOnly&&(kind==='unit'||kind==='class');
  let requestAll=false;
  if(canReset){
    const reset=button('Reset all child dates…',()=>{
      requestAll=true;
      try{form.requestSubmit(save);}finally{requestAll=false;}
    });
    reset.dataset.resetChildDates='';
    sections[0].element.append(reset);
  }
  save.textContent=item?'Done':'Create '+kind;
  const values=()=>JSON.stringify([...body.querySelectorAll('input,select,textarea')].map(control=>[control.value,control.checked]));
  const originalValues=values();
  const dismiss=()=>{
    if(saving){msg.textContent='Saving changes… Please wait before closing.';return;}
    const changed=values()!==originalValues;
    if(changed&&!confirm('Discard unsaved changes?'))return;
    dialog.close();
  };
  cancel.onclick=close.onclick=dismiss;
  close.setAttribute('aria-label','Close '+headingText);
  document.body.append(dialog);
  dialog.onclose=()=>dialog.remove();
  let saving=false;
  const updateSave=()=>{save.disabled=saving||!canEdit()||sections.some(part=>!part.focusError&&part.valid&&!part.valid());};
  dialog.addEventListener('classes-edit-access-change',()=>{syncStudioLauncher();updateSave();});
  form.addEventListener('schedule-validity-change',updateSave);updateSave();
  dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
  async function resolveNodeDateReset(patch) {
    if (!canReset) return undefined;
    if (!requestAll && !['starts_at', 'ends_at', 'timezone'].some(key => Object.hasOwn(patch, key))) {
      return undefined;
    }
    const plan = planChildDates(course, item, patch);
    if (requestAll && !plan.all.length) {
      msg.textContent = 'There are no child dates to reset.';
      msg.scrollIntoView({block: 'nearest'});
      return null;
    }
    if (!requestAll && !plan.conflicts.length) return undefined;
    msg.textContent = '';
    const dateReset = await confirmChildDates(plan, requestAll);
    if (!dateReset) return null;
    if (!canEdit()) throw Error('This workspace is read-only.');
    return dateReset;
  }

  form.onsubmit=async e=>{
    e.preventDefault();if(!canEdit()||save.disabled)return;
    const invalid=sections.find(part=>part.focusError&&!part.valid());
    if(invalid){invalid.focusError();return;}
    const name=title.value.trim();if(!name){msg.textContent='Name is required.';return;}
    saving=true;save.disabled=cancel.disabled=close.disabled=true;msg.textContent='Saving changes… Please wait before closing.';
    const controls=[...body.querySelectorAll('input,select,textarea,button')].map(control=>[control,control.disabled]);
    for(const [control] of controls)control.disabled=true;
    try{
      const patch={};if(item&&name!==item.title)patch.title=name;
      for(const part of sections)Object.assign(patch,part.changedPatch());
      const dateReset=await resolveNodeDateReset(patch);
      if(dateReset===null)return;
      if(await onDone({name,patch,...(dateReset!==undefined?{dateReset}:{})})!==false)dialog.close();
      else msg.textContent='Changes were not saved. Review and retry.';
    }catch(e){msg.textContent=e.message;}
    finally{saving=false;for(const [control,disabled] of controls)control.disabled=disabled;cancel.disabled=close.disabled=false;updateSave();}
  };
  dialog.showModal();
  title.focus();
  return dialog;
}
