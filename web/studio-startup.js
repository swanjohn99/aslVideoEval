// A completed revision check can legitimately leave zero courses on disk.
export async function loadStudioStart(storage,offline){
  const teacher=storage.view==='teaching';
  const read=sync=>teacher?storage.loadTeacherClassBlobs({sync}):storage.loadStudentClassBlobs({sync});
  const local=await read(false);
  const cached=(teacher?storage.lastTeacherSyncAt:storage.lastStudentSyncAt)>0||
    (teacher?local.classes_teaching:local.classes_participating).length>0;
  return {cached,data:cached||offline?local:await read(true)};
}

// One instance per resource. A burst before dispatch shares the run, a wake
// during dispatch requests one more pass through the durable store.
export function createRecovery(run){
  let active=null,again=false;
  return ()=>{
    again=true;
    active??=Promise.resolve().then(async()=>{
      try{
        do{
          again=false;
          try{await run();}
          catch(error){if(!again)throw error;}
        }while(again);
      }finally{active=null;}
    });
    return active;
  };
}

export function pendingDestination(params,classes,lessons){
  const assignment=params.get('assignment'),lesson=params.get('unit_lesson');
  if(!assignment&&!lesson&&!params.get('class')&&!params.get('unit'))return null;
  for(const course of classes){
    if(params.get('class')&&params.get('class')!==course.id)continue;
    for(const unit of course.units){
      if(params.get('unit')&&params.get('unit')!==unit.id)continue;
      const context={classId:course.id,unitId:unit.id};
      if(lesson){
        if(lessons.some(row=>row.id===lesson&&row.class_id===course.id&&row.unit_id===unit.id))
          return {...context,kind:'lessons',itemId:lesson};
      }else if(assignment){
        if(unit.assignments.some(row=>row.id===assignment))return {...context,kind:'assignments',itemId:assignment};
      }else return {...context,kind:params.get('tab')==='lessons'?'lessons':'assignments'};
    }
  }
  return null;
}

export function deferStudioUpdate({discussion,dialog,activeElement,players}){
  return Boolean(dialog||discussion?.isRecording?.()||discussion?.hasPendingWork?.()||
    players.some(player=>player?.paused===false)||
    activeElement?.matches?.('textarea,input:not([type=range]),[contenteditable=true]'));
}
