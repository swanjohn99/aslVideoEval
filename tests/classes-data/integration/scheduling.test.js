import test from 'node:test';
import assert from 'node:assert/strict';
import {effectiveSchedule,validateScheduleHierarchy,participationWindow,refreshAssignmentCutoffs,scheduledFinalSubmission,initializePublishedStart,rebaseFutureSchedules} from '../../../shared/classes-data/scheduling.js';
import {applyCommand,renderClass,partitionWorkspaceClasses} from '../../../web/classes-data/render-model.js';
import {isInactiveClass,hasClassEnded} from '../../../shared/classes-data/class-projection.js';
import {scheduleTimestamp,scheduleStartTimestamp} from '../../../shared/classes-data/schedule-dates.js';

const d=day=>Date.UTC(2027,0,day,17);
const make=()=>({id:'c',title:'Class',publication_state:'draft',starts_at:d(1),ends_at:d(31),timezone:'UTC',units:[{id:'u',title:'Unit',starts_at:d(5),ends_at:d(20),items:[{id:'a',type:'assignment',title:'Assignment',starts_at:d(10),ends_at:d(18),grace_days:30,close_origin:'scheduled',closes_at:null},{id:'l',type:'lesson',title:'Lesson',starts_at:null,ends_at:null}]}]});
test('strict recursive hierarchy; equal dates, overlaps and unspecified dates are allowed',()=>{
  const c=make(),u=c.units[0],a=u.items[0],l=u.items[1];
  validateScheduleHierarchy(c);
  assert.deepEqual(effectiveSchedule(c,u,l),{start:d(5),end:d(20)});
  a.starts_at=d(4);assert.throws(()=>validateScheduleHierarchy(c),{code:'INVALID_SCHEDULE'});
  a.starts_at=d(10);a.ends_at=d(21);assert.throws(()=>validateScheduleHierarchy(c),{code:'INVALID_SCHEDULE'});
  u.starts_at=null;u.ends_at=null;a.ends_at=d(32);assert.throws(()=>validateScheduleHierarchy(c),{code:'INVALID_SCHEDULE'});
  a.ends_at=d(31);a.starts_at=d(31);validateScheduleHierarchy(c);
  a.starts_at=d(32);assert.throws(()=>validateScheduleHierarchy(c),{code:'INVALID_SCHEDULE'});
  a.starts_at=null;a.ends_at=null;validateScheduleHierarchy(c);
  assert.deepEqual(effectiveSchedule(c,u,a),{start:d(1),end:d(31)});
});

test('inherited due, arbitrary grace, exact closing instant, manual close and no-boundary schedules',()=>{
  const c=make(),u=c.units[0],a=u.items[0],l=u.items[1];
  a.ends_at=null;a.grace_days=30;
  assert.deepEqual(participationWindow(c,u,a),{start:d(10),end:d(20),cutoff:d(50)});
  assert.equal(participationWindow(c,u,l).cutoff,d(20));
  a.close_origin='manual_close';a.closes_at=d(15);
  assert.equal(participationWindow(c,u,a).cutoff,d(15));
  a.close_origin='scheduled';a.grace_days=0;
  assert.equal(participationWindow(c,u,a).cutoff,d(20));
  a.grace_days=4000;assert.equal(participationWindow(c,u,a).cutoff,d(4020));
  c.ends_at=null;u.ends_at=null;a.ends_at=null;
  assert.equal(participationWindow(c,u,a).cutoff,null);
});
test('parent edits recalculate inherited cutoff without mutating explicit dates; manual closure remains',()=>{
  const previous=make(),u=previous.units[0],a=u.items[0];a.ends_at=null;
  const next=structuredClone(previous);next.units[0].ends_at=d(22);
  refreshAssignmentCutoffs(next,previous);
  assert.equal(next.units[0].items[0].ends_at,null);
  assert.equal(next.units[0].items[0].closes_at,d(52));
  const manual=structuredClone(next);manual.units[0].items[0].close_origin='manual_close';manual.units[0].items[0].closes_at=d(17);manual.units[0].ends_at=d(24);
  refreshAssignmentCutoffs(manual,next);
  assert.equal(manual.units[0].items[0].closes_at,d(17));
  const workspace={classes:[make()]};
  const edited=applyCommand(workspace,{type:'patch',target_id:'u',fields:{starts_at:d(6)}},{now:()=>d(2)}).workspace.classes[0];
  assert.equal(edited.units[0].ends_at,d(20));
  assert.equal(edited.units[0].items[0].starts_at,d(10));
  assert.throws(()=>applyCommand(workspace,{type:'patch',target_id:'u',fields:{starts_at:d(11)}},{now:()=>d(2)}),{code:'INVALID_SCHEDULE'});
});
test('publishing preserves schedules and does not initialize incompatible start dates',()=>{
  const c=make(),u=c.units[0],l=u.items[1];l.starts_at=null;
  initializePublishedStart(c,l,d(2));assert.equal(l.starts_at,null);
  initializePublishedStart(c,l,d(8));assert.equal(l.starts_at,d(8));
  initializePublishedStart(c,l,d(9));assert.equal(l.starts_at,d(8));
  c.starts_at=null;initializePublishedStart(c,c,d(9));assert.equal(c.starts_at,null);
});
test('grace is local calendar days across DST; timezone changes preserve future wall time',()=>{
  const before=scheduleTimestamp('2027-03-13','America/New_York',true,'17:00');
  const after=scheduledFinalSubmission(before,1,'America/New_York');
  assert.equal(after-before,23*3600000);
  const c=make();c.timezone='America/New_York';c.starts_at=before;c.ends_at=after;c.units=[];
  rebaseFutureSchedules(c,'America/New_York','America/Chicago',0);
  assert.equal(c.starts_at,before+3600000);assert.equal(c.ends_at,after+3600000);
});

test('hierarchy rejects next-day start at exclusive midnight; equal start/end dates remain valid',()=>{
  for(const zone of ['UTC','America/New_York','Asia/Kolkata','Pacific/Kiritimati']){
    const start=scheduleTimestamp('2027-01-10',zone),end=scheduleTimestamp('2027-01-10',zone,true);
    const c={id:'c',timezone:zone,starts_at:start,ends_at:end,units:[{id:'u',starts_at:start,ends_at:end,items:[{id:'a',type:'assignment',starts_at:start,ends_at:end,grace_days:0}]}]};
    validateScheduleHierarchy(c);
    c.units[0].items[0].starts_at=end;
    assert.throws(()=>validateScheduleHierarchy(c),{code:'INVALID_SCHEDULE'});
    c.units[0].items[0].starts_at=null;c.units[0].starts_at=end;
    assert.throws(()=>validateScheduleHierarchy(c),{code:'INVALID_SCHEDULE'});
  }
});
test('midnight grace preserves the calendar end date across skipped midnight',()=>{
  const zone='America/Santiago';
  const due=scheduleTimestamp('2027-09-04',zone,true,'00:00');
  assert.equal(scheduledFinalSubmission(due,1,zone),scheduleTimestamp('2027-09-05',zone,true,'00:00'));
  assert.equal(scheduledFinalSubmission(due,0,zone),due);
});

test('time-only assignment edit preserves due, grace and manual cutoff; exact bounds and inheritance still apply',()=>{
  const c=make(),u=c.units[0],a=u.items[0];
  a.close_origin='manual_close';a.closes_at=d(17);
  const workspace={classes:[c]},edit=starts_at=>applyCommand(workspace,{type:'patch',target_id:'a',fields:{starts_at}},{now:()=>d(2)}).workspace.classes[0];
  const start=scheduleStartTimestamp('2027-01-10','UTC','19:37');
  const changed=edit(start),updated=changed.units[0].items[0];
  assert.equal(updated.starts_at,start);
  assert.equal(updated.ends_at,a.ends_at);
  assert.equal(updated.grace_days,a.grace_days);
  assert.equal(updated.closes_at,a.closes_at);
  assert.equal(participationWindow(changed,changed.units[0],updated).start,start);
  initializePublishedStart(changed,updated,d(9));
  assert.equal(updated.starts_at,start);
  assert.throws(()=>edit(d(5)-60000),{code:'INVALID_SCHEDULE'});
  assert.throws(()=>edit(d(18)+60000),{code:'INVALID_SCHEDULE'});
  const inherited=edit(null);
  assert.equal(participationWindow(inherited,inherited.units[0],inherited.units[0].items[0]).start,u.starts_at);
});

test('inactive status waits for the last published assignment cutoff, not the academic end',()=>{
  const c=make(),u=c.units[0],a=u.items[0],l=u.items[1];
  c.publication_state=u.publication_state=a.publication_state=l.publication_state='published';
  u.ends_at=a.ends_at=null; // Inherit the class due date.
  a.grace_days=40;
  const b={...a,id:'b',grace_days:10};
  u.items.push(b);
  assert.equal(hasClassEnded(c,d(31)),true);
  assert.equal(isInactiveClass(c,d(31)),false);
  assert.equal(renderClass(c,0,d(31)).read_only,false);
  assert.equal(renderClass(c,0,d(31)).status,'current');
  assert.deepEqual(partitionWorkspaceClasses([c],d(31)),{active:[c],inactive:[]});
  assert.equal(isInactiveClass(c,d(71)-1),false);
  assert.equal(isInactiveClass(c,d(71)),true);
  assert.equal(renderClass(c,0,d(71)).read_only,true);

  a.close_origin='manual_close';a.closes_at=d(33);
  assert.equal(isInactiveClass(c,d(33)),false); // b is still open.
  assert.equal(isInactiveClass(c,d(41)),true);
  b.publication_state='draft';b.grace_days=4000;
  assert.equal(isInactiveClass(c,d(33)),true);
  a.close_origin='scheduled';u.publication_state='draft';
  assert.equal(isInactiveClass(c,d(31)),true);
  u.publication_state='published';a.publication_state='draft';
  assert.equal(isInactiveClass(c,d(31)),true);
  c.publication_state='draft';
  assert.equal(isInactiveClass(c,d(71)),false);
});
