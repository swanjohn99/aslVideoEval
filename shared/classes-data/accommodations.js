// Shared, JSON-native per-student assignment accommodation contracts (#379).
// No browser or Worker I/O.
import {object,oneOf,integer,fail} from './contracts.js';
import {defaultAssessment} from './instructional-content.js';

export const MAX_ATTEMPTS_MODES=Object.freeze(['inherit','limit','unlimited']);
export const TIME_LIMIT_MODES=Object.freeze(['inherit','limit','unlimited']);
export const CONTINUOUS_RECORDING_MODES=Object.freeze(['inherit','required','allowed']);

export function defaultAccommodation(){
  return {
    max_attempts_mode:'inherit',
    max_attempts:null,
    time_limit_mode:'inherit',
    time_limit_seconds:null,
    continuous_recording_mode:'inherit'
  };
}

export function isDefaultAccommodation(acc){
  if(!acc||typeof acc!=='object')return true;
  return (acc.max_attempts_mode||'inherit')==='inherit'
    &&(acc.time_limit_mode||'inherit')==='inherit'
    &&(acc.continuous_recording_mode||'inherit')==='inherit';
}

export function validateAccommodation(input){
  if(input===null||input===undefined)return defaultAccommodation();
  object(input,'accommodation');
  const maxAttemptsMode=input.max_attempts_mode??'inherit';
  const timeLimitMode=input.time_limit_mode??'inherit';
  const continuousMode=input.continuous_recording_mode??'inherit';
  oneOf(maxAttemptsMode,MAX_ATTEMPTS_MODES,'max attempts accommodation mode');
  oneOf(timeLimitMode,TIME_LIMIT_MODES,'time limit accommodation mode');
  oneOf(continuousMode,CONTINUOUS_RECORDING_MODES,'continuous recording accommodation mode');

  let maxAttempts=null;
  if(maxAttemptsMode==='limit'){
    maxAttempts=integer(input.max_attempts,'max attempts',1,100);
  }else if(input.max_attempts!==null&&input.max_attempts!==undefined){
    fail('max_attempts must be null unless max_attempts_mode is limit.');
  }

  let timeLimitSeconds=null;
  if(timeLimitMode==='limit'){
    timeLimitSeconds=integer(input.time_limit_seconds,'time limit seconds',1,3600);
  }else if(input.time_limit_seconds!==null&&input.time_limit_seconds!==undefined){
    fail('time_limit_seconds must be null unless time_limit_mode is limit.');
  }

  return {
    max_attempts_mode:maxAttemptsMode,
    max_attempts:maxAttempts,
    time_limit_mode:timeLimitMode,
    time_limit_seconds:timeLimitSeconds,
    continuous_recording_mode:continuousMode
  };
}

export function resolveEffectiveAssessment(baseAssessment,accommodation){
  if(baseAssessment?.type==='quiz')return structuredClone(baseAssessment);
  const base=baseAssessment?.type==='submission'
    ?baseAssessment
    :defaultAssessment('submission');
  const acc=accommodation?validateAccommodation(accommodation):defaultAccommodation();

  let continuous=Boolean(base.continuous_recording);
  if(acc.continuous_recording_mode==='required')continuous=true;
  else if(acc.continuous_recording_mode==='allowed')continuous=false;

  let timed=Boolean(base.timed_recording);
  let timeLimit=timed?base.time_limit_seconds:null;
  if(acc.time_limit_mode==='limit'){
    timed=true;
    timeLimit=acc.time_limit_seconds;
  }else if(acc.time_limit_mode==='unlimited'){
    timed=false;
    timeLimit=null;
  }

  let maxAttempts=base.max_attempts??null;
  if(acc.max_attempts_mode==='limit')maxAttempts=acc.max_attempts;
  else if(acc.max_attempts_mode==='unlimited')maxAttempts=null;

  return {
    type:'submission',
    response_mode:base.response_mode||'choice',
    continuous_recording:continuous,
    timed_recording:timed,
    time_limit_seconds:timeLimit,
    max_attempts:maxAttempts
  };
}

export function formatDurationBrief(seconds){
  const total=Number(seconds);
  if(!Number.isFinite(total)||total<=0)return '';
  const mins=Math.floor(total/60),rem=total%60;
  if(mins===0)return `${rem}s`;
  return rem===0?`${mins} min`:`${mins}m ${rem}s`;
}

export function summarizeAccommodation(acc){
  if(!acc||isDefaultAccommodation(acc))return 'Class default';
  const parts=[];
  if(acc.time_limit_mode==='limit')parts.push(`Time limit: ${formatDurationBrief(acc.time_limit_seconds)}`);
  else if(acc.time_limit_mode==='unlimited')parts.push('No time limit');
  if(acc.max_attempts_mode==='limit')parts.push(acc.max_attempts===1?'1 attempt':`${acc.max_attempts} attempts`);
  else if(acc.max_attempts_mode==='unlimited')parts.push('Unlimited attempts');
  if(acc.continuous_recording_mode==='required')parts.push('Continuous recording');
  else if(acc.continuous_recording_mode==='allowed')parts.push('Pause allowed');
  return parts.join(' · ')||'Class default';
}
