// Shared, JSON-native instructional content contracts. No browser or Worker I/O.
import {keys,object,oneOf,integer,string,bool,array,id,nullable,own,fail,canonicalJson} from './contracts.js';

export const legacyAssessmentFields=Object.freeze(['assignment_type','response_type','response_mode','quiz','quiz_config','timed','timed_assignment','continuous_recording','continuous_recording_only','time_limit_seconds','attempts','max_attempts','written_response','video_response','instructions','extra_time_seconds','allow_written_response','allow_video_response','quiz_questions','quiz_settings','timed_settings']);
export const isInstructionalContent=kind=>kind==='lesson'||kind==='assignment';
export const hasLegacyAssessment=item=>legacyAssessmentFields.some(k=>own(item,k));
export const EXPECTED_RESPONSE_FORMAT_OPTIONS=Object.freeze([
  Object.freeze(['video','Video response only']),
  Object.freeze(['written','Written response only']),
  Object.freeze(['both','Video and written response']),
  Object.freeze(['choice',"Video or written response — student's choice"])
]);
export const VALID_RESPONSE_MODES=Object.freeze(EXPECTED_RESPONSE_FORMAT_OPTIONS.map(([mode])=>mode));
export function validateResponseModeOverride(value){
  return value===null?null:oneOf(value,VALID_RESPONSE_MODES,'response mode override');
}
const RESPONSE_FORMAT_LABELS=new Map(EXPECTED_RESPONSE_FORMAT_OPTIONS);
export const expectedResponseFormatLabel=mode=>RESPONSE_FORMAT_LABELS.get(mode)??null;
export function summarizeAssignmentNotice(assessmentOrEntry){
  const assessment=assessmentOrEntry?.type==='submission'||assessmentOrEntry?.type==='quiz'
    ?assessmentOrEntry
    :assessmentOrEntry?.assessment??null;
  if(assessment?.type==='quiz'){
    return {responseFormatLabel:null,restrictions:[],hasRestrictions:false,noticeItems:[],summaryText:''};
  }
  const source=assessment?.type==='submission'?assessment:assessmentOrEntry;
  if(!source||typeof source!=='object'){
    return {responseFormatLabel:null,restrictions:[],hasRestrictions:false,noticeItems:[],summaryText:''};
  }
  const responseFormatLabel=expectedResponseFormatLabel(source.response_mode);
  const restrictions=[];
  const timeLimit=assessment?.type==='submission'
    ?(assessment.timed_recording?assessment.time_limit_seconds:null)
    :source.extra_time_seconds;
  if(timeLimit!==null&&timeLimit!==undefined&&Number.isFinite(Number(timeLimit))&&Number(timeLimit)>0){
    restrictions.push(`Time limit: ${Number(timeLimit)} seconds`);
  }
  const continuous=assessment?.type==='submission'
    ?Boolean(assessment.continuous_recording)
    :Boolean(source.continuous_recording_only);
  if(continuous){
    restrictions.push('Continuous recording (no pause)');
  }
  const attempts=source.max_attempts;
  if(attempts!==null&&attempts!==undefined&&Number.isFinite(Number(attempts))&&Number(attempts)>0){
    const count=Number(attempts);
    restrictions.push(count===1?'1 attempt only':`${count} attempts max`);
  }
  const noticeItems=[
    ...(responseFormatLabel?[`Expected response: ${responseFormatLabel}`]:[]),
    ...restrictions
  ];
  return {
    responseFormatLabel,
    restrictions,
    hasRestrictions:restrictions.length>0,
    noticeItems,
    summaryText:noticeItems.join(' · ')
  };
}
export function defaultAssessment(type='submission'){
  return type==='quiz'?{type:'quiz',written_response_enabled:false,questions:[]}:
    {type:'submission',response_mode:'choice',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null};
}
export function validateAssessment(value,{published=false}={}){
  object(value,'assessment');
  oneOf(value.type,['submission','quiz'],'assessment type');
  if(value.type==='submission'){
    keys(value,['type','response_mode','continuous_recording','timed_recording','time_limit_seconds','max_attempts'],[],'submission assessment');
    oneOf(value.response_mode,['video','written','both','choice'],'response mode');
    bool(value.continuous_recording);bool(value.timed_recording);
    nullable(value.time_limit_seconds,v=>integer(v,'time limit',1));
    nullable(value.max_attempts,v=>integer(v,'max attempts',1));
    if(value.timed_recording!==(value.time_limit_seconds!==null))fail('Timed recording requires a positive time limit; untimed recording has no limit.');
  }else{
    keys(value,['type','written_response_enabled','questions'],[],'quiz assessment');
    bool(value.written_response_enabled);
    const seen=new Set();let last=-1;
    array(value.questions,q=>{
      keys(q,['id','timestamp_ms','type','question'],['choices','correct_choice'],'quiz question');
      id(q.id);if(seen.has(q.id))fail('Duplicate question ID');seen.add(q.id);
      integer(q.timestamp_ms,'video timestamp');if(q.timestamp_ms<last)fail('Quiz timestamps must be ordered');last=q.timestamp_ms;
      oneOf(q.type,['multiple_choice','written_response'],'question type');
      string(q.question);if(!q.question.trim())fail('Question text is required.');
      if(q.type==='multiple_choice'){
        array(q.choices,s=>{string(s);if(!s.trim())fail('Empty answer choice');},'choices');
        if(q.choices.length<2||new Set(q.choices).size!==q.choices.length)fail('Provide at least two distinct choices.');
        if(own(q,'correct_choice'))nullable(q.correct_choice,v=>integer(v,'correct choice',0,q.choices.length-1));
      }else if(own(q,'choices')||own(q,'correct_choice'))fail('Written response questions cannot have multiple-choice answers.');
    });
    if(published&&!value.questions.length)fail('Add at least one question before publishing a quiz.');
  }
  canonicalJson(value);
  return value;
}
export function quizVideoAssetId(item){
  if(typeof item?.asset_id==='string'&&item.asset_id.trim())return item.asset_id.trim();
  if(typeof item?.video_asset_id==='string'&&item.video_asset_id.trim())return item.video_asset_id.trim();
  if(!Array.isArray(item?.comments))return null;
  for(const c of item.comments){
    if(!c||typeof c!=='object')continue;
    if(c.is_teacher===false||c.is_study_material===false||c.status==='draft')continue;
    if(c.target_comment_id||c.replyStudentId||c.student_id)continue;
    const ref=typeof c.asset_id==='string'&&c.asset_id.trim()?c.asset_id.trim():(typeof c.video_asset_id==='string'&&c.video_asset_id.trim()?c.video_asset_id.trim():null);
    if(ref)return ref;
  }
  return null;
}
export function validateInstructionalContent(item){
  // Old records retain their exact immutable definition and are not silently migrated.
  if(own(item,'assessment')){
    if(item.type!=='assignment'||hasLegacyAssessment(item))fail('Use exactly one assessment definition; legacy quiz/response fields cannot coexist.');
    validateAssessment(item.assessment,{published:item.publication_state==='published'});
    if(item.assessment.type==='quiz'&&item.publication_state==='published'&&!quizVideoAssetId(item))fail('A published video quiz requires a video reference.');
  }
  return item;
}
export function publicAssessment(value){
  validateAssessment(value);
  if(value.type==='submission')return {...value};
  return {type:'quiz',written_response_enabled:value.written_response_enabled,questions:value.questions.map(q=>({
    id:q.id,timestamp_ms:q.timestamp_ms,type:q.type,question:q.question,
    ...(q.type==='multiple_choice'?{choices:[...q.choices]}:{})
  }))};
}
