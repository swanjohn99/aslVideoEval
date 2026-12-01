const clone=value=>structuredClone(value);
const terminal=cause=>[400,403,404,409,410,426].includes(cause?.status);

// Private candidates and accepted selection deliberately occupy separate fields.
// The journal pins a complete command before any workflow or HTTP operation.
export function createOrdinarySubmissionController({journal,uploads,api,onChange=()=>{}}){
  let identity,draft=null,intent=null,server=null,error=null,flight=null,epoch=0,reconciled=false;
  const snapshot=()=>{
    const permitted=server?.response_policy?.can_respond===true&&!!server?.submission_contract&&server.submission_contract.content_revision_id===identity?.contentRevisionId;
    const locked=server?.response_policy?.can_respond===false;
    const accepted=server?.bundle||intent?.acknowledged;
    const pending=intent&&!intent.acknowledged&&!intent.rejected;
    const bundle=server?.bundle;
    const sameBundle=intent?.receipt?.bundle_id===(bundle?.id||bundle?.bundle_id);
    const ready=accepted&&(bundle?(!bundle.workflow_id||bundle.media_status==='committed'||sameBundle&&intent?.mediaReady):intent?.mediaReady);
    return {identity,draft:clone(draft),intent:clone(intent),server:clone(server),error,ordinary:true,
      final:!!accepted||!!pending,canReplace:!locked,canSubmit:permitted&&!pending&&(!intent?.rejected||reconciled),
      state:locked?'locked':pending?'submit-queued-local':accepted?ready?'submitted':'submitted-synchronizing':'draft',
      label:locked?'Locked / read-only · '+({evaluation_locked:'evaluation started',closure_locked:'closed submission cohort',assignment_replaced:'assignment replaced',not_available:'publication or submission window closed'}[server.response_policy.reason]||server.response_policy.reason||'server permission denied'):intent?.rejected?'Reconciliation required · local work retained':pending?'Submission pending on this device · no server acknowledgement':accepted?ready?'Submitted':'Submitted · video synchronizing':permitted?'Draft / changes not submitted':'Draft retained · reconnect to verify submission permission',
      newerDraft:!!draft&&draft.takeId!==intent?.takeId,terminal:!!intent?.rejected};
  };
  const announce=()=>onChange(snapshot());
  async function open({accountId,assignmentId,contentRevisionId,serverSubmission=null}){
    epoch++;identity={accountId,assignmentId,contentRevisionId:serverSubmission?.submission_contract?.content_revision_id||contentRevisionId};server=clone(serverSubmission);
    draft=await journal.readDraft(identity);intent=await journal.readFinalIntent(identity);announce();return snapshot();
  }
  async function setDraft(take){
    if(!snapshot().canReplace)throw new Error('This assignment is read-only. Your recording is retained.');
    const scoped={...take,contentRevisionId:identity.contentRevisionId};
    await journal.saveDraft(identity,scoped);draft=clone(scoped);announce();return snapshot();
  }
  async function submit({writing,contract}={}){
    if(intent&&!intent.acknowledged&&!intent.rejected)return resumeSubmit();
    if(!snapshot().canSubmit)throw new Error('This assignment is read-only.');
    if(!contract||contract.content_revision_id!==identity.contentRevisionId||draft&&draft.contentRevisionId!==identity.contentRevisionId)
      throw new Error('The assignment revision changed. Your private draft is retained; reopen the assignment before submitting.');
    const chosen=draft||null;
    const requestId=crypto.randomUUID();
    const payload={protocol_version:2,submission_version:1,client_request_id:requestId,assignment_id:identity.assignmentId,
      content_revision_id:contract.content_revision_id,window_generation:contract.window_generation,
      window_revision:contract.lifecycle_revision,expected_generation:contract.expected_generation,
      expected_revision:contract.expected_revision,expected_writing_draft_revision:writing.revision,text:writing.text,
      video:chosen?null:server?.bundle?.workflow_id?{workflow_id:server.bundle.workflow_id,workflow_generation:server.bundle.workflow_generation}:null};
    const selected={...identity,...chosen,requestId,payload,ordinary:true,acknowledged:false};
    intent=await journal.stageFinalIntent(selected);reconciled=false;draft=null;error=null;announce();
    return resumeSubmit();
  }
  async function resumeSubmit(){
    if(!intent||intent.rejected)return false;
    if(intent.acknowledged)return true;
    if(flight)return flight;
    const selected=clone(intent),target={...identity},token=epoch;
    flight=(async()=>{
      try{
        if(!selected.dispatchPayload){
          const payload=clone(selected.payload);
          if(selected.jobId){
            const wf=await uploads.ensureWorkflow(selected.jobId);
            const workflow=wf?.workflow||wf;
            payload.video={workflow_id:workflow.workflow_id||workflow.workflowId||workflow.id,
              workflow_generation:workflow.workflow_generation??workflow.workflowGeneration??workflow.generation};
          }
          selected.dispatchPayload=await journal.pinOrdinaryPayload(target,selected.requestId,payload);
        }
        const receipt=await api.submitFinal(selected.dispatchPayload);
        if(!receipt?.bundle_id||receipt.revision!==selected.payload.expected_revision+1||receipt.workflow_id!==selected.dispatchPayload.video?.workflow_id&&!(receipt.workflow_id===null&&selected.dispatchPayload.video===null))throw new Error('Assignment receipt did not match the pinned command.');
        const confirmed={...selected,acknowledged:true,acknowledgementId:receipt.bundle_id,mediaReady:!!receipt.ready,receipt};
        await journal.markFinalAcknowledged(target,confirmed);
        if(token===epoch){intent=confirmed;server={...server,bundle:{...receipt,media_status:receipt.ready?'committed':'uploading'},submission_contract:{...server?.submission_contract,expected_generation:receipt.generation,expected_revision:receipt.revision}};error=null;announce();}
        return true;
      }catch(cause){
        if(terminal(cause))await journal.markOrdinaryRejected(target,selected.requestId,cause.code||'RECONCILIATION_REQUIRED');
        if(token===epoch){error=(cause?.message||String(cause))+(terminal(cause)?' Your local work is retained. Reload and reconcile before submitting again.':'');if(terminal(cause))intent.rejected=true;announce();}
        return false;
      }finally{if(token===epoch)flight=null;}
    })();return flight;
  }
  async function recover(){intent=await journal.readFinalIntent(identity);draft=await journal.readDraft(identity);announce();return resumeSubmit();}
  function applyServerUpdate(next){server=clone(next);announce();}
  async function mediaCommitted(){applyServerUpdate(await api.getFinal());return true;}
  async function reconcile(){
    const next=await api.getFinal();
    if(next.submission_contract?.content_revision_id!==identity.contentRevisionId)throw new Error('The assignment definition changed. Reopen it; the previous revision remains retained on this device.');
    if(!draft&&intent?.rejected&&intent.mediaId){
      const take={takeId:intent.takeId,mediaId:intent.mediaId,jobId:intent.jobId,contentRevisionId:identity.contentRevisionId};
      await journal.saveDraft(identity,take);draft=take;
    }
    server=clone(next);reconciled=true;error=null;announce();return snapshot();
  }
  async function discardDraft(){await journal.saveDraft(identity,null);draft=null;announce();}
  return {open,setDraft,saveAndSubmit:setDraft,submit,resumeSubmit,recover,applyServerUpdate,mediaCommitted,discardDraft,reconcile,snapshot};
}
