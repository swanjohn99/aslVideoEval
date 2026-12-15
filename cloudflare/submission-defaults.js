import {normalizeScheduleTimezone,normalizeDeadlineTime} from '../shared/classes-data/schedule-dates.js';
export const initialDeadlineTime='17:00';
export function submissionDefaults(user){
  return {default_schedule_timezone:user?.default_schedule_timezone||null,
    default_submission_deadline_time:user?.default_submission_deadline_time||null,
    submission_defaults_pending:!!user?.submission_defaults_pending};
}
export function validateSubmissionDefaults(body,initial=false){
  return {timezone:normalizeScheduleTimezone(body.schedule_timezone??''),deadline:initial?initialDeadlineTime:normalizeDeadlineTime(body.submission_deadline_time??'')};
}
export async function persistSubmissionDefaults(db,user,body,initial=false){
  if(initial&&!user.submission_defaults_pending)return submissionDefaults(user);
  const {timezone,deadline}=validateSubmissionDefaults(body,initial);
  await db.prepare('UPDATE users SET default_schedule_timezone=?,default_submission_deadline_time=?,submission_defaults_pending=0 WHERE id=?'+(initial?' AND submission_defaults_pending=1':'')).bind(timezone,deadline,user.id).run();
  const result=await db.prepare('SELECT default_schedule_timezone,default_submission_deadline_time,submission_defaults_pending FROM users WHERE id=?').bind(user.id).first();
  return submissionDefaults(result);
}
