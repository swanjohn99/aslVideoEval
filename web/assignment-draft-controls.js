// Shared authored controls. Every edit updates the caller's draft; no network writes.
export const assignmentDefaults=()=>({extra_time_seconds:null,max_attempts:1,continuous_recording_only:false,text_response_required:false,video_response_required:true,target:'',questions:[]});
export function createAssignmentDraftControls({host,getDraft,onChange=()=>{},isLocked=()=>false,hasVideo=()=>true}){
  const root=document.createElement('fieldset');root.className='assignment-draft-controls';host.append(root);
  function render(){
    const draft=getDraft(),locked=isLocked();root.replaceChildren();root.disabled=locked;
    const legend=document.createElement('legend');legend.textContent='Assignment settings and quiz';root.append(legend);
    const field=(label,key,type='checkbox')=>{
      const line=document.createElement('label'),input=document.createElement('input');input.type=type;
      if(type==='checkbox')input.checked=!!draft[key];else input.value=draft[key]??'';
      if(type==='number'){input.min=key==='max_attempts'?'1':'0';input.max=key==='max_attempts'?'100':'3600';}
      input.onchange=()=>{draft[key]=type==='checkbox'?input.checked:Number(input.value);onChange();};
      line.append(document.createTextNode(label+' '),input);root.append(line);return input;
    };
    const timed=document.createElement('input');timed.type='checkbox';timed.checked=draft.extra_time_seconds!==null;
    const timedLabel=document.createElement('label');timedLabel.append(timed,document.createTextNode('Timed assignment'));root.append(timedLabel);
    timed.disabled=locked||!!draft.questions.length||!hasVideo();
    timed.onchange=()=>{draft.extra_time_seconds=timed.checked?0:null;onChange();render();};
    if(timed.checked){field('Extra seconds','extra_time_seconds','number');field('Attempts','max_attempts','number');}
    else if(!draft.questions.length)field('Continuous recording only','continuous_recording_only');
    field('Written response required','text_response_required');
    if(!draft.questions.length)field('Video response required','video_response_required');
    const target=document.createElement('label'),text=document.createElement('textarea');text.value=draft.target||'';text.maxLength=10000;text.oninput=()=>{draft.target=text.value;onChange();};target.append(document.createTextNode('Target'),text);root.append(target);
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
    const add=button('Add quiz question',()=>{questions.push({at_seconds:0,question_type:'multiple_choice',prompt:'',options:['',''],correct_option:0});draft.video_response_required=false;draft.continuous_recording_only=false;onChange();render();});add.disabled=locked||timed.checked||!hasVideo()||questions.length>=200;root.append(add);
  }
  function button(label,run){const b=document.createElement('button');b.type='button';b.textContent=label;b.className='secondary';b.onclick=run;return b;}
  return {render,root};
}
