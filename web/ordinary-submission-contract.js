// Versioned independently from media protocol 2; payloads are immutable once queued.
export function validateOrdinarySubmission(body){
  const fail=message=>{const e=new Error(message);Object.assign(e,{code:'INVALID_REQUEST',status:400});throw e;};
  if(body?.protocol_version!==2||body?.submission_version!==1)fail('Assignment submission version 1 is required.');
  for(const field of ['assignment_id','client_request_id','content_revision_id'])
    if(typeof body[field]!=='string'||!body[field]||body[field].length>100)fail(field+' is required.');
  for(const field of ['expected_generation','expected_revision','expected_writing_draft_revision','window_generation','window_revision'])
    if(!Number.isSafeInteger(body[field])||body[field]<(field.endsWith('generation')?1:0))fail('Invalid '+field+'.');
  if(body.text!==null&&(typeof body.text!=='string'||body.text.length>10000))fail('Invalid writing snapshot.');
  if(body.video!==null&&(!body.video||typeof body.video.workflow_id!=='string'||!body.video.workflow_id||!Number.isSafeInteger(body.video.workflow_generation)||body.video.workflow_generation<1))fail('Invalid video snapshot.');
  return body;
}
