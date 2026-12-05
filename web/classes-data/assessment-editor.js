import {defaultAssessment,hasLegacyAssessment,validateAssessment} from '../../shared/classes-data/instructional-content.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const button=(text,fn)=>{const b=el('button',text);b.type='button';b.className='secondary';b.onclick=fn;return b;};
const field=(label,control)=>{const n=el('label',label);n.append(control);return n;};
function select(options,value){
  const s=el('select');for(const [key,label] of options){const o=el('option',label);o.value=key;s.append(o);}s.value=value;return s;
}
let radioSequence=0;
function radioChoices(label,options,value,segmented=false){
  const root=el('fieldset');root.className=segmented?'classes2-type-switch':'classes2-response-choices';
  root.append(el('legend',label));
  const group=el('div');group.className='classes2-radio-group';root.append(group);
  const name='classes2-choice-'+(++radioSequence),inputs=[];
  const api={element:root,onchange:null,get value(){return inputs.find(x=>x.checked)?.value;},set value(v){for(const x of inputs)x.checked=x.value===v;}};
  for(const [key,title] of options){
    const input=el('input');input.type='radio';input.name=name;input.value=key;input.checked=key===value;
    const label=el('label');label.append(input,document.createTextNode(title));group.append(label);inputs.push(input);
    input.onchange=()=>api.onchange?.();
  }
  return api;
}
function check(label,value){const input=el('input');input.type='checkbox';input.checked=value;const l=el('label');l.className='classes2-check';l.append(input,document.createTextNode(label));return {input,field:l};}
function number(value,min=0,step=1){
  const n=el('input');n.type='number';n.min=String(min);n.step=String(step);n.value=value??'';return n;
}
function quizQuestionEditor(q,onRemove){
  const root=el('fieldset');root.append(el('legend','Question'));
  const time=number(q.timestamp_ms/1000,0,0.001),prompt=el('textarea');prompt.value=q.question;
  const type=select([['written_response','Written answer'],['multiple_choice','Multiple choice']],q.type);
  const options=el('textarea');options.value=(q.choices||[]).join('\n');options.rows=3;
  const answer=number(q.correct_choice==null?'':q.correct_choice+1,1);
  const choiceFields=el('div');choiceFields.append(field('Choices (one per line)',options),field('Correct choice number (optional; teacher only)',answer));
  const refresh=()=>{choiceFields.hidden=type.value!=='multiple_choice';};type.onchange=refresh;refresh();
  root.append(field('Video timestamp (seconds)',time),field('Question type',type),field('Question',prompt),choiceFields,button('Remove question',onRemove));
  return {root,value(){
    if(time.value===''||!Number.isFinite(Number(time.value))||!Number.isSafeInteger(Math.round(Number(time.value)*1000)))throw Error('Enter a valid video timestamp.');
    const result={id:q.id,timestamp_ms:Math.round(Number(time.value)*1000),type:type.value,question:prompt.value.trim()};
    if(type.value==='multiple_choice'){
      result.choices=options.value.split('\n').map(s=>s.trim()).filter(Boolean);
      if(answer.value!==''||Object.hasOwn(q,'correct_choice'))result.correct_choice=answer.value===''?null:Number(answer.value)-1;
    }
    return result;
  }};
}
// Both assessment variants use one editor. Changing mode replaces the active
// definition, never serializes both panels. Existing legacy fields are kept
// intact until an explicit migration is implemented.
export function createAssessmentEditor(item){
  const root=el('section');root.className='class-settings-section classes2-assessment-editor';root.dataset.editorSection='assessment';root.append(el('h3','Assignment options'));
  if(!item.assessment&&hasLegacyAssessment(item)){
    root.append(el('p','This assignment uses an older assessment definition. Its existing quiz or response settings are retained; migration is not connected.'));
    return {element:root,changedPatch:()=>({})};
  }
  const original=item.assessment??null;
  let active=original?structuredClone(original):defaultAssessment();
  const baseline=canonicalJson(active);let modeChanged=false;
  const mode=radioChoices('Assignment type',[['submission','Submission'],['quiz','Quiz']],active.type,true);
  const panel=el('div');panel.className='classes2-assessment-panel';root.append(mode.element,panel);
  let read=()=>active;let lastMode=active.type;
  function render(){
    panel.replaceChildren();
    if(active.type==='submission'){
      const response=radioChoices('Student response',[['video','Video response only'],['written','Written response only'],['both','Video and written response']],active.response_mode);
      const continuous=check('Continuous recording only',active.continuous_recording),timed=check('Time-limited recording',active.timed_recording);
      const limit=number(active.time_limit_seconds??120,1),attempts=number(active.max_attempts,1);
      const video=el('div'),limitField=field('Time limit (seconds)',limit);
      video.className='classes2-recording-settings';video.append(el('h4','Video recording settings'),timed.field,limitField,continuous.field);
      function sync(){const hasVideo=response.value!=='written';video.hidden=!hasVideo;continuous.input.disabled=timed.input.disabled=!hasVideo;limitField.hidden=!timed.input.checked;limit.disabled=!hasVideo||!timed.input.checked;}
      response.onchange=timed.input.onchange=sync;sync();
      panel.append(response.element,video,field('Maximum attempts (blank = unlimited)',attempts));
      read=()=>{const hasVideo=response.value!=='written',isTimed=hasVideo&&timed.input.checked;return {
        type:'submission',response_mode:response.value,continuous_recording:hasVideo&&continuous.input.checked,
        timed_recording:isTimed,time_limit_seconds:isTimed?Number(limit.value):null,max_attempts:attempts.value===''?null:Number(attempts.value)
      };};
    }else{
      const written=check('Enable additional written response',active.written_response_enabled),questions=el('div'),editors=[];
      function add(q){
        const editor=quizQuestionEditor(q,()=>{editors.splice(editors.indexOf(editor),1);editor.root.remove();});
        editors.push(editor);questions.append(editor.root);
      }
      for(const q of active.questions)add(q);
      panel.append(el('h4','Checkpoint questions'),el('p','Use the shared video reference above. Enter checkpoint timestamps in seconds; video playback is not connected in Classes 2.'),questions,button('+ Add checkpoint question',()=>add({id:crypto.randomUUID(),timestamp_ms:0,type:'written_response',question:''})),written.field);
      read=()=>({type:'quiz',written_response_enabled:written.input.checked,questions:editors.map(e=>e.value()).sort((a,b)=>a.timestamp_ms-b.timestamp_ms)});
    }
  }
  mode.onchange=()=>{
    if(mode.value===lastMode)return;
    if(!confirm('Replace the current assessment settings with '+(mode.value==='quiz'?'a quiz':'submission requirements')+'?')){mode.value=lastMode;return;}
    lastMode=mode.value;modeChanged=true;active=defaultAssessment(lastMode);render();
  };render();
  return {element:root,changedPatch(){
    const value=validateAssessment(read());
    return !modeChanged&&canonicalJson(value)===baseline?{}:{assessment:value};
  }};
}
