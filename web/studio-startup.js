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

function unitDestination(courseId,unit,params,lessons){
  const assignment=params.get('assignment'),lesson=params.get('unit_lesson');
  const context={classId:courseId,unitId:unit.id};
  if(lesson){
    return lessons.some(row=>row.id===lesson&&row.class_id===courseId&&row.unit_id===unit.id)
      ?{...context,kind:'lessons',itemId:lesson}:null;
  }
  if(assignment){
    return unit.assignments.some(row=>row.id===assignment)?{...context,kind:'assignments',itemId:assignment}:null;
  }
  return {...context,kind:params.get('tab')==='lessons'?'lessons':'assignments'};
}

export function pendingDestination(params,classes,lessons){
  const classFilter=params.get('class'),unitFilter=params.get('unit');
  if(!params.get('assignment')&&!params.get('unit_lesson')&&!classFilter&&!unitFilter)return null;
  for(const course of classes){
    if(classFilter&&classFilter!==course.id)continue;
    for(const unit of course.units){
      if(unitFilter&&unitFilter!==unit.id)continue;
      const match=unitDestination(course.id,unit,params,lessons);
      if(match)return match;
    }
  }
  return null;
}

export function deferStudioUpdate({discussion,dialog,activeElement,players}){
  return Boolean(dialog||discussion?.isRecording?.()||discussion?.hasPendingWork?.()||
    players.some(player=>player?.paused===false)||
    activeElement?.matches?.('textarea,input:not([type=range]),[contenteditable=true]'));
}
