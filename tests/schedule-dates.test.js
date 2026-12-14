import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {scheduleStartTimestamp,scheduleClockTime,scheduleTimestamp,scheduleDate,displayScheduleDate,normalizeScheduleTimezone,normalizeDeadlineTime,submissionDeadlineLabel} from '../web/schedule-dates.js';
import {DEFAULT_CLASS_WEEKS, DEFAULT_UNIT_WEEKS, inclusiveEndDate, wholeScheduleWeeks} from '../web/schedule-dates.js';
import {createScheduleEditor} from '../web/schedule-editor.js';
import {createPeriodForm, periodDefaults} from '../web/schedule-period-fields.js';
test('fixed class timezone and daylight saving offsets',()=>{
  assert.equal(scheduleTimestamp('2027-01-11','America/New_York'),Date.UTC(2027,0,11,5));
  assert.equal(scheduleTimestamp('2027-05-21','America/New_York',true),Date.UTC(2027,4,22,4));
  assert.equal(scheduleTimestamp('2027-03-14','America/New_York'),Date.UTC(2027,2,14,5));
  assert.equal(scheduleTimestamp('2027-03-14','America/New_York',true),Date.UTC(2027,2,15,4));
  assert.equal(scheduleTimestamp('2027-11-07','America/New_York'),Date.UTC(2027,10,7,4));
  assert.equal(scheduleTimestamp('2027-11-07','America/New_York',true),Date.UTC(2027,10,8,5));
  assert.equal(scheduleTimestamp('2027-05-21','Asia/Kolkata'),Date.UTC(2027,4,20,18,30));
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

test('shared week helpers count inclusive dates without DST or device timezone drift', () => {
  assert.equal(DEFAULT_CLASS_WEEKS, 16);
  assert.equal(DEFAULT_UNIT_WEEKS, 2);
  assert.equal(inclusiveEndDate('2027-01-11', DEFAULT_CLASS_WEEKS), '2027-05-02');
  assert.equal(inclusiveEndDate('2027-03-08', DEFAULT_UNIT_WEEKS), '2027-03-21');
  assert.equal(inclusiveEndDate('2028-02-26', 1), '2028-03-03');
  assert.equal(wholeScheduleWeeks('2027-01-11', '2027-05-02'), 16);
  assert.equal(wholeScheduleWeeks('2027-03-08', '2027-03-21'), 2);
  assert.equal(wholeScheduleWeeks('2027-03-08', '2027-03-22'), null);
  assert.equal(wholeScheduleWeeks('2027-03-08', null), null);
  assert.equal(wholeScheduleWeeks('2027-03-08', '2027-03-07'), null);
  assert.throws(() => inclusiveEndDate('2027-02-30', 2));
  assert.throws(() => inclusiveEndDate('2027-01-01', 1.5));
});

// Small DOM double for the editor contract and command-flow regressions.
// Real-browser native validation and layout still need browser verification.
class Element {
  constructor(tag) {
    this.tag = tag; this.children = []; this.textContent = '';
    this.disabled = false; this.value = ''; this.listeners = {};
    this.attributes = {};
  }
  get firstChild() { return this; }
  get value() { return this._value; }
  set value(value) { this._value = String(value); }
  append(...children) {
    for (const child of children) {
      if (child.tag === '#fragment') this.children.push(...child.children.splice(0));
      else this.children.push(child);
    }
  }
  replaceChildren(...children) { this.children = children; }
  querySelector(selector) {
    const parts=selector.split(' ');
    const matches=(n,s)=>s.startsWith('.')?n.className?.split(' ').includes(s.slice(1)):s.startsWith('[')?Object.hasOwn(n.attributes,s.slice(1,-1)):n.tag===s;
    const descendants=n=>n.children.flatMap(c=>[c,...descendants(c)]);
    let nodes=[this];
    for(const part of parts)nodes=nodes.flatMap(n=>descendants(n).filter(c=>matches(c,part)));
    return nodes[0]||null;
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, fn) { this.listeners[key] = fn; }
  checkValidity() {
    if (this.disabled || this.type !== 'number') return true;
    return String(this.value) !== '' && Number.isInteger(Number(this.value)) &&
      Number(this.value) >= Number(this.min) && (this.max==null||this.max===''||Number(this.value) <= Number(this.max));
  }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners.close?.(); }
  remove() {}
}
const sliderHtml=readFileSync(new URL('../web/templates/schedule-slider.html',import.meta.url),'utf8');
function cloneSlider(){
  const root=new Element('#fragment'),stack=[root];
  // The fixture contains only ordinary tags, text and quoted/Boolean attributes.
  for(const token of sliderHtml.matchAll(/<\/?[a-z][^>]*>|[^<]+/gi)){
    const value=token[0],parent=stack.at(-1);
    if(value.startsWith('</')){stack.pop();continue;}
    if(!value.startsWith('<')){if(value.trim())parent.textContent+=value.trim();continue;}
    const [,tag,attrs]=value.match(/^<([a-z]+)([^>]*)>$/i);
    const el=new Element(tag);
    for(const m of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)){
      const [,key,v]=m;el.setAttribute(key,v??'');
      if(key==='class')el.className=v;
      else if(['type','min','max','step'].includes(key))el[key]=v;
    }
    parent.append(el);if(tag!=='input')stack.push(el);
  }
  return root.children[0].children[0];
}
function mockDocument() {
  return {body: new Element('body'), createElement: tag => new Element(tag),
    createDocumentFragment: () => new Element('#fragment'),
    getElementById: id => id==='schedule-slider-template'?{content:{firstElementChild:{cloneNode:cloneSlider}}}:null};
}
const inputsOf = element => element.children.filter(child => child.tag === 'label').map(label => label.children[0]);
const sliderFields=element=>{
  const period=element.children.find(child=>child.className==='schedule-slider-editor');
  const [startBox,endBox]=period.children[0].children;
  return {start:startBox.children[0].children[0],end:endBox.children[0].children[0],clearStart:startBox.children[1],clearEnd:endBox.children[1],slider:period.children[2]};
};
const assignmentInputs = element => {const {start,end}=sliderFields(element);const [grace]=inputsOf(element);return [start,end,grace];};
const assignment = {
  id: 'a', kind: 'assignment', title: 'Assignment', lifecycle_revision: 2,
  starts_at: scheduleTimestamp('2027-03-08', 'UTC'),
  ends_at: scheduleTimestamp('2027-03-21', 'UTC', true),
  closes_at: scheduleTimestamp('2027-03-18', 'UTC', true),
  grace_days: 3, end_origin: 'manual_close', close_origin: 'manual_close', submission_settings_configured: true
};

test('schedule editor preserves wire keys, unchanged/manual cutoff and date clearing', () => {
  const old = globalThis.document; globalThis.document = mockDocument();
  try {
    const editor = createScheduleEditor({item: assignment, timezone: 'UTC'});
    const [start, due, grace] = assignmentInputs(editor.element);
    assert.deepEqual(editor.changedPatch(), {});
    assert.equal(due.value, '2027-03-21');
    assert.equal(editor.validate(), true);
    due.value = ''; due.listeners.input(); grace.value = '5';
    assert.deepEqual(editor.changedPatch(), {end: null, grace_days: 5});
    grace.value = '-1';
    assert.equal(editor.validate(), false);
    editor.setDisabled(true);
    assert.ok([start, due, grace].every(input => input.disabled));
    assert.equal(editor.validate(), true);
    editor.setDisabled(false);
    assert.equal(editor.validate(), false);
    grace.value = '3'; due.value = '2027-03-21'; due.listeners.input();
    assert.deepEqual(editor.changedPatch(), {});
    for (const kind of ['class', 'unit', 'lesson']) {
      const item = {...assignment, kind, ends_at: assignment.ends_at, submission_settings_configured: false};
      const e = createScheduleEditor({item, timezone: 'UTC'});
      assert.deepEqual(e.changedPatch(), kind === 'class' ? {timezone: 'UTC', deadline_time: '00:00'} : {});
      assert.deepEqual(e.changedPatch({...item, submission_settings_configured: true}), {});
      const startField=kind==='lesson'?inputsOf(e.element)[0]:sliderFields(e.element).start;
      if(kind==='lesson')inputsOf(e.element)[1].value='';
      else sliderFields(e.element).clearEnd.onclick();
      assert.deepEqual(e.changedPatch({...item, submission_settings_configured:true}),{end:null});
      startField.value='2027-03-09';startField.listeners.input();
      assert.match(e.element.children.at(-1).children[0].textContent,/changes by 1 calendar days/);
    }
  } finally { globalThis.document = old; }
});

test('period forms default to 16 and 2 weeks and preserve manual/custom cutoffs',()=>{
  const old=globalThis.document;globalThis.document=mockDocument();
  try{
    for(const [kind,weeks,end] of [['class',16,'2027-06-27'],['unit',2,'2027-03-21']]){
      const f=createPeriodForm({kind,creating:true,timezone:'America/New_York',deadlineTime:'17:00'});
      f.begin.input.value='2027-03-08';f.refresh();
      assert.equal(Number(f.period.duration.value),weeks);
      assert.equal(f.finish.raw(),end);
      assert.equal(f.finish.effective(),scheduleTimestamp(end,'America/New_York',true,'17:00'));
      f.period.duration.value='1.5';assert.equal(f.finish.valid(),false);
    }
    const start=scheduleTimestamp('2027-03-08','UTC'),end=scheduleTimestamp('2027-03-22','UTC',true);
    assert.equal(periodDefaults({kind:'unit',start,end,timezone:'UTC',deadlineTime:'00:00'}).mode,'stored');
    const manual=createPeriodForm({kind:'unit',start,end:end+1234,timezone:'UTC',manual:true});
    assert.deepEqual(manual.period.changedEnd(),{});
    manual.begin.input.value='2027-03-09';
    assert.equal(manual.finish.effective(),end+1234);
    assert.deepEqual(manual.period.changedEnd(),{});
    manual.period.mode.value='weeks';manual.period.duration.value='2';
    assert.deepEqual(manual.period.changedEnd(),{end:'2027-03-22'});
  }finally{globalThis.document=old;}
});
test('assignment preview distinguishes manual cutoff and proposed due plus calendar grace',()=>{
  const old=globalThis.document;globalThis.document=mockDocument();
  try{
    const zone='America/New_York',due=scheduleTimestamp('2027-03-13',zone,true,'17:00');
    const item={...assignment,starts_at:scheduleTimestamp('2027-03-08',zone),ends_at:due,closes_at:due-123456,grace_days:0};
    const e=createScheduleEditor({item,timezone:zone,deadlineTime:'17:00'});
    const [, ,grace]=assignmentInputs(e.element);grace.value='2';grace.listeners.input();
    assert.deepEqual(e.changedPatch(),{grace_days:2});
    const preview=e.element.children.at(-1).children.map(x=>x.textContent).join(' ');
    assert.match(preview,/stored manual cutoff/);
  }finally{globalThis.document=old;}
});

test('date-first sliders, independent clear buttons, and optional ends for every editable kind',()=>{
  const old=globalThis.document;globalThis.document=mockDocument();
  try{
    for(const kind of ['class','unit','assignment']){
      const item={...assignment,kind,end_origin:'schedule',ends_at:assignment.ends_at,closes_at:assignment.ends_at};
      const e=createScheduleEditor({item,timezone:'UTC'}),f=sliderFields(e.element),key='end';
      assert.equal(f.slider.max,kind==='class'?'20':'8');assert.deepEqual(e.changedPatch(),{});
      f.slider.value='4';f.slider.listeners.input();
      assert.equal(f.end.value,'2027-04-04');assert.deepEqual(e.changedPatch(),{[key]:'2027-04-04'});
      f.end.value='2027-04-05';f.end.listeners.input();assert.deepEqual(e.changedPatch(),{[key]:'2027-04-05'});
      f.clearStart.onclick();assert.equal(f.start.value,'');assert.equal(f.end.value,'2027-04-05');assert.equal(f.slider.disabled,true);assert.equal(e.validate(),true);
      f.clearEnd.onclick();assert.equal(f.end.value,'');assert.equal(e.validate(),true);assert.deepEqual(e.changedPatch(),{start:null,[key]:null});
      f.start.value='2027-03-10';f.start.listeners.input();assert.equal(f.end.value,'');assert.equal(e.validate(),true);
      f.slider.value='2';f.slider.listeners.input();assert.equal(f.end.value,'2027-03-23');
      f.clearEnd.onclick();assert.equal(f.start.value,'2027-03-10');assert.equal(f.end.value,'');
      e.setDisabled(true);assert.equal(f.clearStart.disabled,true);assert.equal(f.clearEnd.disabled,true);assert.equal(f.slider.disabled,true);
    }
  }finally{globalThis.document=old;}
});
test('slider editor preserves all scheduled ends and stored manual ends',()=>{
  const old=globalThis.document;globalThis.document=mockDocument();
  try{
    for(const kind of ['class','unit','assignment']){
      const item={...assignment,kind,ends_at:assignment.ends_at,end_origin:'schedule'};
      const e=createScheduleEditor({item,timezone:'UTC'}),f=sliderFields(e.element);
      f.start.value='2027-03-09';f.start.listeners.input();assert.equal(f.end.value,'2027-03-21');
      assert.deepEqual(e.changedPatch(),{start:'2027-03-09'});
      f.clearStart.onclick();f.start.value='2027-03-10';f.start.listeners.input();assert.equal(f.end.value,'2027-03-21');
    }
    const manual=createScheduleEditor({item:{...assignment,kind:'unit',ends_at:assignment.closes_at},timezone:'UTC'}),f=sliderFields(manual.element);
    f.start.value='2027-03-09';f.start.listeners.input();assert.equal(f.end.value,'2027-03-18');assert.deepEqual(manual.changedPatch(),{start:'2027-03-09'});
  }finally{globalThis.document=old;}
});


test('class start and end edits remain independent in either order',()=>{
  const old=globalThis.document;globalThis.document=mockDocument();
  try{
    for(const publication_state of ['draft','published']){
      const item={...assignment,kind:'class',publication_state,ends_at:assignment.ends_at,end_origin:'schedule'};
      const e=createScheduleEditor({item,timezone:'UTC'}),f=sliderFields(e.element);
      f.start.value='2027-03-01';f.start.listeners.input();
      assert.equal(f.end.value,'2027-03-21');assert.equal(f.slider.value,'3');
      assert.deepEqual(e.changedPatch(),{start:'2027-03-01'});assert.equal(e.validate(),true);
      f.end.value='2027-04-01';f.end.listeners.input();
      f.start.value='2027-02-22';f.start.listeners.input();
      assert.equal(f.end.value,'2027-04-01');
      assert.deepEqual(e.changedPatch(),{start:'2027-02-22',end:'2027-04-01'});
      f.start.value='2027-04-02';f.start.listeners.input();
      assert.equal(f.end.value,'2027-04-01');assert.equal(e.validate(),false);
      f.slider.value='2';f.slider.listeners.input();
      assert.equal(f.end.value,'2027-04-15');assert.equal(e.validate(),true);
      f.start.value='2027-04-03';f.start.listeners.input();
      assert.equal(f.end.value,'2027-04-15');
      assert.deepEqual(e.changedPatch(),{start:'2027-04-03',end:'2027-04-15'});
    }
  }finally{globalThis.document=old;}
});

test('local midnight works across offsets and daylight-saving transitions',()=>{
  const day='2027-01-11';
  for(const [zone,expected] of [['UTC','2027-01-11T00:00:00.000Z'],['America/New_York','2027-01-11T05:00:00.000Z'],['America/Los_Angeles','2027-01-11T08:00:00.000Z'],['Asia/Kolkata','2027-01-10T18:30:00.000Z'],['Asia/Kathmandu','2027-01-10T18:15:00.000Z'],['Pacific/Kiritimati','2027-01-10T10:00:00.000Z'],['Pacific/Honolulu','2027-01-11T10:00:00.000Z']]){
    const start=scheduleTimestamp(day,zone,false,'17:00');
    assert.equal(new Date(start).toISOString(),expected);
    assert.equal(scheduleDate(start,zone),day);
    assert.equal(scheduleDate(scheduleTimestamp(day,zone,true,'00:00'),zone,true),day);
  }
  const zone='America/New_York';
  assert.equal(scheduleTimestamp('2027-03-15',zone)-scheduleTimestamp('2027-03-14',zone),23*3600000);
  assert.equal(scheduleTimestamp('2027-11-08',zone)-scheduleTimestamp('2027-11-07',zone),25*3600000);
  assert.equal(new Date(scheduleTimestamp('2027-09-05','America/Santiago')).toISOString(),'2027-09-05T04:00:00.000Z');
  assert.throws(()=>scheduleTimestamp('2011-12-30','Pacific/Apia'));
});

test('assignment start clock uses the class timezone, minute precision and shared DST policy',()=>{
  const zone='America/New_York';
  assert.equal(scheduleStartTimestamp('2027-01-11',zone,'09:17'),Date.UTC(2027,0,11,14,17));
  assert.equal(scheduleStartTimestamp('2027-05-21',zone,'09:17'),Date.UTC(2027,4,21,13,17));
  assert.equal(scheduleStartTimestamp('2027-05-21','Asia/Kolkata','09:17'),Date.UTC(2027,4,21,3,47));
  assert.equal(scheduleStartTimestamp('2027-03-14',zone,'02:30'),Date.UTC(2027,2,14,7,30));
  assert.equal(scheduleClockTime(scheduleStartTimestamp('2027-03-14',zone,'02:30'),zone),'03:30');
  assert.equal(scheduleStartTimestamp('2027-11-07',zone,'01:30'),Date.UTC(2027,10,7,5,30));
  assert.equal(scheduleStartTimestamp('2027-01-11',zone),scheduleTimestamp('2027-01-11',zone));
  assert.equal(scheduleClockTime(Date.UTC(2027,0,11,14,17,59,123),zone),'09:17');
  assert.equal(scheduleClockTime(null,zone),'');
  assert.equal(scheduleStartTimestamp('',zone,'09:17'),null);
  assert.throws(()=>scheduleStartTimestamp('2027-01-11',zone,'24:00'));
});
