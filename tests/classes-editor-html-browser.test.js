import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {chromium} from 'playwright';

test('native editor templates preserve roster safeguards, independent form state and assignment settings', {timeout:60000}, async t=>{
  const root=resolve(import.meta.dirname,'..');
  const html=(await readFile(resolve(root,'web/classes.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/'||path==='/library-fixture'){res.setHeader('Content-Type','text/html');return res.end(path==='/'?html:(await readFile(resolve(root,'web/library.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''));}
      const file=resolve(root,path.startsWith('/shared/')?'.'+path:'web'+path);
      if(!file.startsWith(root+sep))throw Error('invalid path');
      res.setHeader('Content-Type',extname(file)==='.js'?'text/javascript':extname(file)==='.css'?'text/css':'application/octet-stream');
      res.end(await readFile(file));
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const defaultExec=chromium.executablePath();
  const executablePath=existsSync(defaultExec)?defaultExec:['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'].find(existsSync);
  const browser=await launchBrowser(chromium, executablePath ? {executablePath} : {});t.after(()=>browser.close());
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
    let openedAccess=0;
    const settings=createClassSettingsSection({timezone:'Asia/Tokyo',deadline_time:'17:00',members:[{id:'s',email:'student@example.test'}]},{onOpenAccess:()=>{openedAccess++;}});
    document.body.append(settings.element);
    const accessSummary=settings.element.querySelector('[data-access-summary]').textContent;
    settings.element.querySelector('[data-manage-access]').click();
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
    const {contentKindIcon,decorateMenuIcons,decorateTeacherContentRow,studentOutlineCells}=await import('/class-browser.js');
    const {cloneHtmlTemplate}=await import('/classes-data/views/controls.js');
    const teacher=cloneHtmlTemplate('hierarchy-content-row-template').firstElementChild;
    const name=cloneHtmlTemplate('hierarchy-teacher-name-template');teacher.querySelector('.content-outline-name').replaceWith(name);
    const lifecycle=cloneHtmlTemplate('hierarchy-lifecycle-template'),date=lifecycle.querySelector('.schedule-date-button'),primary=lifecycle.querySelector('.lifecycle-primary-actions');
    let calls=0;date.onclick=()=>calls++;
    const menu=cloneHtmlTemplate('hierarchy-menu-template');menu.classList.add('publication-status-menu');primary.append(menu);
    const action=cloneHtmlTemplate('hierarchy-menu-action-template');action.textContent='Publish All';action.onclick=()=>calls++;primary.append(action);
    teacher.append(lifecycle);decorateTeacherContentRow(teacher,{title:'Example'},name,()=>calls++);decorateMenuIcons(teacher);decorateMenuIcons(teacher);
    teacher.querySelector('.browser-end-cell button').click();teacher.querySelector('.row-menu-options button').click();
    const student=cloneHtmlTemplate('hierarchy-content-row-template').firstElementChild,studentName=student.querySelector('.content-outline-name');
    studentName.append(contentKindIcon('lesson'));
    const studentActions=cloneHtmlTemplate('hierarchy-actions-template');studentOutlineCells(student,{name:studentName,schedule:cloneHtmlTemplate('hierarchy-student-date-template'),status:cloneHtmlTemplate('hierarchy-published-template'),actions:studentActions});
    const hierarchyChecks={calls,sameDate:teacher.querySelector('.browser-end-cell button')===date,sameStatus:teacher.querySelector('.browser-status-cell details')===menu,singleIcon:action.querySelectorAll('svg').length===1,studentCells:student.children.length,studentIcon:student.querySelector('.content-kind-lesson svg')?.namespaceURI==='http://www.w3.org/2000/svg'};
    const {createClassOrganizer}=await import('/class-organizer-ui.js');
    const {browserSortHeader,renderBrowserRows}=await import('/class-browser.js');
    const organizerHost=document.createElement('section');document.body.append(organizerHost);
    const preferenceSaves=[],jumps=[];
    const operations={getOrganization:async()=>({labels:[],memberships:[],favorites:[],selection:null}),saveSelection:async value=>{preferenceSaves.push(value);}};
    const organizer=createClassOrganizer({host:organizerHost,operations,onChange:()=>{},onError:message=>{throw Error(message);},onJump:year=>jumps.push(year)});
    await organizer.load('teacher','teaching',[]);
    const control=key=>organizerHost.querySelector('[data-organizer-focus="'+key+'"]');
    const teacherDraft=!!control('draft'),originalToolbar=control('draft');
    await organizer.load('teacher','teaching',[]);
    const stableToolbar=control('draft')===originalToolbar;control('inactive').click();
    control('date-range').click();
    const pop=organizerHost.querySelector('.organizer-date-popover'),from=pop.querySelector('[name="from"]'),to=pop.querySelector('[name="to"]'),apply=pop.querySelector('[type="submit"]');
    from.value='2027-02-01';to.value='2027-01-01';to.dispatchEvent(new Event('input'));
    const invalidDisabled=apply.disabled;to.value='2027-03-01';to.dispatchEvent(new Event('input'));apply.click();
    const rangeApplied=!!control('clear-date');control('clear-date').click();
    const sort=browserSortHeader(organizer,'classes');sort.querySelector('[data-sort="name"]').click();
    const sorted=organizer.sortFor('classes').key==='name';
    await organizer.load('student','participating',[]);
    const organizerChecks={teacherDraft,stableToolbar,invalidDisabled,rangeApplied,rangeCleared:!control('clear-date'),sorted,studentDraft:!!control('draft'),studentPublished:control('published').textContent,saved:preferenceSaves.some(value=>value.range==='custom'),jumps};
    organizer.dispose();
    const incrementalHost=document.createElement('div');document.body.append(incrementalHost);
    let builds=0,clicks=0;
    const match=(id,title=id)=>({course:{id,title,units:[]},title:false,units:new Map()});
    const render=match=>{builds++;const card=document.createElement('article'),control=document.createElement('button');card.dataset.id=match.course.id;control.textContent=match.course.title;control.dataset.classFocusKey='class:'+match.course.id;control.onclick=()=>clicks++;card.append(control);return card;};
    const draw=(results,scope='teacher')=>renderBrowserRows(incrementalHost,results,render,{studentOutline:true,scope,signatureFor:m=>JSON.stringify(m.course)});
    draw([match('a'),match('b')]);const cardA=incrementalHost.children[0],cardB=incrementalHost.children[1],focus=cardB.querySelector('button');focus.focus();
    draw([match('a','renamed'),match('b')]);const affectedOnly=incrementalHost.children[0]!==cardA&&incrementalHost.children[1]===cardB,focusKept=document.activeElement===focus;focus.click();
    draw([match('b'),match('a','renamed')]);const reordered=incrementalHost.children[0]===cardB;
    draw([match('b')]);draw([match('b'),match('a','renamed')]);const beforeScope=incrementalHost.children[0];
    draw([match('b'),match('a','renamed')],'other');
    const incrementalChecks={affectedOnly,focusKept,reordered,scopeInvalidated:incrementalHost.children[0]!==beforeScope,builds,clicks};
    let saved=null;
    const dialog=openNodeEditor({kind:'unit',item:{title:'Old'},renameOnly:true,canEdit:()=>true,onDone:value=>{saved=value;}});
    dialog.querySelector('[data-name]').value='New';
    dialog.querySelector('form').requestSubmit();
    await new Promise(r=>setTimeout(r,0));
    return {incrementalChecks,organizerChecks,hierarchyChecks,scheduleChecks,openedAccess,accessSummary,requiresAck,patch,saved,mode:a.getValue().response_mode,other:b.getValue(),unique:radios[0].name!==b.element.querySelector('input[type=radio]').name,libraryExtra:b.element.querySelectorAll('input[type=checkbox],input[type=number]').length};
  });
  assert.deepEqual(result,{incrementalChecks:{affectedOnly:true,focusKept:true,reordered:true,scopeInvalidated:true,builds:6,clicks:1},organizerChecks:{teacherDraft:true,stableToolbar:true,invalidDisabled:true,rangeApplied:true,rangeCleared:true,sorted:true,studentDraft:false,studentPublished:'Active',saved:true,jumps:['all','all']},hierarchyChecks:{calls:2,sameDate:true,sameStatus:true,singleIcon:true,studentCells:4,studentIcon:true},scheduleChecks:{inherited:true,blocked:true,unchanged:true,weekdayCount:7,persistentHeader:true,grace:{grace_days:3},valid:true},openedAccess:1,accessSummary:'1 student enrolled',requiresAck:true,patch:{allow_content_export:true},saved:{name:'New',patch:{title:'New'}},mode:'video',other:'written',unique:true,libraryExtra:0});

  const accessChecks=await page.evaluate(async()=>{
    const {openStudentAccessDialog}=await import('/classes-data/views/student-access-dialog.js');
    const {openNodeEditor}=await import('/classes-data/views/node-editor.js');
    const tick=()=>new Promise(r=>setTimeout(r,0));

    let mode='all';
    const members=[
      {user_id:'s-alex',display_name:'Alex Rivera',email:'alex@example.edu',has_access:true,has_activity:false,started_at:null,submitted_at:null},
      {user_id:'s-bella',display_name:'Bella Chen',email:'bella@example.edu',has_access:true,has_activity:true,started_at:100,submitted_at:200}
    ];
    const mutations=[];
    const assignDialog=openStudentAccessDialog({
      kind:'assignment',
      title:'Fingerspelling 1',
      subtitle:'ASL 101',
      saved:true,
      editable:true,
      published:true,
      memberCount:2,
      loadAccess:async()=>({class_id:'c1',assignment_id:'a1',mode,editable:true,published:true,members:structuredClone(members)}),
      updateAccess:async body=>{
        mutations.push(body);
        if(body.action==='set_mode')mode=body.mode;
        else if(body.action==='remove'){mode='selected';const m=members.find(x=>x.user_id===body.user_id);if(m){m.has_access=false;m.has_activity=false;m.started_at=null;m.submitted_at=null;}}
        else if(body.action==='grant'){const m=members.find(x=>x.user_id===body.user_id);if(m)m.has_access=true;}
        else if(body.action==='remove_all'){mode='selected';for(const m of members){m.has_access=false;m.has_activity=false;m.started_at=null;m.submitted_at=null;}}
        return {class_id:'c1',assignment_id:'a1',mode,editable:true,published:true,members:structuredClone(members)};
      }
    });
    await tick();
    const initialModeChecked=assignDialog.querySelector('[data-mode-radio="all"]').checked;
    assignDialog.querySelector('[data-mode-radio="selected"]').click();
    await tick();
    assignDialog.querySelector('[data-granted-list] [data-student-id="s-bella"] [data-action]').click();
    await tick();
    const confirmModal1=document.querySelector('.student-access-confirm-dialog');
    const warningText=confirmModal1.querySelector('[data-confirm-warning]').textContent;
    confirmModal1.querySelector('[data-confirm-cancel]').click();
    await tick();
    const canceledStayed=assignDialog.querySelectorAll('[data-granted-list] .student-access-row').length===2;

    assignDialog.querySelector('[data-granted-list] [data-student-id="s-bella"] [data-action]').click();
    await tick();
    document.querySelector('.student-access-confirm-dialog [data-confirm-ok]').click();
    await tick();
    const afterRemoveGranted=assignDialog.querySelector('[data-granted-count]').textContent;
    const afterRemoveDenied=assignDialog.querySelector('[data-denied-count]').textContent;

    const deniedSearch=assignDialog.querySelector('[data-denied-search]');
    deniedSearch.value='zzz';deniedSearch.dispatchEvent(new Event('input'));
    const noMatchDenied=assignDialog.querySelector('[data-denied-list]').textContent;
    deniedSearch.value='';deniedSearch.dispatchEvent(new Event('input'));

    assignDialog.querySelector('[data-denied-list] [data-student-id="s-bella"] [data-action]').click();
    await tick();
    const confirmOnGrant=Boolean(document.querySelector('.student-access-confirm-dialog'));
    const afterGrantGranted=assignDialog.querySelector('[data-granted-count]').textContent;

    assignDialog.querySelector('[data-remove-all]').click();
    await tick();
    document.querySelector('.student-access-confirm-dialog [data-confirm-ok]').click();
    await tick();
    const afterRemoveAllDenied=assignDialog.querySelector('[data-denied-count]').textContent;
    assignDialog.querySelector('[data-footer-close]').click();

    let activeClass=[{user_id:'s-alex',display_name:'Alex Rivera',email:'alex@example.edu'}];
    let removedClass=[{user_id:'s-cara',display_name:'Cara Diaz',email:'cara@example.edu'}];
    const classDialog=openStudentAccessDialog({
      kind:'class',
      title:'ASL 101',
      saved:true,
      editable:true,
      published:true,
      memberCount:1,
      loadAccess:async()=>({class_id:'c1',editable:true,published:true,members:structuredClone(activeClass),removed_members:structuredClone(removedClass)}),
      restoreMember:async uid=>{
        const m=removedClass.find(x=>x.user_id===uid);
        removedClass=removedClass.filter(x=>x.user_id!==uid);
        if(m)activeClass=[...activeClass,m];
        return {editable:true,published:true,members:structuredClone(activeClass),removed_members:structuredClone(removedClass)};
      },
      removeMember:async uid=>{
        const m=activeClass.find(x=>x.user_id===uid);
        activeClass=activeClass.filter(x=>x.user_id!==uid);
        if(m)removedClass=[...removedClass,m];
        return {editable:true,published:true,members:structuredClone(activeClass),removed_members:structuredClone(removedClass)};
      },
      copyInvitation:async()=>{}
    });
    await tick();
    classDialog.querySelector('[data-denied-list] [data-student-id="s-cara"] [data-action]').click();
    await tick();
    const restoredCount=classDialog.querySelector('[data-granted-count]').textContent;
    classDialog.querySelector('[data-granted-list] [data-student-id="s-alex"] [data-action]').click();
    await tick();
    document.querySelector('.student-access-confirm-dialog [data-confirm-ok]').click();
    await tick();
    const afterClassRemoveCount=classDialog.querySelector('[data-granted-count]').textContent;
    classDialog.querySelector('[data-footer-close]').click();

    const endedDialog=openStudentAccessDialog({
      kind:'assignment',
      title:'Archived Assign',
      saved:true,
      editable:false,
      memberCount:1,
      loadAccess:async()=>({class_id:'c2',assignment_id:'a2',mode:'selected',editable:false,published:true,members:[{user_id:'s1',display_name:'Alex',email:'alex@example.edu',has_access:true,has_activity:false}]})
    });
    await tick();
    const endedBanner=endedDialog.querySelector('[data-state-banner]').textContent;
    const endedBtnDisabled=endedDialog.querySelector('[data-granted-list] button').disabled&&endedDialog.querySelector('[data-mode-radio="all"]').disabled;
    endedDialog.close();

    let calls=0;
    const unsavedDialog=openStudentAccessDialog({
      kind:'assignment',title:'Draft Assign',saved:false,editable:true,
      loadAccess:async()=>{calls++;return {};}
    });
    await tick();
    const unsavedBanner=unsavedDialog.querySelector('[data-state-banner]').textContent;
    const columnsHidden=unsavedDialog.querySelector('[data-columns]').hidden;
    unsavedDialog.close();

    let nodeCalloutOpened=0;
    const assignEditor=openNodeEditor({
      kind:'assignment',
      item:{id:'a1',type:'assignment',title:'Assign 1',publication_state:'published',starts_at:null,ends_at:null,grace_days:0,closes_at:null,assessment:{type:'submission',response_mode:'choice',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}},
      course:{id:'c1',title:'ASL 101',publication_state:'published',timezone:'UTC',deadline_time:'23:59',starts_at:null,ends_at:null,units:[]},
      unit:{id:'u1',starts_at:null,ends_at:null,items:[]},
      assignmentAccessOptions:{summaryText:()=>'1 of 2 students',onOpenAccess:update=>{nodeCalloutOpened++;update('All 2 students');}},
      canEdit:()=>true,
      onDone:()=>true
    });
    const editorSummaryBefore=assignEditor.querySelector('[data-editor-section="student-access"] [data-access-summary]').textContent;
    assignEditor.querySelector('[data-editor-section="student-access"] [data-manage-access]').click();
    const editorSummaryAfter=assignEditor.querySelector('[data-editor-section="student-access"] [data-access-summary]').textContent;
    assignEditor.close();

    return {
      initialModeChecked,canceledStayed,hasDeleteWarning:warningText.includes('Permanent deletion'),
      afterRemoveGranted,afterRemoveDenied,noMatchDenied,confirmOnGrant,afterGrantGranted,afterRemoveAllDenied,
      mutationActions:mutations.map(m=>m.action),
      restoredCount,afterClassRemoveCount,endedBanner,endedBtnDisabled,unsavedBanner,columnsHidden,calls,
      nodeCalloutOpened,editorSummaryBefore,editorSummaryAfter
    };
  });
  assert.deepEqual(accessChecks,{
    initialModeChecked:true,
    canceledStayed:true,
    hasDeleteWarning:true,
    afterRemoveGranted:'1',
    afterRemoveDenied:'1',
    noMatchDenied:'No matching students without access.',
    confirmOnGrant:false,
    afterGrantGranted:'2',
    afterRemoveAllDenied:'2',
    mutationActions:['set_mode','remove','grant','remove_all'],
    restoredCount:'2',
    afterClassRemoveCount:'1',
    endedBanner:'This class has ended. Student access is read-only.',
    endedBtnDisabled:true,
    unsavedBanner:'Save this class before managing student access.',
    columnsHidden:true,
    calls:0,
    nodeCalloutOpened:1,
    editorSummaryBefore:'1 of 2 students',
    editorSummaryAfter:'All 2 students'
  });

  const organizerRecovery=await page.evaluate(async()=>{
    const {createClassOrganizer}=await import('/class-organizer-ui.js');
    const host=document.createElement('section');document.body.append(host);
    let fail=true,selection=null;
    const organizer=createClassOrganizer({host,onChange:()=>{},onError:()=>{},operations:{
      getOrganization:async()=>({labels:[],memberships:[],favorites:[],selection}),
      saveSelection:async value=>{if(fail)throw Error('offline');selection=value;}
    }});
    const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
    await organizer.load('teacher','teaching',[]);
    organizer.showDraft();await settle();
    const firstRetry=!!host.querySelector('[data-retry-sync]');
    fail=false;host.querySelector('[data-retry-sync]').click();await settle();
    const retryCleared=!host.querySelector('[data-retry-sync]');
    fail=true;organizer.showDraft();await settle();
    const retryRestored=!!host.querySelector('[data-retry-sync]');
    fail=false;host.querySelector('[data-retry-sync]').click();await settle();
    const courses=[2024,2025].map(year=>({id:String(year),publication_state:'published',ends_at:Date.UTC(year,0,1)}));
    await organizer.load('teacher','teaching',courses);
    host.querySelector('[data-organizer-focus="inactive"]').click();await settle();
    host.querySelector('[data-year="2024"]').click();
    await organizer.load('teacher','teaching',courses);
    host.querySelector('[data-year="all"]').click();
    await organizer.load('teacher','teaching',courses);
    const pressed=[...host.querySelectorAll('[data-year][aria-pressed="true"]')].map(node=>node.dataset.year);
    organizer.dispose();host.remove();
    return {firstRetry,retryCleared,retryRestored,pressed};
  });
  assert.deepEqual(organizerRecovery,{firstRetry:true,retryCleared:true,retryRestored:true,pressed:['all']});

  await page.goto('http://127.0.0.1:'+server.address().port+'/library-fixture');
  const libraryChecks=await page.evaluate(async()=>{
    const {createTagPicker,tagPickerElements,bindTagPicker,renderTagPickerControls}=await import('/collection-tags.js');
    const {createUnitLibrary}=await import('/unit-library.js');
    const {cloneHtmlTemplate}=await import('/classes-data/views/controls.js');
    const picker=createTagPicker('test-auto'),inline=createTagPicker('test-inline',{noun:'class',placeholder:'e.g. ASL 101',inline:true}),manual=createTagPicker('test-manual',{popover:'manual'});
    document.body.append(picker,inline,manual);
    const controls=tagPickerElements(inline,'test-inline');
    let draft=['ASL'],saved=null;
    bindTagPicker(controls,{onAdd:()=>{},onCancel:()=>{},onSave:()=>{saved=[...draft];}});
    renderTagPickerControls(controls,{known:['ASL','Practice'],draft,changed:true,onChange:tags=>{draft=tags;}});
    controls.existing.querySelector('[data-tag-value="Practice"]').click();controls.save.click();
    const pickerChecks={auto:picker.getAttribute('popover'),manual:manual.getAttribute('popover'),inline:!inline.hasAttribute('popover')&&inline.getAttribute('role')==='group',label:inline.querySelector('label').htmlFor===controls.input.id,ids:new Set([picker.id,inline.id,manual.id]).size,saved};
    const impact=cloneHtmlTemplate('library-impact-dialog-template'),choice=cloneHtmlTemplate('library-choice-dialog-template');
    document.body.append(impact,choice);impact.showModal();impact.querySelector('[value="confirm"]').click();
    const confirmValue=impact.returnValue;
    const ready=[{id:'l',library_type:'unit',readiness:'ready',title:'Lesson A'},{id:'a',library_type:'assignment',readiness:'ready',title:'Assignment A'},{id:'pending',library_type:'unit',readiness:'pending',title:'Pending'}];
    const units=[{id:'u',revision:1,title:'Unit A',tags:['practice'],items:[{id:'l',title:'Lesson A'}]}];
    const requests=[];
    const request=async(path,options={})=>{if(!options.method)return {entries:path==='/api/teaching-library'?ready:units};requests.push({path,method:options.method,body:JSON.parse(options.body||'null')});return {inserted:1};};
    const unitLibrary=createUnitLibrary({request,notify:()=>{}});
    await unitLibrary.open({});
    const dialog=document.querySelector('.unit-library-dialog');
    const noInsert=!dialog.querySelector('[data-insert]');
    dialog.querySelector('[data-edit]').click();
    const selected=[...dialog.querySelectorAll('.unit-library-child input')].map(input=>input.checked);
    dialog.querySelector('[data-search]').value='not found';dialog.querySelector('[data-search]').dispatchEvent(new Event('input'));
    const noMatches=dialog.querySelector('[data-units]').textContent;
    dialog.close();
    await new Promise(resolve=>setTimeout(resolve,0));
    dialog.querySelector('[data-search]').value='';
    await unitLibrary.open({classId:'c'});
    dialog.querySelector('[data-insert]').click();
    await new Promise(resolve=>setTimeout(resolve,0));
    return {pickerChecks,confirmValue,defaultReuse:choice.querySelector('input:checked').value,noInsert,selected,noMatches,requests};
  });
  assert.deepEqual(libraryChecks,{pickerChecks:{auto:'auto',manual:'manual',inline:true,label:true,ids:3,saved:['ASL','Practice']},confirmValue:'confirm',defaultReuse:'link',noInsert:true,selected:[true,false],noMatches:'No Units match. Create one below.',requests:[{path:'/api/unit-library/u/insert',method:'POST',body:{class_id:'c'}}]});
});
