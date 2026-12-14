import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {chromium} from 'playwright';

test('native editor templates preserve roster safeguards, independent form state and assignment settings', {timeout:60000}, async t=>{
  const root=resolve(import.meta.dirname,'..');
  const html=(await readFile(resolve(root,'web/classes.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/'){res.setHeader('Content-Type','text/html');return res.end(html);}
      const file=resolve(root,path.startsWith('/shared/')?'.'+path:'web'+path);
      if(!file.startsWith(root+sep))throw Error('invalid path');
      res.setHeader('Content-Type',extname(file)==='.js'?'text/javascript':extname(file)==='.css'?'text/css':'application/octet-stream');
      res.end(await readFile(file));
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
  const result=await page.evaluate(async()=>{
    const {createAssessmentEditor}=await import('/classes-data/assessment-editor.js');
    const {createClassSettingsSection}=await import('/classes-data/views/class-settings-section.js');
    const {openNodeEditor}=await import('/classes-data/views/node-editor.js');
    const {defaultAssessment}=await import('/shared/classes-data/instructional-content.js');
    const {createScheduleSection}=await import('/classes-data/views/schedule-section.js');
    const {scheduleTimestamp}=await import('/schedule-dates.js');
    const a=createAssessmentEditor({assessment:defaultAssessment()});
    const b=createAssessmentEditor({expected_response_format:'written'},{libraryMode:true});
    document.body.append(a.element,b.element);
    const radios=[...a.element.querySelectorAll('input[type=radio]')];
    radios[0].checked=true;radios[0].onchange();
    const settings=createClassSettingsSection({timezone:'Asia/Tokyo',deadline_time:'17:00',members:[{id:'s',email:'student@example.test'}]});
    document.body.append(settings.element);
    const row=settings.element.querySelector('.class-settings-member button');row.click();
    const removed=settings.selectedRemovalIds();row.click();
    const undo=settings.selectedRemovalIds();
    settings.element.querySelector('[data-content-export]').click();
    let requiresAck=false;try{settings.changedPatch();}catch{requiresAck=true;}
    settings.element.querySelector('[data-export-ack]').click();
    const patch=settings.changedPatch();
    const zone='America/New_York',start=scheduleTimestamp('2027-03-08',zone),end=scheduleTimestamp('2027-03-21',zone,true,'17:00');
    const assignment={id:'a',type:'assignment',starts_at:null,ends_at:null,grace_days:2};
    const unit={id:'u',starts_at:start,ends_at:end,items:[assignment]};
    const course={id:'c',timezone:zone,deadline_time:'17:00',starts_at:start,ends_at:end,units:[unit]};
    const schedule=createScheduleSection('assignment',assignment,course,{unit});
    document.body.append(schedule.element,schedule.assignmentDeadline.element);
    const triggers=schedule.element.querySelectorAll('.schedule-calendar-trigger');
    const inherited=[...triggers].every(b=>b.textContent.includes('Same as unit'));
    triggers[0].click();
    const calendar=schedule.element.querySelector('.schedule-calendar'),header=calendar.querySelector('.schedule-calendar-header');
    const blocked=calendar.querySelector('.schedule-calendar-day[aria-disabled="true"]');
    const unchangedBefore=JSON.stringify(schedule.changedPatch());
    blocked?.click();
    const unchangedAfter=JSON.stringify(schedule.changedPatch());
    const weekdayCount=calendar.querySelectorAll('.schedule-calendar-weekday').length;
    const persistentHeader=header===calendar.querySelector('.schedule-calendar-header');
    calendar.querySelector('.schedule-calendar-done').click();
    const grace=schedule.assignmentDeadline.element.querySelector('input');grace.value='3';grace.dispatchEvent(new Event('input'));
    const scheduleChecks={inherited,blocked:!!blocked,unchanged:unchangedBefore===unchangedAfter&&unchangedAfter==='{}',weekdayCount,persistentHeader,grace:schedule.assignmentDeadline.changedPatch(),valid:schedule.valid()};
    let saved=null;
    const dialog=openNodeEditor({kind:'unit',item:{title:'Old'},renameOnly:true,canEdit:()=>true,onDone:value=>{saved=value;}});
    dialog.querySelector('[data-name]').value='New';
    dialog.querySelector('form').requestSubmit();
    await new Promise(r=>setTimeout(r,0));
    return {scheduleChecks,removed,undo,requiresAck,patch,saved,mode:a.getValue().response_mode,other:b.getValue(),unique:radios[0].name!==b.element.querySelector('input[type=radio]').name,libraryExtra:b.element.querySelectorAll('input[type=checkbox],input[type=number]').length};
  });
  assert.deepEqual(result,{scheduleChecks:{inherited:true,blocked:true,unchanged:true,weekdayCount:7,persistentHeader:true,grace:{grace_days:3},valid:true},removed:['s'],undo:[],requiresAck:true,patch:{allow_content_export:true},saved:{name:'New',patch:{title:'New'},removeMemberIds:[]},mode:'video',other:'written',unique:true,libraryExtra:0});
});
