import {defaultAssessment,EXPECTED_RESPONSE_FORMAT_OPTIONS,expectedResponseFormatLabel,hasLegacyAssessment,VALID_RESPONSE_MODES,validateAssessment} from '../../shared/classes-data/instructional-content.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {cloneHtmlTemplate} from './views/controls.js';
let radioSequence=0;
function radioChoices(root,value){
  const inputs=Array.from(root.querySelectorAll('input[type="radio"]'));
  const name='classes-choice-'+(++radioSequence),labels=new Map(EXPECTED_RESPONSE_FORMAT_OPTIONS);
  const api={element:root,inputs,onchange:null,get value(){return inputs.find(x=>x.checked)?.value;},set value(v){for(const x of inputs)x.checked=x.value===v;}};
  for(const input of inputs){
    input.name=name;input.checked=input.value===value;
    input.closest('label').querySelector('.classes-choice-label').textContent=labels.get(input.value);
    input.onchange=()=>api.onchange?.();
  }
  return api;
}
// Assignment response guidance and video recording restrictions shared by Classes and Assignment Library.
// Video prompts, rich text, and timestamped quiz checkpoints are authored in Studio.
export function createAssessmentEditor(item,{onChange=()=>{},libraryMode=false,inheritedResponseMode=null}={}){
  const root=cloneHtmlTemplate('classes-assessment-template'),$=selector=>root.querySelector(selector);
  $('h3').textContent=libraryMode?'Expected response format':'Assignment options';
  const legacy=$('[data-legacy]'),quiz=$('[data-quiz]'),panel=$('.classes-assessment-panel');
  const choices=$('.classes-response-choices'),inheritField=$('[data-inherit-field]'),row=$('.classes-assessment-row');
  if(libraryMode||item.assessment||!hasLegacyAssessment(item))legacy.remove();
  if(libraryMode||item.assessment?.type!=='quiz')quiz.remove();
  if(libraryMode){
    const initialMode=VALID_RESPONSE_MODES.includes(item?.expected_response_format)
      ?item.expected_response_format
      :(VALID_RESPONSE_MODES.includes(item?.assessment?.response_mode)?item.assessment.response_mode:'choice');
    inheritField.remove();row.remove();
    const response=radioChoices(choices,initialMode);
    $('[data-guidance]').textContent='Saved as the Library default. Recording restrictions, time limits, and attempt limits are configured per class.';
    let locked=false;
    const sync=()=>{response.element.disabled=locked;};
    response.onchange=()=>onChange();
    sync();
    const read=()=>VALID_RESPONSE_MODES.includes(response.value)?response.value:'choice';
    return {
      element:root,
      getValue:read,
      setDisabled(flag){locked=Boolean(flag);sync();},
      changedPatch(){
        const mode=read();
        return mode===initialMode?{}:{expected_response_format:mode};
      }
    };
  }
  if(!item.assessment&&hasLegacyAssessment(item)){
    panel.remove();
    return {element:root,changedPatch:()=>({}),getValue:()=>null,setDisabled:()=>{}};
  }
  const original=item.assessment??null;
  const active=original?.type==='submission'?structuredClone(original):defaultAssessment('submission');
  const hasInherited=VALID_RESPONSE_MODES.includes(inheritedResponseMode);
  const initialOverride=hasInherited?(item?.response_mode_override??null):undefined;
  if(hasInherited){
    active.response_mode=initialOverride??inheritedResponseMode;
  }
  const baseline=canonicalJson(active);
  const response=radioChoices(choices,active.response_mode);
  const useInherited=hasInherited?{field:inheritField,input:inheritField.querySelector('input')}:null;
  if(useInherited){
    useInherited.input.checked=initialOverride===null;
    inheritField.querySelector('span').textContent=`Use Library default (${expectedResponseFormatLabel(inheritedResponseMode)||inheritedResponseMode})`;
  }else inheritField.remove();
  const continuous={input:$('[data-continuous]')},timed={input:$('[data-timed]')};
  continuous.input.checked=active.continuous_recording;
  timed.input.checked=active.timed_recording;
  const limit=$('[data-limit]'),limitInline=$('.classes-limit-inline'),attempts=$('[data-attempts]');
  limit.value=active.time_limit_seconds??120;
  attempts.value=active.max_attempts??'';
  let locked=false;
  function sync(){
    const isTimed=timed.input.checked;
    const inheriting=Boolean(useInherited&&useInherited.input.checked);
    if(useInherited){
      useInherited.input.disabled=locked;
      if(inheriting)response.value=inheritedResponseMode;
    }
    response.element.disabled=locked;
    for(const radio of response.inputs)radio.disabled=locked||inheriting;
    continuous.input.disabled=locked;
    timed.input.disabled=locked;
    limitInline.hidden=!isTimed;
    limit.disabled=locked||!isTimed;
    attempts.disabled=locked;
  }
  const notify=()=>{sync();onChange();};
  if(useInherited){
    useInherited.input.onchange=()=>{
      if(useInherited.input.checked)response.value=inheritedResponseMode;
      notify();
    };
  }
  response.onchange=()=>{
    if(useInherited&&useInherited.input.checked)useInherited.input.checked=false;
    notify();
  };
  timed.input.onchange=continuous.input.onchange=notify;
  limit.oninput=attempts.oninput=()=>onChange();
  sync();
  const read=()=>{
    const isTimed=timed.input.checked;
    const inheriting=Boolean(useInherited&&useInherited.input.checked);
    return {
      type:'submission',
      response_mode:inheriting?inheritedResponseMode:(response.value||'choice'),
      continuous_recording:continuous.input.checked,
      timed_recording:isTimed,
      time_limit_seconds:isTimed?Number(limit.value):null,
      max_attempts:attempts.value===''?null:Number(attempts.value)
    };
  };
  return {
    element:root,
    getValue:()=>validateAssessment(read()),
    setDisabled(flag){locked=Boolean(flag);sync();},
    changedPatch(){
      const value=validateAssessment(read());
      const patch=canonicalJson(value)===baseline?{}:{assessment:value};
      if(hasInherited){
        const currentOverride=useInherited.input.checked?null:(response.value||'choice');
        if(currentOverride!==initialOverride)patch.response_mode_override=currentOverride;
      }
      return patch;
    }
  };
}
