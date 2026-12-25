import {el,cloneHtmlTemplate} from './controls.js';

function memberSortKey(member){
  const name=String(member?.display_name||'').trim();
  const email=String(member?.email||'').trim();
  return [
    (name||email||String(member?.user_id||'')).toLocaleLowerCase(),
    email.toLocaleLowerCase(),
    String(member?.user_id||'')
  ];
}

function sortMembers(list){
  return [...(Array.isArray(list)?list:[])].sort((a,b)=>{
    const ka=memberSortKey(a),kb=memberSortKey(b);
    for(let i=0;i<ka.length;i++){
      const cmp=ka[i].localeCompare(kb[i]);
      if(cmp!==0)return cmp;
    }
    return 0;
  });
}

function filterMembers(list,rawQuery){
  const q=String(rawQuery||'').trim().toLocaleLowerCase();
  if(!q)return list;
  return list.filter(m=>
    String(m?.display_name||'').toLocaleLowerCase().includes(q)||
    String(m?.email||'').toLocaleLowerCase().includes(q)||
    String(m?.user_id||'').toLocaleLowerCase().includes(q)
  );
}

function memberIdentityText(member){
  const displayName=String(member?.display_name||'').trim();
  const email=String(member?.email||'').trim();
  if(displayName)return {primary:displayName,secondary:email,label:email?`${displayName} (${email})`:displayName};
  if(email)return {primary:email,secondary:'',label:email};
  const fallback=String(member?.user_id||'Student');
  return {primary:fallback,secondary:'',label:fallback};
}

function openConfirmModal({title,message,warning='',confirmLabel='Remove'}){
  return new Promise(resolve=>{
    const dialog=cloneHtmlTemplate('student-access-confirm-template');
    const $=selector=>dialog.querySelector(selector);
    dialog.setAttribute('aria-label',title);
    $('[data-confirm-title]').textContent=title;
    $('[data-confirm-message]').textContent=message;
    const warningEl=$('[data-confirm-warning]');
    if(warning){
      warningEl.hidden=false;
      warningEl.textContent=warning;
    }else{
      warningEl.hidden=true;
      warningEl.textContent='';
    }
    const okBtn=$('[data-confirm-ok]');
    okBtn.textContent=confirmLabel;
    let settled=false;
    const finish=accepted=>{
      if(settled)return;
      settled=true;
      if(dialog.open)dialog.close();
      dialog.remove();
      resolve(accepted);
    };
    $('[data-confirm-cancel]').onclick=()=>finish(false);
    $('[data-confirm-close]').onclick=()=>finish(false);
    okBtn.onclick=()=>finish(true);
    dialog.addEventListener('cancel',e=>{e.preventDefault();finish(false);});
    dialog.onclose=()=>{
      dialog.remove();
      if(!settled){settled=true;resolve(false);}
    };
    document.body.append(dialog);
    dialog.showModal();
    $('[data-confirm-cancel]').focus();
  });
}

export function openStudentAccessDialog({
  kind='assignment',
  title='',
  subtitle='',
  saved=true,
  editable=true,
  published=false,
  memberCount=0,
  loadAccess,
  updateAccess,
  removeMember,
  restoreMember,
  copyInvitation,
  invitationDisabledReason='',
  onUpdated
}){
  const isClass=kind==='class';
  const dialog=cloneHtmlTemplate('student-access-dialog-template');
  const $=selector=>dialog.querySelector(selector);
  const heading=title||(isClass?'Class student access':'Assignment student access');
  dialog.setAttribute('aria-label',`Student access for ${heading}`);
  $('[data-eyebrow]').textContent=isClass?'CLASS STUDENT ACCESS':'ASSIGNMENT STUDENT ACCESS';
  $('#student-access-heading').textContent=heading;
  const subEl=$('[data-subtitle]');
  subEl.textContent=isClass
    ? 'Manage which enrolled or removed students have online access to this class'
    : (subtitle?`Class: ${subtitle}`:'Manage which enrolled students can view and submit this assignment');

  const assignmentControls=$('[data-assignment-controls]');
  const classControls=$('[data-class-controls]');
  assignmentControls.hidden=isClass;
  classControls.hidden=!isClass;

  const deniedHeading=$('[data-denied-heading]');
  const grantedHeading=$('[data-granted-heading]');
  const deniedSearch=$('[data-denied-search]');
  const grantedSearch=$('[data-granted-search]');
  if(isClass){
    deniedHeading.textContent='Removed / No access';
    grantedHeading.textContent='Has access (enrolled)';
    deniedSearch.placeholder='Filter removed students…';
  }else{
    deniedHeading.textContent='No access';
    grantedHeading.textContent='Has access';
    deniedSearch.placeholder='Filter no-access students…';
  }

  const stateBanner=$('[data-state-banner]');
  const errorEl=$('[role="alert"]');
  const columnsEl=$('[data-columns]');
  const deniedCountEl=$('[data-denied-count]');
  const grantedCountEl=$('[data-granted-count]');
  const deniedListEl=$('[data-denied-list]');
  const grantedListEl=$('[data-granted-list]');
  const removeAllBtn=$('[data-remove-all]');
  const copyInviteBtn=$('[data-copy-invite]');
  const classCountsEl=$('[data-class-counts]');
  const allRadio=$('[data-mode-radio="all"]');
  const selectedRadio=$('[data-mode-radio="selected"]');

  let state=null;
  let loading=false;
  let mutating=false;
  let closed=false;
  let bannerNotice='';

  const setError=message=>{
    const text=String(message||'').trim();
    errorEl.textContent=text;
    errorEl.hidden=!text;
  };

  const renderState=()=>{
    const offline=globalThis.navigator?.onLine===false;
    const effectiveEditable=Boolean(editable&&(state?state.editable!==false:true)&&!offline&&saved);
    const interactive=effectiveEditable&&!mutating&&!loading&&Boolean(state);

    if(!saved){
      stateBanner.hidden=false;
      stateBanner.dataset.tone='warning';
      stateBanner.textContent='Save this class before managing student access.';
    }else if(offline&&!state){
      stateBanner.hidden=false;
      stateBanner.dataset.tone='warning';
      stateBanner.textContent='Go online to view and manage student access.';
    }else if(!editable||(state&&state.editable===false)){
      stateBanner.hidden=false;
      stateBanner.dataset.tone='muted';
      stateBanner.textContent='This class has ended. Student access is read-only.';
    }else if(bannerNotice){
      stateBanner.hidden=false;
      stateBanner.dataset.tone='success';
      stateBanner.textContent=bannerNotice;
    }else{
      stateBanner.hidden=true;
      stateBanner.textContent='';
    }

    columnsEl.hidden=!saved||(offline&&!state)||(!state&&!loading);

    if(isClass){
      const members=sortMembers(state?.members||[]);
      const removed=sortMembers(state?.removed_members||[]);
      const totalActive=state?members.length:Number(memberCount||0);
      classCountsEl.textContent=`${totalActive} enrolled student${totalActive===1?'':'s'} · ${removed.length} removed`;
      const inviteBlocked=Boolean(invitationDisabledReason)||!saved||offline||!published||mutating;
      copyInviteBtn.disabled=inviteBlocked;
      copyInviteBtn.title=invitationDisabledReason||(offline?'Go online to copy the invitation link.':'Copy class invitation link');

      const filteredDenied=filterMembers(removed,deniedSearch.value);
      const filteredGranted=filterMembers(members,grantedSearch.value);
      deniedCountEl.textContent=String(removed.length);
      grantedCountEl.textContent=String(members.length);

      deniedListEl.replaceChildren();
      if(loading&&!state){
        deniedListEl.append(el('p','student-access-empty','Loading students…'));
      }else if(!filteredDenied.length){
        deniedListEl.append(el('p','student-access-empty',removed.length?'No matching removed students.':'No removed students.'));
      }else{
        for(const member of filteredDenied){
          const row=cloneHtmlTemplate('student-access-row-template');
          row.dataset.studentId=member.user_id;
          const idText=memberIdentityText(member);
          row.querySelector('[data-name]').textContent=idText.primary;
          const emailNode=row.querySelector('[data-email]');
          emailNode.textContent=idText.secondary;
          emailNode.hidden=!idText.secondary;
          const btn=row.querySelector('[data-action]');
          btn.className='primary student-access-row-btn';
          btn.textContent='Grant →';
          btn.disabled=!interactive;
          btn.setAttribute('aria-label',`Restore class access for ${idText.label}`);
          btn.onclick=()=>void handleRestore(member);
          deniedListEl.append(row);
        }
      }

      grantedListEl.replaceChildren();
      if(loading&&!state){
        grantedListEl.append(el('p','student-access-empty','Loading students…'));
      }else if(!filteredGranted.length){
        grantedListEl.append(el('p','student-access-empty',members.length
          ? 'No matching enrolled students.'
          : 'No enrolled students yet. Share the invitation link so students can join.'));
      }else{
        for(const member of filteredGranted){
          const row=cloneHtmlTemplate('student-access-row-template');
          row.dataset.studentId=member.user_id;
          const idText=memberIdentityText(member);
          row.querySelector('[data-name]').textContent=idText.primary;
          const emailNode=row.querySelector('[data-email]');
          emailNode.textContent=idText.secondary;
          emailNode.hidden=!idText.secondary;
          const btn=row.querySelector('[data-action]');
          btn.className='secondary student-access-row-btn student-access-danger-btn';
          btn.textContent='← Remove';
          btn.disabled=!interactive;
          btn.setAttribute('aria-label',`Remove class access for ${idText.label}`);
          btn.onclick=()=>void handleClassRemove(member);
          grantedListEl.append(row);
        }
      }
      return;
    }

    // Assignment mode.
    const mode=state?.mode==='selected'?'selected':'all';
    allRadio.checked=mode==='all';
    selectedRadio.checked=mode==='selected';
    allRadio.disabled=!interactive;
    selectedRadio.disabled=!interactive;

    const allMembers=sortMembers(state?.members||[]);
    const denied=allMembers.filter(m=>!m.has_access);
    const granted=allMembers.filter(m=>m.has_access);
    removeAllBtn.disabled=!interactive||granted.length===0;

    const filteredDenied=filterMembers(denied,deniedSearch.value);
    const filteredGranted=filterMembers(granted,grantedSearch.value);
    deniedCountEl.textContent=String(denied.length);
    grantedCountEl.textContent=String(granted.length);

    deniedListEl.replaceChildren();
    if(loading&&!state){
      deniedListEl.append(el('p','student-access-empty','Loading students…'));
    }else if(!filteredDenied.length){
      const emptyCopy=denied.length
        ? 'No matching students without access.'
        : mode==='all'
          ? 'All enrolled students currently have access.'
          : 'Every enrolled student currently has access. New students who join this class later will appear here until you grant access.';
      deniedListEl.append(el('p','student-access-empty',emptyCopy));
    }else{
      for(const member of filteredDenied){
        const row=cloneHtmlTemplate('student-access-row-template');
        row.dataset.studentId=member.user_id;
        const idText=memberIdentityText(member);
        row.querySelector('[data-name]').textContent=idText.primary;
        const emailNode=row.querySelector('[data-email]');
        emailNode.textContent=idText.secondary;
        emailNode.hidden=!idText.secondary;
        const btn=row.querySelector('[data-action]');
        btn.className='primary student-access-row-btn';
        btn.textContent='Grant →';
        btn.disabled=!interactive;
        btn.setAttribute('aria-label',`Grant assignment access to ${idText.label}`);
        btn.onclick=()=>void handleAssignmentGrant(member);
        deniedListEl.append(row);
      }
    }

    grantedListEl.replaceChildren();
    if(loading&&!state){
      grantedListEl.append(el('p','student-access-empty','Loading students…'));
    }else if(!filteredGranted.length){
      grantedListEl.append(el('p','student-access-empty',granted.length
        ? 'No matching students with access.'
        : 'No students have access to this assignment yet.'));
    }else{
      for(const member of filteredGranted){
        const row=cloneHtmlTemplate('student-access-row-template');
        row.dataset.studentId=member.user_id;
        const idText=memberIdentityText(member);
        row.querySelector('[data-name]').textContent=idText.primary;
        const emailNode=row.querySelector('[data-email]');
        emailNode.textContent=idText.secondary;
        emailNode.hidden=!idText.secondary;
        const badgesEl=row.querySelector('[data-badges]');
        if(member.submitted_at){
          badgesEl.hidden=false;
          const badge=el('span','student-access-activity-pill','Submitted');
          badge.dataset.tone='submitted';
          badgesEl.append(badge);
        }else if(member.started_at||member.has_activity){
          badgesEl.hidden=false;
          const badge=el('span','student-access-activity-pill','Started');
          badge.dataset.tone='started';
          badgesEl.append(badge);
        }
        const btn=row.querySelector('[data-action]');
        btn.className='secondary student-access-row-btn student-access-danger-btn';
        btn.textContent='← Remove';
        btn.disabled=!interactive;
        btn.setAttribute('aria-label',`Remove assignment access for ${idText.label}`);
        btn.onclick=()=>void handleAssignmentRemove(member);
        grantedListEl.append(row);
      }
    }
  };

  async function runMutation(task){
    if(mutating)return;
    if(globalThis.navigator?.onLine===false){
      setError('Go online to manage student access.');
      renderState();
      return;
    }
    setError('');
    bannerNotice='';
    mutating=true;
    renderState();
    try{
      const next=await task();
      setError('');
      if(next&&typeof next==='object'){
        state=next;
        onUpdated?.(next);
      }
    }catch(error){
      setError(error?.message||'Could not update student access.');
    }finally{
      mutating=false;
      renderState();
    }
  }

  async function handleRestore(member){
    await runMutation(()=>restoreMember(member.user_id));
  }

  async function handleClassRemove(member){
    const idText=memberIdentityText(member);
    const confirmed=await openConfirmModal({
      title:'Remove student from class?',
      message:`Remove ${idText.label} from "${heading}"? They will immediately lose online class access and cannot rejoin using the invitation link. Past submissions and returned feedback remain preserved.`,
      confirmLabel:'Remove from class'
    });
    if(!confirmed)return;
    await runMutation(()=>removeMember(member.user_id));
  }

  async function handleAssignmentGrant(member){
    await runMutation(()=>updateAccess({action:'grant',user_id:member.user_id}));
  }

  async function handleAssignmentRemove(member){
    const idText=memberIdentityText(member);
    const hasActivity=Boolean(member.has_activity);
    const confirmed=await openConfirmModal({
      title:'Remove assignment access?',
      message:hasActivity
        ? `Remove ${idText.label} from "${heading}"?`
        : `Remove ${idText.label} from "${heading}"? They will immediately lose access to view and submit this assignment.`,
      warning:hasActivity
        ? `Permanent deletion: ${idText.primary} has existing work on this assignment. Removing access permanently deletes their submission, assignment comments, quiz progress, and teacher feedback for "${heading}". Granting access later starts fresh with no recovered work.`
        : '',
      confirmLabel:hasActivity?'Remove & delete work':'Remove access'
    });
    if(!confirmed)return;
    await runMutation(()=>updateAccess({action:'remove',user_id:member.user_id}));
  }

  async function handleRemoveAll(){
    const granted=(state?.members||[]).filter(m=>m.has_access);
    if(!granted.length)return;
    const activeCount=granted.filter(m=>m.has_activity).length;
    const confirmed=await openConfirmModal({
      title:'Remove all students from assignment?',
      message:`Remove all ${granted.length} student${granted.length===1?'':'s'} from "${heading}"? No student will be able to view or submit until you grant access again.`,
      warning:activeCount>0
        ? `Permanent deletion: ${activeCount} student${activeCount===1?' has':'s have'} started or submitted work. Removing access permanently deletes their submissions, assignment comments, quiz progress, and teacher feedback for this assignment.`
        : '',
      confirmLabel:'Remove all students'
    });
    if(!confirmed)return;
    await runMutation(()=>updateAccess({action:'remove_all'}));
  }

  allRadio.onchange=()=>{
    if(allRadio.checked&&state?.mode!=='all')void runMutation(()=>updateAccess({action:'set_mode',mode:'all'}));
  };
  selectedRadio.onchange=()=>{
    if(selectedRadio.checked&&state?.mode!=='selected')void runMutation(()=>updateAccess({action:'set_mode',mode:'selected'}));
  };
  removeAllBtn.onclick=()=>void handleRemoveAll();
  copyInviteBtn.onclick=async()=>{
    setError('');
    try{
      await copyInvitation?.();
      bannerNotice='Invitation link copied. Share it with your students by email.';
      renderState();
    }catch(error){
      setError(error?.message||'Could not copy the invitation link.');
    }
  };

  deniedSearch.oninput=renderState;
  grantedSearch.oninput=renderState;

  const close=()=>{
    if(mutating){setError('Saving student access… Please wait before closing.');return;}
    dialog.close();
  };
  $('[data-close]').onclick=close;
  $('[data-footer-close]').onclick=close;
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.onclose=()=>{closed=true;dialog.remove();};

  document.body.append(dialog);
  renderState();
  dialog.showModal();
  $('[data-close]').focus();

  if(saved&&globalThis.navigator?.onLine!==false&&typeof loadAccess==='function'){
    loading=true;
    renderState();
    Promise.resolve().then(()=>loadAccess()).then(
      loaded=>{
        if(closed)return;
        loading=false;
        state=loaded||null;
        onUpdated?.(state);
        renderState();
      },
      error=>{
        if(closed)return;
        loading=false;
        setError(error?.message||'Could not load student access.');
        renderState();
      }
    );
  }
  return dialog;
}
