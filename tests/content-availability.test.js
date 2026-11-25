import test from 'node:test';
import assert from 'node:assert/strict';
import {classCategory,effectiveUnitStart,effectiveLessonStart,effectiveAssignmentClose,
  assignmentVisibility,studentResponsePolicy,timingAdvisories} from '../cloudflare/content-availability.js';

test('class categories use half-open periods and no dates are current',()=>{
  assert.equal(classCategory({},100),'current');
  assert.equal(classCategory({starts_at:200},100),'future');
  assert.equal(classCategory({starts_at:100,ends_at:200},100),'current');
  assert.equal(classCategory({ends_at:200},200),'past');
});

test('unit and lesson starts inherit their parent hard gate',()=>{
  const course={starts_at:10000},unit={starts_at:12000},lesson={starts_at:11000};
  assert.equal(effectiveUnitStart(course,unit),12000);
  assert.equal(effectiveLessonStart(course,unit,lesson),12000);
});

test('released assignment cannot open before its class or unit',()=>{
  const course={starts_at:10000,ends_at:20000};
  assert.equal(assignmentVisibility(course,{release_at:9000},9000).visible,false);
  assert.equal(assignmentVisibility(course,{release_at:-1,unit_starts_at:12000},11999).visible,false);
  assert.equal(assignmentVisibility(course,{release_at:-1,unit_starts_at:12000},12000).visible,true);
  assert.equal(assignmentVisibility(course,{release_at:null,schedule_starts_at:12000},13000).released,false);
  assert.equal(studentResponsePolicy(course,{release_at:9000},20000).can_submit,false);
  assert.equal(studentResponsePolicy(course,{release_at:9000},20000).reason,'closed');
});

test('explicit close cannot extend beyond the class end',()=>{
  const course={ends_at:20000};
  assert.equal(effectiveAssignmentClose(course,{closes_at:null}),20000);
  assert.equal(effectiveAssignmentClose(course,{closes_at:25000}),20000);
  assert.equal(studentResponsePolicy(course,{release_at:9000,closes_at:25000},22000).can_submit,false);
  assert.ok(timingAdvisories(course,{release_at:9000,closes_at:25000}).some(x=>x.code==='CLOSE_AFTER_CLASS'));
});
