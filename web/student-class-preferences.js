// This client only mutates organization metadata. It never changes the
// canonical workspace state or persists a direct-link visit.
export function workspaceClasses(courses,temporaryClassId=null){
  return (courses||[]).filter(course=>!course.student_organization||
    course.student_organization.in_workspace||course.id===temporaryClassId);
}
export function inactiveClasses(courses){
  return (courses||[]).filter(course=>course.student_organization?.active===false);
}
export function nextOrganizationChange(courses,now=Date.now()){
  const times=(courses||[]).map(c=>c.student_organization?.next_change_at).filter(t=>Number.isFinite(t)&&t>now);
  return times.length?Math.min(...times):null;
}
export function createStudentPreferenceClient({request=fetch,onChange=()=>{},online=()=>navigator.onLine!==false}={}){
  const pending=new Map(),busy=new Set();
  return {async mutate(course,patch){
    if(!online())throw new Error('Connect to the internet and retry this change.');
    const id=course.id;
    if(busy.has(id))throw new Error('A class preference is already being saved.');
    const intended=JSON.stringify(patch);
    let command=pending.get(id);
    if(command&&command.intended!==intended)throw new Error('Retry the previous class preference change first.');
    if(!command){command={intended,body:JSON.stringify({client_request_id:crypto.randomUUID(),expected_revision:course.student_organization?.revision??0,...patch})};pending.set(id,command);}
    busy.add(id);
    try{
      const response=await request('/api/student/classes/'+encodeURIComponent(id)+'/preferences',{method:'PATCH',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:command.body});
      const result=await response.json();
      if(result.student_organization)course.student_organization=result.student_organization;
      if(!response.ok){
        // Uncertain transport/server failure keeps the immutable command.
        if(response.status<500)pending.delete(id);
        if(result.student_organization)onChange(course);
        const error=new Error(result.error?.message||'Class preferences could not be saved. Retry the change.');
        error.status=response.status;throw error;
      }
      pending.delete(id);
      onChange(course);
      return result.student_organization;
    }finally{busy.delete(id);}
  }};
}
