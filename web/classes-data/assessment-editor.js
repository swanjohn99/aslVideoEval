import {defaultAssessment,EXPECTED_RESPONSE_FORMAT_OPTIONS,hasLegacyAssessment,validateAssessment} from '../../shared/classes-data/instructional-content.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const field=(label,control)=>{const n=el('label',label);n.append(control);return n;};
let radioSequence=0;
function radioChoices(label,options,value){
  const root=el('fieldset');root.className='classes2-response-choices';
  root.append(el('legend',label));
  const group=el('div');group.className='classes2-radio-group';root.append(group);
  const name='classes2-choice-'+(++radioSequence),inputs=[];
  const api={element:root,onchange:null,get value(){return inputs.find(x=>x.checked)?.value;},set value(v){for(const x of inputs)x.checked=x.value===v;}};
  for(const [key,title] of options){
    const input=el('input');input.type='radio';input.name=name;input.value=key;input.checked=key===value;
    const labelNode=el('label');labelNode.append(input,document.createTextNode(title));group.append(labelNode);inputs.push(input);
    input.onchange=()=>api.onchange?.();
  }
  return api;
}
function check(label,value){const input=el('input');input.type='checkbox';input.checked=value;const l=el('label');l.className='classes2-check';l.append(input,document.createTextNode(label));return {input,field:l};}
function number(value,min=0,step=1){
  const n=el('input');n.type='number';n.min=String(min);n.step=String(step);n.value=value??'';return n;
}
// Assignment response guidance and video recording restrictions shared by Classes2 and Assignment Library.
// Video prompts, rich text, and timestamped quiz checkpoints are authored in Studio.
export function createAssessmentEditor(item,{onChange=()=>{}}={}){
  const root=el('section');root.className='class-settings-section classes2-assessment-editor';root.dataset.editorSection='assessment';root.append(el('h3','Assignment options'));
  if(!item.assessment&&hasLegacyAssessment(item)){
    root.append(el('p','This assignment uses an older assessment definition. Its existing settings are retained; migration is not connected.'));
    return {element:root,changedPatch:()=>({}),getValue:()=>null,setDisabled:()=>{}};
  }
  const original=item.assessment??null;
  const active=original?.type==='submission'?structuredClone(original):defaultAssessment('submission');
  const baseline=canonicalJson(active);
  if(original?.type==='quiz'){
    root.append(el('p','Video quiz checkpoints are now authored directly on the video in Studio.'));
  }
  const panel=el('div');panel.className='classes2-assessment-panel';root.append(panel);
  const response=radioChoices('Expected response format',EXPECTED_RESPONSE_FORMAT_OPTIONS,active.response_mode);
  const guidanceNote=el('p','Shown as instructional guidance only. Both video and written response tools remain available to students.');
  guidanceNote.className='classes2-field-note';
  response.element.append(guidanceNote);
  const continuous=check('Continuous recording only',active.continuous_recording),timed=check('Time-limited recording',active.timed_recording);
  const limit=number(active.time_limit_seconds??120,1),attempts=number(active.max_attempts,1);
  const video=el('div'),limitField=field('Time limit (seconds)',limit);
  video.className='classes2-recording-settings';video.append(el('h4','Video recording settings'),timed.field,limitField,continuous.field);
  let locked=false;
  function sync(){
    const isTimed=timed.input.checked;
    response.element.disabled=locked;
    continuous.input.disabled=locked;
    timed.input.disabled=locked;
    limitField.hidden=!isTimed;
    limit.disabled=locked||!isTimed;
    attempts.disabled=locked;
  }
  const notify=()=>{sync();onChange();};
  response.onchange=timed.input.onchange=continuous.input.onchange=notify;
  limit.oninput=attempts.oninput=()=>onChange();
  sync();
  panel.append(response.element,video,field('Maximum attempts (blank = unlimited)',attempts));
  const read=()=>{const isTimed=timed.input.checked;return {
    type:'submission',response_mode:response.value||'choice',continuous_recording:continuous.input.checked,
    timed_recording:isTimed,time_limit_seconds:isTimed?Number(limit.value):null,max_attempts:attempts.value===''?null:Number(attempts.value)
  };};
  return {
    element:root,
    getValue:()=>validateAssessment(read()),
    setDisabled(flag){locked=Boolean(flag);sync();},
    changedPatch(){
      const value=validateAssessment(read());
      return canonicalJson(value)===baseline?{}:{assessment:value};
    }
  };
}
