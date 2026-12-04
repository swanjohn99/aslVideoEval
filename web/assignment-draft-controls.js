// Shared authored controls. Every edit updates the caller's draft; no network writes.
export const assignmentDefaults=()=>({extra_time_seconds:null,max_attempts:1,continuous_recording_only:false,text_response_required:false,video_response_required:true,target:'',questions:[]});
export function createAssignmentDraftControls({host,getDraft,onChange=()=>{},isLocked=()=>false,hasVideo=()=>true,typeHost=null,onLayout=()=>{},videoTime=()=>0}){
  const root=document.createElement('fieldset');root.className='assignment-draft-controls';host.append(root);
  const typeRoot=document.createElement('div');typeRoot.className='assignment-type-selector';
  const drafts=new WeakMap();
  const groupId='assignment-'+crypto.randomUUID();
  function stateFor(draft){
    let state=drafts.get(draft);
    if(!state){
      state={type:draft.questions?.length?'quiz':'submission',submission:null,quiz:null,recording:null};
      drafts.set(draft,state);
    }
    return state;
  }
  function getType(){return stateFor(getDraft()).type;}
  function validate({allowIncomplete=false}={}){
    const draft=getDraft();
    if(getType()==='quiz'){
      if(!hasVideo())return 'Record or upload a quiz video.';
      if(!draft.questions?.length)return 'Add at least one quiz question.';
      if(draft.questions.some(q=>!q.prompt?.trim()||!Number.isFinite(q.at_seconds)||q.at_seconds<0||
        (q.question_type==='multiple_choice'&&(!q.options||q.options.length<2||q.options.some(v=>!v.trim())||!Number.isInteger(q.correct_option)||q.correct_option<0||q.correct_option>=q.options.length))))return 'Complete the quiz questions and correct answers.';
    }else{
      if(!draft.video_response_required&&!draft.text_response_required)return 'Select a student response type.';
      if(draft.extra_time_seconds!==null&&((!hasVideo()&&!allowIncomplete)||!Number.isInteger(draft.extra_time_seconds)||draft.extra_time_seconds<0||draft.extra_time_seconds>3600||!Number.isInteger(draft.max_attempts)||draft.max_attempts<1||draft.max_attempts>100))return 'Timed recording requires a video, 0–3600 extra seconds and 1–100 attempts.';
    }
    return '';
  }
  function switchType(draft,state,type){
    if(type===state.type)return;
    if(state.type==='quiz'){
      state.quiz={questions:structuredClone(draft.questions),text_response_required:draft.text_response_required};
      Object.assign(draft,state.submission||{extra_time_seconds:null,max_attempts:1,continuous_recording_only:false,text_response_required:false,video_response_required:true});
      draft.questions=[];
    }else{
      state.submission={extra_time_seconds:draft.extra_time_seconds,max_attempts:draft.max_attempts,continuous_recording_only:draft.continuous_recording_only,text_response_required:draft.text_response_required,video_response_required:draft.video_response_required};
      Object.assign(draft,{extra_time_seconds:null,max_attempts:1,continuous_recording_only:false,video_response_required:false,text_response_required:false,questions:[]},state.quiz||{});
    }
    state.type=type;onChange();render();
  }
  function radioGroup(host,label,name,options,value,change,locked){
    const field=document.createElement('fieldset'),legend=document.createElement('legend');
    field.className='assignment-choice-group';legend.textContent=label;field.append(legend);field.disabled=locked;
    for(const [key,title] of options){
      const line=document.createElement('label'),input=document.createElement('input');input.type='radio';input.name=groupId+'-'+name;input.value=key;input.checked=value===key;
      input.onchange=()=>{if(input.checked)change(key);};line.append(input,document.createTextNode(' '+title));field.append(line);
    }
    host.append(field);
  }
  function render(){
    const draft=getDraft(),locked=isLocked(),state=stateFor(draft),quiz=state.type==='quiz';root.replaceChildren();root.disabled=locked;
    typeRoot.replaceChildren();(typeHost||root).append(typeRoot);
    radioGroup(typeRoot,'Assignment type','type',[['submission','Submission'],['quiz','Quiz']],state.type,type=>switchType(draft,state,type),locked);
    onLayout(state.type);
    const legend=document.createElement('legend');legend.textContent=quiz?'Checkpoint questions':'Student response';root.append(legend);
    const field=(label,key,type='checkbox')=>{
      const line=document.createElement('label'),input=document.createElement('input');input.type=type;
      if(type==='checkbox')input.checked=!!draft[key];else input.value=draft[key]??'';
      if(type==='number'){input.min=key==='max_attempts'?'1':'0';input.max=key==='max_attempts'?'100':'3600';}
      input.onchange=()=>{draft[key]=type==='checkbox'?input.checked:Number(input.value);onChange();};
      line.append(document.createTextNode(label+' '),input);root.append(line);return input;
    };
    if(!quiz){
      const response=draft.video_response_required?(draft.text_response_required?'both':'video'):draft.text_response_required?'text':'';
      radioGroup(root,'Required response','response',[['video','Video response only'],['text','Written response only'],['both','Video and written response']],response,type=>{
        if(type==='text'&&draft.video_response_required){state.recording={extra_time_seconds:draft.extra_time_seconds,max_attempts:draft.max_attempts,continuous_recording_only:draft.continuous_recording_only};Object.assign(draft,{extra_time_seconds:null,max_attempts:1,continuous_recording_only:false});}
        if(type!=='text'&&!draft.video_response_required&&state.recording)Object.assign(draft,state.recording);
        draft.video_response_required=type!=='text';draft.text_response_required=type!=='video';onChange();render();
      },locked);
      if(draft.video_response_required){
    const timed=document.createElement('input');timed.type='checkbox';timed.checked=draft.extra_time_seconds!==null;
    const timedLabel=document.createElement('label');timedLabel.append(timed,document.createTextNode(' Time-limited video recording'));root.append(timedLabel);
    timed.disabled=locked;
    timed.onchange=()=>{draft.extra_time_seconds=timed.checked?0:null;if(!timed.checked)draft.max_attempts=1;onChange();render();};
    if(timed.checked){field('Extra seconds','extra_time_seconds','number');field('Attempts','max_attempts','number');}
    field('Continuous video recording','continuous_recording_only');
      }
    }else field('Enable additional written response','text_response_required');
    const target=document.createElement('label'),text=document.createElement('textarea');text.value=draft.target||'';text.maxLength=10000;text.oninput=()=>{draft.target=text.value;onChange();};target.append(document.createTextNode('Target'),text);root.append(target);
    if(!quiz)return;
    const questions=draft.questions||=[];
    questions.forEach((q,index)=>{
      const row=document.createElement('fieldset'),heading=document.createElement('legend');heading.textContent='Question '+(index+1);row.append(heading);
      const time=document.createElement('input');time.type='number';time.min='0';time.step='0.1';time.value=q.at_seconds;time.setAttribute('aria-label','Checkpoint seconds');time.oninput=()=>{q.at_seconds=Number(time.value);onChange();};
      const prompt=document.createElement('textarea');prompt.value=q.prompt;prompt.maxLength=2000;prompt.placeholder='Question';prompt.oninput=()=>{q.prompt=prompt.value;onChange();};
      const type=document.createElement('select');for(const [value,label] of [['multiple_choice','Multiple choice'],['open_ended','Open response']]){const option=document.createElement('option');option.value=value;option.textContent=label;type.append(option);}type.value=q.question_type;
      type.onchange=()=>{q.question_type=type.value;q.options=type.value==='multiple_choice'?['','']:[];q.correct_option=type.value==='multiple_choice'?0:null;onChange();render();};row.append(time,prompt,type);
      if(q.question_type==='multiple_choice'){
        q.options.forEach((value,i)=>{const label=document.createElement('label'),correct=document.createElement('input'),input=document.createElement('input');correct.type='radio';correct.name='correct-'+index;correct.checked=q.correct_option===i;correct.setAttribute('aria-label','Correct choice '+(i+1));correct.onchange=()=>{q.correct_option=i;onChange();};input.value=value;input.maxLength=500;input.setAttribute('aria-label','Choice '+(i+1));input.oninput=()=>{q.options[i]=input.value;onChange();};label.append(correct,input);row.append(label);});
        const add=button('Add choice',()=>{q.options.push('');onChange();render();});add.disabled=locked||q.options.length>=12;row.append(add);
        const remove=button('Remove last choice',()=>{q.options.pop();if(q.correct_option>=q.options.length)q.correct_option=0;onChange();render();});remove.disabled=locked||q.options.length<=2;row.append(remove);
      }
      row.append(button('Remove question',()=>{questions.splice(index,1);onChange();render();}));root.append(row);
    });
    const add=button('Add quiz question',()=>{questions.push({at_seconds:Math.max(0,Number(videoTime())||0),question_type:'multiple_choice',prompt:'',options:['',''],correct_option:0});draft.video_response_required=false;draft.continuous_recording_only=false;onChange();render();});add.disabled=locked||!hasVideo()||questions.length>=200;root.append(add);
  }
  function button(label,run){const b=document.createElement('button');b.type='button';b.textContent=label;b.className='secondary';b.onclick=run;return b;}
  return {render,root,typeRoot,getType,validate};
}
