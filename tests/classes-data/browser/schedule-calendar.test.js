import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleConstraints,blockedDateReason} from '../../../web/schedule-calendar.js';
import {scheduleTimestamp} from '../../../web/schedule-dates.js';
// Explicit non-midnight instants exercise equal timestamp boundaries.
const t=d=>Date.UTC(2027,0,d,1);
const assignment={id:'a',type:'assignment',title:'Final project',starts_at:t(13),ends_at:t(22),grace_days:30,closes_at:t(29)};
const unit={id:'u',title:'Unit 1',starts_at:t(11),ends_at:t(24),items:[assignment]};
const course={id:'c',title:'Class',timezone:'UTC',starts_at:t(1),ends_at:t(29),units:[unit]};
test('child dates obey both effective parent boundaries and own opposite boundary',()=>{
  const c=scheduleConstraints({kind:'assignment',item:assignment,course});
  assert.equal(c.allowed(t(10),'start',t(22)),false);
  assert.equal(c.allowed(t(11),'start',t(22)),true);
  assert.equal(c.allowed(t(23),'start',t(22)),false);
  assert.equal(c.allowed(t(24),'end',t(13)),true);
  assert.equal(c.allowed(t(25),'end',t(13)),false);
  assert.equal(c.allowed(t(13),'end',t(13)),true);
  assert.equal(c.parentStart.label,'Unit start date');
});
test('descendant academic dates limit parent edits without grace or cutoff',()=>{
  const c=scheduleConstraints({kind:'unit',item:unit,course});
  assert.equal(c.allowed(t(14),'start',t(24)),false);
  assert.equal(c.allowed(t(13),'start',t(24)),true);
  assert.equal(c.allowed(t(21),'end',t(11)),false);
  assert.equal(c.allowed(t(22),'end',t(11)),true);
  assert.equal(c.childEnd.name,'Final project');
  assert.equal(c.childEnd.value,t(22));
});
test('inheritance resolves recursively and descendant opposite boundary constrains a parent',()=>{
  const a={...assignment,starts_at:null,ends_at:t(8)};
  const u={...unit,starts_at:null,ends_at:null,items:[a]};
  const c={...course,units:[u]};
  const child=scheduleConstraints({kind:'assignment',item:a,course:c});
  assert.equal(child.inherited('start'),t(1));
  assert.equal(child.inherited('end'),t(29));
  const parent=scheduleConstraints({kind:'class',item:c,course:c});
  assert.equal(parent.allowed(t(9),'start',t(29)),false);
  assert.equal(parent.allowed(t(8),'start',t(29)),true);
  assert.equal(parent.allowed(t(7),'end',t(1)),false);
});
test('unbounded sides do not invent restrictions and replacement versions are included',()=>{
  const a={...assignment,starts_at:null,ends_at:null,replacement_children:[{id:'v2',type:'assignment',title:'Version 2',starts_at:t(15),ends_at:t(23)}]};
  const u={...unit,starts_at:null,ends_at:null,items:[a]};
  const c={...course,starts_at:null,ends_at:null,units:[u]};
  const child=scheduleConstraints({kind:'assignment',item:a,course:c});
  assert.equal(child.inherited('start'),null);
  assert.equal(child.inherited('end'),null);
  const parent=scheduleConstraints({kind:'unit',item:u,course:c});
  assert.equal(parent.allowed(t(14),'end',null),false);
  assert.equal(parent.childEnd.name,'Version 2');
});

test('blocked date tooltips describe only the violated boundary and never include item names',()=>{
  const child=scheduleConstraints({kind:'assignment',item:assignment,course});
  const reason=(c,value,side,other)=>blockedDateReason(value,side,other,c,'UTC');
  const parentStart=reason(child,t(10),'start',t(22));
  assert.match(parentStart,/^Blocked because the parent unit starts on /);
  assert.ok(!parentStart.includes('Unit 1'));
  assert.match(reason(child,t(25),'end',t(13)),/^Blocked because the parent unit ends on /);
  assert.match(reason(child,t(23),'start',t(22)),/^Blocked because this item ends on /);
  const parent=scheduleConstraints({kind:'unit',item:unit,course});
  const descendant=reason(parent,t(14),'start',t(24));
  assert.match(descendant,/^Blocked because one of the assignments starts on /);
  assert.ok(!descendant.includes('Final project'));
  assert.match(reason(parent,t(21),'end',t(11)),/^Blocked because one of the assignments ends on /);
  const root=scheduleConstraints({kind:'class',item:course,course});
  assert.match(reason(root,t(12),'start',t(29)),/^Blocked because one of the units starts on /);
});

test('same local start date is selectable even when the parent was published later that day',()=>{
  const day='2027-03-14';
  for(const zone of ['UTC','America/New_York','America/Los_Angeles','Europe/London','Asia/Kolkata','Asia/Kathmandu','Pacific/Kiritimati','Australia/Lord_Howe']){
  const published=scheduleTimestamp(day,zone,true,'14:30');
  const normal=scheduleTimestamp(day,zone);
  const end=scheduleTimestamp('2027-03-20',zone,true,'17:00');
  const a={id:'a',type:'assignment',starts_at:null,ends_at:end};
  const l={id:'l',type:'lesson',starts_at:null,ends_at:end};
  const u={id:'u',starts_at:null,ends_at:end,items:[a,l]};
  const c={id:'c',timezone:zone,starts_at:published,ends_at:end,units:[u]};
  assert.ok(normal<published);
  for(const [kind,item] of [['unit',u],['assignment',a],['lesson',l]]){
    const constraints=scheduleConstraints({kind,item,course:c});
    assert.equal(constraints.startForDate(day),published);
    assert.equal(constraints.allowed(constraints.startForDate(day),'start',end),true);
    assert.equal(constraints.allowed(constraints.startForDate('2027-03-13'),'start',end),false);
    assert.equal(constraints.startForDate('2027-03-15'),scheduleTimestamp('2027-03-15',zone));
    assert.equal(constraints.startForDate(''),null);
  }
  u.starts_at=published+3600000;
  const child=scheduleConstraints({kind:'assignment',item:a,course:c});
  assert.equal(child.startForDate(day),u.starts_at);
  assert.equal(child.allowed(child.startForDate(day),'start',end),true);
  }
});

test('midnight end does not permit the next displayed calendar day as a start',()=>{
  for(const zone of ['UTC','America/New_York','Asia/Kolkata']){
    const start=scheduleTimestamp('2027-03-14',zone),end=scheduleTimestamp('2027-03-14',zone,true);
    const a={id:'a',type:'assignment',starts_at:start,ends_at:end};
    const u={id:'u',starts_at:start,ends_at:end,items:[a]};
    const c={id:'c',timezone:zone,starts_at:start,ends_at:end,units:[u]};
    const constraints=scheduleConstraints({kind:'assignment',item:a,course:c});
    assert.equal(constraints.allowed(start,'start',end),true);
    assert.equal(constraints.allowed(end,'start',end),false);
    assert.equal(constraints.allowed(end,'end',end),false);
    assert.match(blockedDateReason(end,'start',end,constraints,zone),/ends on/);
  }
});
