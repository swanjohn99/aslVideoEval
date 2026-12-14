import {defaultAssessment,EXPECTED_RESPONSE_FORMAT_OPTIONS,expectedResponseFormatLabel,hasLegacyAssessment,VALID_RESPONSE_MODES,validateAssessment} from '../../shared/classes-data/instructional-content.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
const el=(tag,text,className)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(className)n.className=className;return n;};
const SVG_NS='http://www.w3.org/2000/svg';
const CHOICE_ICONS={
  video:[['path','m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5'],['rect','2 6 14 12 2']],
  written:[['path','M12 20h9'],['path','M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z']],
  both:[['rect','3 3 18 18 2'],['path','M8 12h8'],['path','M12 8v8']],
  choice:[['circle','12 12 9'],['path','m9 12 2 2 4-4']]
};
function choiceIcon(key){
  const svg=document.createElementNS(SVG_NS,'svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','classes-choice-icon');
  for(const [tag,spec] of CHOICE_ICONS[key]||[]){
    const shape=document.createElementNS(SVG_NS,tag);
    if(tag==='path')shape.setAttribute('d',spec);
    else if(tag==='rect'){const [x,y,w,h,rx]=spec.split(' ');shape.setAttribute('x',x);shape.setAttribute('y',y);shape.setAttribute('width',w);shape.setAttribute('height',h);shape.setAttribute('rx',rx);}
    else if(tag==='circle'){const [cx,cy,r]=spec.split(' ');shape.setAttribute('cx',cx);shape.setAttribute('cy',cy);shape.setAttribute('r',r);}
    svg.append(shape);
  }
  return svg;
}
let radioSequence=0;
function radioChoices(label,options,value){
  const root=el('fieldset',null,'classes-response-choices');
  root.append(el('legend',label));
  const group=el('div',null,'classes-choice-grid');root.append(group);
  const name='classes-choice-'+(++radioSequence),inputs=[];
  const api={element:root,inputs,onchange:null,get value(){return inputs.find(x=>x.checked)?.value;},set value(v){for(const x of inputs)x.checked=x.value===v;}};
  for(const [key,title] of options){
    const input=el('input',null,'classes-choice-input');input.type='radio';input.name=name;input.value=key;input.checked=key===value;
    const labelNode=el('label',null,'classes-choice-card');
    labelNode.append(input,choiceIcon(key),el('span',title,'classes-choice-label'));
    group.append(labelNode);inputs.push(input);
    input.onchange=()=>api.onchange?.();
  }
  return api;
}
function check(label,value,hint){
  const input=el('input');input.type='checkbox';input.checked=value;
  const l=el('label',null,'classes-check');
  const text=el('span',label);
  if(hint){text.append(document.createTextNode(' '),el('span',hint,'classes-check-hint'));}
  l.append(input,text);
  return {input,field:l};
}
function number(value,min=0,step=1){
  const n=el('input');n.type='number';n.min=String(min);n.step=String(step);n.value=value??'';return n;
}
// Assignment response guidance and video recording restrictions shared by Classes and Assignment Library.
// Video prompts, rich text, and timestamped quiz checkpoints are authored in Studio.
export function createAssessmentEditor(item,{onChange=()=>{},libraryMode=false,inheritedResponseMode=null}={}){
  const root=el('section',null,'class-settings-section classes-assessment-editor');root.dataset.editorSection='assessment';root.append(el('h3',libraryMode?'Expected response format':'Assignment options'));
  if(libraryMode){
    const initialMode=VALID_RESPONSE_MODES.includes(item?.expected_response_format)
      ?item.expected_response_format
      :(VALID_RESPONSE_MODES.includes(item?.assessment?.response_mode)?item.assessment.response_mode:'choice');
    const panel=el('div',null,'classes-assessment-panel');root.append(panel);
    const response=radioChoices('Expected response format',EXPECTED_RESPONSE_FORMAT_OPTIONS,initialMode);
    const guidanceNote=el('p','Saved as the Library default. Recording restrictions, time limits, and attempt limits are configured per class.','classes-field-note');
    response.element.append(guidanceNote);
    panel.append(response.element);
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
    root.append(el('p','This assignment uses an older assessment definition. Its existing settings are retained; migration is not connected.'));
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
  if(original?.type==='quiz'){
    root.append(el('p','Video quiz checkpoints are now authored directly on the video in Studio.'));
  }
  const panel=el('div',null,'classes-assessment-panel');root.append(panel);
  const response=radioChoices('Expected response format',EXPECTED_RESPONSE_FORMAT_OPTIONS,active.response_mode);
  const useInherited=hasInherited
    ?check(`Use Library default (${expectedResponseFormatLabel(inheritedResponseMode)||inheritedResponseMode})`,initialOverride===null)
    :null;
  if(useInherited){
    useInherited.field.classList.add('classes-use-library-default');
    response.element.prepend(useInherited.field);
  }
  const guidanceNote=el('p','Shown as instructional guidance only. Both video and written response tools remain available to students.','classes-field-note');
  response.element.append(guidanceNote);
  const continuous=check('Continuous recording only',active.continuous_recording,'(no pausing)');
  const timed=check('Time-limited recording',active.timed_recording);
  const limit=number(active.time_limit_seconds??120,1);limit.className='classes-compact-num';limit.setAttribute('aria-label','Time limit in seconds');
  const limitInline=el('span',null,'classes-limit-inline');limitInline.append(limit,el('span','seconds','classes-unit'));
  const timedRow=el('div',null,'classes-timed-row');timedRow.append(timed.field,limitInline);
  const video=el('div',null,'classes-recording-settings');video.append(el('h4','Video recording rules'),timedRow,continuous.field);
  const attempts=number(active.max_attempts,1);attempts.placeholder='Unlimited';attempts.className='classes-attempts-input';
  const attemptsLabel=el('label','Maximum attempts');attemptsLabel.append(attempts);
  const attemptsWrap=el('div',null,'classes-attempts-field');attemptsWrap.append(attemptsLabel,el('span','Leave blank for unlimited','classes-field-note'));
  const row=el('div',null,'classes-assessment-row');row.append(video,attemptsWrap);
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
  panel.append(response.element,row);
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
