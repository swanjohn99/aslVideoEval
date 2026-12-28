import {el} from './controls.js';
import {
  defaultAccommodation,
  formatDurationBrief,
  isDefaultAccommodation,
  summarizeAccommodation
} from '../../../shared/classes-data/accommodations.js';

function memberLabel(member){
  const name=String(member?.display_name||'').trim();
  const email=String(member?.email||'').trim();
  if(name)return {primary:name,secondary:email};
  if(email)return {primary:email,secondary:''};
  return {primary:String(member?.user_id||'Student'),secondary:''};
}

function defaultSummaryText(defaults){
  if(!defaults||defaults.type==='quiz')return 'Video quiz';
  const parts=[];
  parts.push(defaults.timed_recording&&defaults.time_limit_seconds
    ? `Time limit: ${formatDurationBrief(defaults.time_limit_seconds)}`
    : 'No time limit');
  parts.push(defaults.max_attempts
    ? (defaults.max_attempts===1?'1 attempt':`${defaults.max_attempts} attempts`)
    : 'Unlimited attempts');
  parts.push(defaults.continuous_recording?'Continuous recording':'Pause allowed');
  return parts.join(' · ');
}

export function openStudentAccommodationsDialog({
  title='',
  subtitle='',
  saved=true,
  editable=true,
  loadAccommodations,
  saveAccommodation
}){
  const dialog=document.createElement('dialog');
  dialog.className='class-settings-dialog student-accommodations-dialog';
  dialog.dataset.testid='accommodations-dialog';
  dialog.setAttribute('aria-label',`Student accommodations for ${title||'assignment'}`);

  const header=el('header','class-settings-head');
  const titleWrap=el('div');
  titleWrap.append(
    el('p','eyebrow','STUDENT ACCOMMODATIONS'),
    el('h2','',title||'Assignment accommodations')
  );
  if(subtitle)titleWrap.append(el('p','form-note',`Class: ${subtitle}`));
  const closeBtn=el('button','quiet','×');
  closeBtn.type='button';
  closeBtn.setAttribute('aria-label','Close student accommodations');
  header.append(titleWrap,closeBtn);

  const body=el('div','class-settings-body');
  const defaultsBanner=el('p','form-note');
  const statusEl=el('p','form-note');
  statusEl.setAttribute('role','status');
  statusEl.setAttribute('aria-live','polite');
  const errorEl=el('p','form-note');
  errorEl.setAttribute('role','alert');

  const searchInput=document.createElement('input');
  searchInput.type='search';
  searchInput.placeholder='Filter students…';
  searchInput.setAttribute('aria-label','Filter students');
  searchInput.dataset.testid='accommodations-search';

  const listEl=el('div','accommodations-student-list');
  body.append(defaultsBanner,searchInput,statusEl,errorEl,listEl);

  const footer=el('footer','class-settings-footer');
  const doneBtn=el('button','primary','Done');
  doneBtn.type='button';
  footer.append(doneBtn);

  dialog.append(header,body,footer);
  document.body.append(dialog);

  let state=null;
  let expandedUserId=null;
  let busy=false;
  let closed=false;

  const close=()=>{if(!busy)dialog.close();};
  closeBtn.onclick=doneBtn.onclick=close;
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.onclose=()=>{closed=true;dialog.remove();};

  const setError=msg=>{errorEl.textContent=String(msg||'');};
  const setStatus=msg=>{statusEl.textContent=String(msg||'');};

  function buildStudentEditor(member,defaults,canWrite){
    const acc=member.accommodation||defaultAccommodation();
    const form=document.createElement('form');
    form.className='accommodation-editor-form';
    form.style.cssText='display:grid;gap:10px;padding:10px 0 4px;border-top:1px solid #dbe4ed;margin-top:8px';

    // 1. Attempt limit
    const attemptsRow=el('div');
    const attemptsLabel=el('label','','Attempt limit ');
    const attemptsMode=document.createElement('select');
    attemptsMode.dataset.testid='accommodation-attempts-mode';
    const defAttemptsLabel=defaults?.max_attempts
      ? `Class default (${defaults.max_attempts})`
      : 'Class default (unlimited)';
    attemptsMode.append(
      new Option(defAttemptsLabel,'inherit'),
      new Option('Custom limit','limit'),
      new Option('Unlimited','unlimited')
    );
    attemptsMode.value=acc.max_attempts_mode||'inherit';
    const attemptsValue=document.createElement('input');
    attemptsValue.type='number';
    attemptsValue.min='1';
    attemptsValue.max='100';
    attemptsValue.step='1';
    attemptsValue.dataset.testid='accommodation-attempts-value';
    attemptsValue.value=String(acc.max_attempts??Math.max(1,(defaults?.max_attempts||1)+1));
    attemptsValue.style.width='84px';
    attemptsLabel.append(attemptsMode,' ',attemptsValue);
    attemptsRow.append(attemptsLabel);

    // 2. Time limit
    const timeRow=el('div');
    const timeLabel=el('label','','Recording time limit ');
    const timeMode=document.createElement('select');
    timeMode.dataset.testid='accommodation-time-mode';
    const defTimeLabel=defaults?.timed_recording&&defaults?.time_limit_seconds
      ? `Class default (${formatDurationBrief(defaults.time_limit_seconds)})`
      : 'Class default (no limit)';
    timeMode.append(
      new Option(defTimeLabel,'inherit'),
      new Option('Custom limit (seconds)','limit'),
      new Option('No time limit','unlimited')
    );
    timeMode.value=acc.time_limit_mode||'inherit';
    const timeValue=document.createElement('input');
    timeValue.type='number';
    timeValue.min='1';
    timeValue.max='3600';
    timeValue.step='1';
    timeValue.dataset.testid='accommodation-time-value';
    timeValue.value=String(acc.time_limit_seconds??(defaults?.time_limit_seconds||180));
    timeValue.style.width='96px';
    const timeUnit=el('span','form-note',' sec');
    timeLabel.append(timeMode,' ',timeValue,timeUnit);
    timeRow.append(timeLabel);

    // 3. Continuous recording
    const contRow=el('div');
    const contLabel=el('label','','Continuous recording ');
    const contMode=document.createElement('select');
    contMode.dataset.testid='accommodation-continuous-mode';
    const defContLabel=defaults?.continuous_recording
      ? 'Class default (required)'
      : 'Class default (pause allowed)';
    contMode.append(
      new Option(defContLabel,'inherit'),
      new Option('Required (no pause)','required'),
      new Option('Pause allowed','allowed')
    );
    contMode.value=acc.continuous_recording_mode||'inherit';
    contLabel.append(contMode);
    contRow.append(contLabel);

    const actions=el('div');
    actions.style.cssText='display:flex;gap:8px;flex-wrap:wrap;align-items:center';
    const saveBtn=el('button','primary','Save accommodation');
    saveBtn.type='submit';
    saveBtn.dataset.testid='accommodation-save';
    const resetBtn=el('button','secondary','Reset to class default');
    resetBtn.type='button';
    resetBtn.dataset.testid='accommodation-reset';
    actions.append(saveBtn,resetBtn);

    const syncControls=()=>{
      const disabled=busy||!canWrite;
      attemptsMode.disabled=disabled;
      attemptsValue.hidden=attemptsMode.value!=='limit';
      attemptsValue.disabled=disabled||attemptsMode.value!=='limit';
      timeMode.disabled=disabled;
      const showTime=timeMode.value==='limit';
      timeValue.hidden=!showTime;
      timeUnit.hidden=!showTime;
      timeValue.disabled=disabled||!showTime;
      contMode.disabled=disabled;
      saveBtn.disabled=disabled;
      resetBtn.disabled=disabled||isDefaultAccommodation(acc);
    };
    attemptsMode.onchange=timeMode.onchange=contMode.onchange=syncControls;
    syncControls();

    const submitPayload=async payload=>{
      if(busy||!canWrite)return;
      busy=true;setError('');setStatus('Saving accommodation…');syncControls();
      try{
        state=await saveAccommodation(member.user_id,payload);
        if(closed)return;
        setStatus('Accommodation saved. Attempt history, accepted submissions, and feedback were preserved.');
        render();
      }catch(error){
        if(!closed)setError(error.message||'Could not save accommodation.');
      }finally{
        busy=false;
        if(!closed)render();
      }
    };

    form.onsubmit=e=>{
      e.preventDefault();
      const payload={
        max_attempts_mode:attemptsMode.value,
        max_attempts:attemptsMode.value==='limit'?Number(attemptsValue.value):null,
        time_limit_mode:timeMode.value,
        time_limit_seconds:timeMode.value==='limit'?Number(timeValue.value):null,
        continuous_recording_mode:contMode.value
      };
      void submitPayload(payload);
    };
    resetBtn.onclick=()=>{void submitPayload(defaultAccommodation());};

    form.append(attemptsRow,timeRow,contRow,actions);
    return form;
  }

  function render(){
    listEl.replaceChildren();
    if(!state){
      listEl.append(el('p','form-note',saved?'Loading students…':'Save this class before configuring student accommodations.'));
      return;
    }
    const defaults=state.defaults;
    defaultsBanner.textContent=`Class defaults: ${defaultSummaryText(defaults)}`;
    const canWrite=Boolean(editable&&state.editable&&!state.is_quiz);
    const query=searchInput.value.trim().toLocaleLowerCase();
    const members=(state.members||[]).filter(m=>{
      if(!query)return true;
      return String(m.display_name||'').toLocaleLowerCase().includes(query)
        ||String(m.email||'').toLocaleLowerCase().includes(query);
    });
    if(!members.length){
      listEl.append(el('p','form-note',query?'No matching students.':'No enrolled students in this class yet.'));
      return;
    }
    for(const member of members){
      const row=el('div','accommodation-student-row');
      row.dataset.testid='accommodation-student-row';
      row.dataset.userId=member.user_id;
      row.style.cssText='border:1px solid #dbe4ed;border-radius:8px;padding:10px 12px;margin-bottom:8px';
      const top=el('div');
      top.style.cssText='display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap';
      const info=el('div');
      const {primary,secondary}=memberLabel(member);
      info.append(el('strong','',primary));
      if(secondary)info.append(' ',el('span','form-note',secondary));
      const metaParts=[
        summarizeAccommodation(member.accommodation),
        `Attempts used: ${Number(member.attempts_used||0)}`
      ];
      if(!member.has_access)metaParts.push('No access');
      info.append(el('div','form-note',metaParts.join(' · ')));

      const expanded=expandedUserId===member.user_id;
      const toggleBtn=el('button','secondary',expanded?'Hide':'Edit');
      toggleBtn.type='button';
      toggleBtn.disabled=busy;
      toggleBtn.onclick=()=>{
        expandedUserId=expanded?null:member.user_id;
        render();
      };
      top.append(info,toggleBtn);
      row.append(top);
      if(expanded){
        row.append(buildStudentEditor(member,defaults,canWrite));
      }
      listEl.append(row);
    }
  }

  searchInput.oninput=render;
  dialog.showModal();
  render();

  if(saved){
    void loadAccommodations().then(next=>{
      if(closed)return;
      state=next;
      render();
    }).catch(error=>{
      if(!closed)setError(error.message||'Could not load student accommodations.');
    });
  }
  return dialog;
}
