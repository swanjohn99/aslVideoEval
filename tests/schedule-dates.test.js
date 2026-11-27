import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleTimestamp,scheduleDate,displayScheduleDate,normalizeScheduleTimezone,normalizeDeadlineTime,submissionDeadlineLabel} from '../web/schedule-dates.js';
test('fixed class timezone and daylight saving offsets',()=>{
  assert.equal(scheduleTimestamp('2027-01-11','America/New_York'),Date.UTC(2027,0,11,6));
  assert.equal(scheduleTimestamp('2027-05-21','America/New_York',true),Date.UTC(2027,4,22,4));
  assert.equal(scheduleTimestamp('2027-03-14','America/New_York'),Date.UTC(2027,2,14,6));
  assert.equal(scheduleTimestamp('2027-03-14','America/New_York',true),Date.UTC(2027,2,15,4));
  assert.equal(scheduleTimestamp('2027-11-07','America/New_York'),Date.UTC(2027,10,7,5));
  assert.equal(scheduleTimestamp('2027-11-07','America/New_York',true),Date.UTC(2027,10,8,5));
  assert.equal(scheduleTimestamp('2027-05-21','Asia/Kolkata'),Date.UTC(2027,4,20,19,30));
  assert.equal(normalizeScheduleTimezone('Asia/Kolkata'),'Asia/Kolkata');
  assert.equal(displayScheduleDate(Date.UTC(2027,4,22,4),'America/New_York',true),'05/21/2027');
  assert.equal(scheduleDate(Date.UTC(2027,0,11,6),'America/New_York'),'2027-01-11');
  assert.throws(()=>scheduleTimestamp('2027-02-30','UTC'));
  assert.throws(()=>scheduleTimestamp(123456,'UTC'));
  assert.throws(()=>normalizeScheduleTimezone('not/a-zone'));
});

test('configurable submission deadlines follow the class timezone and daylight saving',()=>{
  assert.equal(scheduleTimestamp('2027-01-11','America/New_York',true,'17:00'),Date.UTC(2027,0,11,22));
  assert.equal(scheduleTimestamp('2027-05-21','America/New_York',true,'17:00'),Date.UTC(2027,4,21,21));
  assert.equal(scheduleDate(Date.UTC(2027,4,21,21),'America/New_York',true),'2027-05-21');
  assert.equal(submissionDeadlineLabel('17:00','America/New_York',Date.UTC(2027,0,11)),'Submission at 5 PM (EST)');
  assert.equal(submissionDeadlineLabel('17:00','America/New_York',Date.UTC(2027,4,21)),'Submission at 5 PM (EDT)');
  assert.throws(()=>normalizeDeadlineTime('25:00'));
});
