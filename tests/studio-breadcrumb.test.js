import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {studioReleaseFilter,studioUnits} from '../web/studio-publication.js';
import {createStudioNavigation} from '../web/studio-navigation.js';

const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
const functionSource=(name,next)=>source.slice(source.indexOf(name),source.indexOf(next,source.indexOf(name)));
function element(tag,className='',textContent=''){
  return {tag,className,textContent,children:[],attributes:{},events:{},hidden:false,
    classList:{add(){},remove(){}},append(...items){this.children.push(...items);},
    prepend(item){this.children.unshift(item);},replaceChildren(){this.children=[];},
    setAttribute(name,value){this.attributes[name]=value;},
    addEventListener(name,handler){this.events[name]=handler;}};
}
const emptyUnit=(id='u')=>({id,title:'Unit '+id,assignments:[]});
const course=(units)=>({id:'c',name:'ASL',relationship:'teaching',units});

// Exercise the actual app functions with a small DOM and navigation environment.
function fixture(classes,{tabbed=true,emptyContext=null}={}){
  const nodes=new Map();
  const env={element,studioUnits,URLSearchParams,
    $:id=>{if(!nodes.has(id))nodes.set(id,element('div'));return nodes.get(id);},
    document:{querySelector:()=>null},cloudStorage:true,isLmsTeacher:true,isLmsStudent:false,
    lmsClassTree:{classes},lmsDashboard:null,lmsClassId:'c',studioEmptyContext:emptyContext,
    studioKind:'assignments',unitDiscussionContext:null,selectedUnitLesson:null,
    state:{session:{assignment_id:null,submission_id:null,feedback_id:null},assignments:[],submissions:[]},
    storage:{view:'teaching',loadTeacherClassBlobs:async()=>studioReleaseFilter(env.dashboard)},studioTransition:null,allParticipating:false,teacherFeedbackOpen:false,
    studioTabbed:()=>tabbed,studioScope:()=> 'teacher',studioNavigation:createStudioNavigation(),
    studioLessons:()=>[],lmsAssignmentContext:()=>null,emptyClassesMode:()=>null,
    allLmsClasses:()=>env.lmsClassTree.classes,searchableBreadcrumb:control=>control,
    displayStudioClasses:()=>env.lmsClassTree.classes,studentWorkspaceEnabled:()=>false,
    renderStudentWorkspaceActions(){},
    cacheCurrentTeacherAssignment(){},
    feedbackHandoff:{cancel(){}},render(){},historyReplace:url=>{env.url=url;},
    studioReleaseFilter,
    fetch:async()=>({ok:true,json:async()=>env.dashboard}),
    selectUnitContext:(c,u)=>{env.selection={classId:c.id,unitId:u.id};},
    applyAssignmentSelection:id=>{env.state.session.assignment_id=id;},
    applySubmissionSelection(){},applyUnitLessonSelection(){},rememberStudioSelection(){},
    viewChanged(){},location:{assign:url=>{env.redirect=url;}}};
  runInNewContext([
    functionSource('function studioContext()','function rememberStudioSelection()'),
    functionSource('function studioUrl()','function studioValidate('),
    functionSource('function renderTeacherClassPath()','function openFolderButton()'),
    functionSource('async function refreshLmsNavigation(','async function refreshCloudWorkspace('),
    `this.context=studioContext;this.refresh=refreshLmsNavigation;
     this.navigateStudioContext=(kind,context)=>studioApplySelection(studioResolve(kind,context,false));
     this.switchKind=kind=>studioApplySelection(studioResolve(kind,studioContext()));
     this.draw=()=>{const box=$('video-path');box.replaceChildren();renderTeacherClassPath();return box;};`
  ].join('\n'),env);
  env.controls=()=>Object.fromEntries(env.draw().children.filter(node=>node.tag==='select')
    .map(node=>[node.attributes['aria-label'],node]));
  return env;
}

test('Studio selects a new empty unit on initial load in both tabs',()=>{
  const app=fixture([course([emptyUnit()])]);
  for(const kind of ['assignments','lessons']){
    app.switchKind(kind);
    const controls=app.controls();
    assert.equal(controls.Class.value,'c');
    assert.equal(controls.Unit.value,'u');
    assert.equal(controls.Unit.disabled,false);
    assert.equal(controls[kind==='lessons'?'Lesson':'Assignment'].disabled,true);
    assert.equal(new URL(app.url,'https://example.test').searchParams.get('unit'),'u');
  }
});

test('navigation refresh adopts the first visible unit in a previously empty class',async()=>{
  const app=fixture([course([])],{emptyContext:{classId:'c',unitId:null}});
  assert.equal(app.controls().Unit.disabled,true);
  app.dashboard={classes_teaching:[course([
    {...emptyUnit('hidden'),publication_state:'draft'},emptyUnit('new')])],classes_participating:[],content_lifecycle_active:true};
  await app.refresh();
  assert.equal(app.controls().Unit.value,'new');
  assert.equal(app.studioEmptyContext.unitId,'new');
  assert.equal(new URL(app.url,'https://example.test').searchParams.get('unit'),'new');
  assert.equal(app.state.session.assignment_id,null);
});

test('switching from populated to empty units clears content and preserves the unit across tabs',async()=>{
  const populated={...emptyUnit('populated'),assignments:[{id:'a',title:'Assignment'}]};
  const app=fixture([course([populated,emptyUnit('empty')])]);
  app.state.assignments=[{id:'a'}];
  app.state.session={assignment_id:'a',submission_id:'s',feedback_id:'f'};
  let controls=app.controls();
  controls.Unit.value='empty';await controls.Unit.events.change();
  for(const kind of ['lessons','assignments']){
    app.switchKind(kind);controls=app.controls();
    assert.equal(controls.Unit.value,'empty');
    assert.equal(app.state.session.assignment_id,null);
    assert.equal(app.state.session.submission_id,null);
    assert.equal(app.state.session.feedback_id,null);
  }
  controls.Unit.value='populated';await controls.Unit.events.change();
  assert.equal(app.state.session.assignment_id,'a');
});

test('refresh preserves an explicit unit selection and does not adopt hidden units',async()=>{
  const app=fixture([course([emptyUnit('chosen')])],{emptyContext:{classId:'c',unitId:'chosen'}});
  app.dashboard={classes_teaching:[course([emptyUnit('first'),emptyUnit('chosen')])],classes_participating:[]};
  await app.refresh();
  assert.equal(app.controls().Unit.value,'chosen');
  app.studioEmptyContext={classId:'c',unitId:null};
  app.dashboard.content_lifecycle_active=true;
  app.dashboard.classes_teaching=[course([{...emptyUnit(),publication_state:'draft'}])];
  await app.refresh();
  assert.equal(app.controls().Unit.disabled,true);
  assert.equal(app.context().unitId,null);
});

test('legacy breadcrumb lists and navigates empty units alongside populated units',async()=>{
  const app=fixture([course([emptyUnit(),{...emptyUnit('populated'),assignments:[{id:'a',title:'Assignment'}]}])],{tabbed:false});
  const controls=app.controls();
  assert.equal(controls.Unit.value,'u');
  assert.deepEqual(controls.Unit.children.map(row=>row.value),['u','populated']);
  assert.equal(controls.Assignment,undefined);
  controls.Unit.value='populated';await controls.Unit.events.change();
  assert.equal(app.state.session.assignment_id,'a');
  controls.Unit.value='u';await controls.Unit.events.change();
  assert.deepEqual(app.selection,{classId:'c',unitId:'u'});
  assert.equal(app.state.session.assignment_id,null);
});

test('workspace refresh cannot restore another unit assignment behind the empty breadcrumb',()=>{
  const app=fixture([course([emptyUnit()])]);
  app.switchKind('assignments');
  Object.assign(app,{studioInitialized:false,selectedAsset:null,editCount:0,savedCount:0,saveTimer:null,
    clone:structuredClone,restorePendingLibrary:()=>false,workspaceUnitEntries:()=>({unitLessons:[]}),
    restoreWindowView(){},currentAssignment:()=>null,submission:()=>null,
    submissions:()=>[{id:'other-submission'}],clearTimeout(){},updateFolderPaths(){}});
  runInNewContext(functionSource('function applyWorkspace(data)','function deletedClipUseCount(')+
    '\nthis.applyWorkspace=applyWorkspace;',app);
  app.applyWorkspace({state:{session:{assignment_id:null,submission_id:null,feedback_id:null},
    assignments:[{id:'other-unit-assignment'}],submissions:[{id:'other-submission'}]},assets:[],revision:1});
  assert.equal(app.controls().Unit.value,'u');
  assert.equal(app.state.session.assignment_id,null);
  assert.equal(app.state.session.submission_id,null);
});

test('archived classes remain absent from switching choices while direct archived context is retained',()=>{
  const archived={...course([emptyUnit()]),archived_at:123};
  const app=fixture([archived],{emptyContext:{classId:'c',unitId:'u'}});
  const controls=app.controls();
  assert.equal(controls.Class.disabled,true);
  assert.equal(controls.Unit.value,'u');
  assert.ok(app.draw().children.some(row=>row.textContent==='ASL · Archived'));
});

test('Studio leaves content publication and scheduling administration in Classes',()=>{
  const styles=readFileSync(new URL('../web/lifecycle-ui.css',import.meta.url),'utf8');
  for(const marker of ['syncTeacherLifecycleControls','teacher-content-lifecycle','studio-publication-','content-lifecycle-controls.js']){
    assert.ok(!source.includes(marker),marker);
  }
  assert.doesNotMatch(styles,/teacher-content-lifecycle|studio-publication-/);
  assert.ok(source.includes('storage?.lifecycle?.renderControls('));
  assert.ok(source.includes('syncWrittenReviewPanel();'));
});

test('Studio removes teacher batch student uploads without removing student upload controls',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  for(const marker of ['assignment-inbox','assignment_inbox','updateTeacherUploadVisibility','currentBreadcrumbUploadAssignment','selectedTeacherUploadAssignmentId']){
    assert.ok(!source.includes(marker),marker);
    assert.ok(!html.includes(marker),marker);
  }
  assert.match(html,/id="student-upload"/);
  assert.ok(source.includes("bindClick('student-upload'"));
  assert.ok(source.includes("bindClick('student-record'"));
});
