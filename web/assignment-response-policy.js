// One policy projection for the teacher controls and server enforcement.
export function assignmentResponsePolicy({extra_time_seconds=null,quiz_question_count=0,
  text_response_required=false,video_response_required=true}={}) {
  const mode=Number(quiz_question_count)>0?'quiz':extra_time_seconds!==null&&extra_time_seconds!==undefined?'timed':'regular';
  return Object.freeze({mode,text_required:Boolean(text_response_required),
    video_required:mode==='timed'?true:mode==='quiz'?false:Boolean(video_response_required),
    video_allowed:mode!=='quiz'});
}

export function normalizeAssignmentResponseRequirements(value,{quiz=false,timed=false}={}) {
  return {text_response_required:Boolean(value?.text_response_required),
    video_response_required:quiz?false:timed?true:value?.video_response_required===undefined?true:Boolean(value.video_response_required)};
}
