import {formatScheduleDay,isEndOfCalendarDay} from './schedule-dates.js';
import {scheduledFinalSubmission} from '../shared/classes-data/scheduling.js';

// The Studio projection already resolves inheritance and submission cutoffs.
export function studioAssignmentDeadline(assignment,timezone='UTC',now=Date.now()){
  const due=assignment?.ends_at;
  if(!Number.isSafeInteger(due))return null;
  const grace=Number.isSafeInteger(assignment.grace_days)&&assignment.grace_days>0?assignment.grace_days:0;
  const zone=assignment.schedule_timezone||timezone||'UTC';
  const scheduled=scheduledFinalSubmission(due,grace,zone);
  const cutoff=Number.isSafeInteger(assignment.closes_at)?assignment.closes_at:scheduled;
  const date=new Intl.DateTimeFormat('en-US',{timeZone:zone,month:'short',day:'numeric',year:'numeric'});
  const time=new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  const format=value=>date.format(value)+', '+time.format(value);
  const scheduledFormat=value=>isEndOfCalendarDay(value,zone)?formatScheduleDay(value,zone,true,'en-US')+' (end of day)':format(value);
  const label='Due '+scheduledFormat(due)+(grace?' · +'+grace+' '+(grace===1?'day':'days')+' grace':'');
  const tooltip='Due: '+scheduledFormat(due)+'\nFinal submission date: '+scheduledFormat(scheduled)+
    (isEndOfCalendarDay(scheduled,zone)?'\nExact scheduled cutoff: '+format(scheduled):'')+
    (cutoff!==scheduled?'\n'+(cutoff<scheduled?'Submissions close early: ':'Effective submission cutoff: ')+format(cutoff):'');
  return {label,tooltip,closed:now>=cutoff};
}

// Ordinary assignments also have a replacement group ID. Only groups
// with multiple distinct visible versions need a separate heading.
export function studioMultiVersionGroups(entries){
  const groups=new Map();
  for(const {groupId,assignmentId} of entries){
    if(!groupId||!assignmentId)continue;
    if(!groups.has(groupId))groups.set(groupId,new Set());
    groups.get(groupId).add(assignmentId);
  }
  return new Set([...groups].filter(([,ids])=>ids.size>1).map(([id])=>id));
}
