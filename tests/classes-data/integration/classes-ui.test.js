import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {classesScheduleFields,classesScheduleRange,classesOutlineSchedule} from '../../../web/schedule-summary.js';
import {browserScheduleCell,browserStudentsCell} from '../../../web/class-browser.js';
import {scheduleDate} from '../../../web/schedule-dates.js';
import {sortBrowserItems,classFilterStatus,organizedClasses,teacherGraceWarnings,teacherClassBoundary} from '../../../web/class-organization.js';
import {applyCommand,renderWorkspace} from '../../../web/classes-data/render-model.js';
const html=readFileSync(new URL('../../../web/classes.html',import.meta.url),'utf8');
const entry=readFileSync(new URL('../../../web/classes-data/preview.js',import.meta.url),'utf8');
test('Classes loads shared Classes presentation without legacy portal bootstrap',()=>{
  for(const file of ['cloud-portal.css','classes-workspace.css','teaching-library.css','lifecycle-ui.css','media-sync.css','video-interface.css','student-workspace.css'])assert.ok(html.includes(file));
  assert.match(html,/class="cloud-portal cloud-classes-mode classes-preview"/);
  assert.match(html,/id="class-organizer"/);
  assert.match(html,/id="teaching-classes"/);
  assert.doesNotMatch(html,/src="[^"]*cloud-portal\.js/);
  assert.match(entry,/createClassOrganizer/);
  assert.match(entry,/renderBrowserRows/);
  assert.match(entry,/openInstructionalNodeDialog/);
  const actions=readFileSync(new URL('../../../web/classes-data/instructional-actions.js',import.meta.url),'utf8');
  assert.match(actions,/openNodeEditor/);
  const scheduleView=readFileSync(new URL('../../../web/classes-data/views/schedule-section.js',import.meta.url),'utf8');
  assert.match(scheduleView,/createSliderPeriod/);
});
test('Experimental entry only uses the binary transport and adapter for writes',()=>{
  assert.doesNotMatch(entry,/\bfetch\s*\(/);
  assert.match(entry,/await adapter\.edit\(value\)/);
  assert.match(entry,/adapter\.save\(\)/);
  assert.match(entry,/writes=status\.writes_available===true/);
});

test('Classes activates the shared Classes CSS scope and control hooks',()=>{
  const styles=s=>[...s.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m=>m[1].replace(/^\.\//,'/'));
  const loaded=styles(html);
  assert.ok(loaded.includes('/lms.css'));
  assert.ok(loaded.some(p=>p.startsWith('/classes-workspace.css')));
  assert.ok(loaded.includes('/classes.css'));
  assert.match(html,/<body class="[^"]*\bcloud-classes-mode\b/);
  assert.match(entry,/browser-status-target/);
  assert.match(entry,/dataset\.publicationState/);
  assert.match(html,/class="chevron" aria-hidden="true"/);
  const css=readFileSync(new URL('../../../web/classes.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/\.classes-toolbar\s*\{/);
});

test('Classes retains the rename pencil on expanded rows and restores controls after a server action',()=>{
  const css=readFileSync(new URL('../../../web/classes.css',import.meta.url),'utf8');
  const hierarchyUi=readFileSync(new URL('../../../web/classes-data/hierarchy-ui.js',import.meta.url),'utf8');
  assert.match(css,/body\.cloud-classes-mode\.classes-preview \.browser-expanded-row \.rename-trigger\{display:inline-flex/);
  assert.match(entry,/finally\{busy=false;savingWorkspace=false;renderControls\(\);renderRows\(\);\}/);
  assert.match(entry,/writes&&latest\?\.editable&&!busy/);
  assert.match(html,/class="rename-trigger" data-rename/);
  assert.match(hierarchyUi,/btn\.disabled=!enabled/);
  assert.match(html,/id="save"[^>]*\bhidden\b/);
  assert.match(html,/id="discard-reload"[^>]*\bhidden\b/);
  assert.match(entry,/const showSave=editableNow&&\(offline\|\|latest\.saveableCount>0\)/);
  assert.match(entry,/const showDiscard=editableNow&&\(offline\|\|latest\.canDiscard\)/);
  assert.match(entry,/adapter\.save\(c\.id\)/);
});

test('Classes outer schedule labels use the published start immediately, including expanded branches',()=>{
  const timezone='America/New_York',now=Date.UTC(2026,11,5,2,11,42,123);
  const common={publication_state:'draft',starts_at:null,ends_at:null};
  const workspace={classes:[{...common,id:'c',title:'Class',timezone,units:[{...common,id:'u',title:'Unit',items:[{...common,id:'l',type:'lesson',title:'Lesson'},{...common,id:'a',type:'assignment',title:'Assignment'}]}]}]};
  for(const [kind,id] of [['class','c'],['unit','u'],['lesson','l'],['assignment','a']]){
    const next=applyCommand(workspace,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now}).workspace;
    const c=renderWorkspace(next).classes_teaching[0],u=c.units[0];
    const row=kind==='class'?c:kind==='unit'?u:u.content_items.find(i=>i.id===id);
    assert.equal(classesScheduleRange(kind,row,timezone,'en-US'),'Dec 4, 2026 to '+(kind==='class'?'Jun 4, 2027':kind==='assignment'?'No due date':'No end date'));
    assert.equal(row.starts_at,now);
    const fields=classesScheduleFields(kind,row,c);
    assert.equal(fields.start,now);
    assert.equal(fields.timezone,timezone);
    assert.equal(scheduleDate(fields.start,fields.timezone),'2026-12-04');
    assert.equal(fields.endKey,'ends_at');
    assert.equal(fields.endLabel,kind==='assignment'?'Due date':'End date');
    assert.equal(classesScheduleRange(kind,{...row,starts_at:null,ends_at:null},timezone,'en-US'),'Set dates');
    const dated=applyCommand(workspace,{type:'patch',target_id:id,fields:{starts_at:now+86400000,...(kind==='class'?{ends_at:now+86400000*10}:{})}}).workspace;
    const published=applyCommand(dated,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now}).workspace;
    const pc=renderWorkspace(published).classes_teaching[0],pu=pc.units[0];
    const scheduled=kind==='class'?pc:kind==='unit'?pu:pu.content_items.find(i=>i.id===id);
    assert.equal(scheduled.starts_at,now+86400000);
    assert.match(classesScheduleRange(kind,scheduled,timezone,'en-US'),/^Dec 5, 2026 to /);
    const republished=applyCommand(applyCommand(next,{type:'lifecycle',target_id:id,operation:'draft'}).workspace,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now+86400000}).workspace;
    const rc=renderWorkspace(republished).classes_teaching[0],ru=rc.units[0];
    const repeated=kind==='class'?rc:kind==='unit'?ru:ru.content_items.find(i=>i.id===id);
    assert.equal(repeated.starts_at,now);
    assert.equal(classesScheduleRange(kind,repeated,timezone,'en-US'),classesScheduleRange(kind,row,timezone,'en-US'));
  }
  for(const target_id of ['c','u']){
    const published=applyCommand(workspace,{type:'lifecycle',target_id,operation:'publish_all'},{now:()=>now}).workspace;
    const c=renderWorkspace(published).classes_teaching[0],u=c.units[0];
    const affected=target_id==='c'?[c,u,...u.content_items]:[u,...u.content_items];
    assert.ok(affected.every(node=>node.starts_at===now));
    if(target_id==='u')assert.equal(c.starts_at,now);
  }
  const end=Date.UTC(2026,11,12,5);
  assert.equal(classesScheduleRange('unit',{starts_at:now,ends_at:end},timezone,'en-US'),'Dec 4, 2026 to Dec 11, 2026');
  assert.equal(classesScheduleRange('assignment',{starts_at:now,ends_at:end,closes_at:end+86400000},timezone,'en-US'),'Dec 4, 2026 to Dec 11, 2026 (due)');
  assert.match(entry,/renderBrowserRows\([^\n]+preserveScheduleLabels:true/);
  const browser=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');
  assert.match(browser,/preserveScheduleLabels\?lifecycle\?\.querySelector\('\.schedule-date-button'\)/);
  assert.match(browser,/browserScheduleCell\(date\)/);
  assert.match(browser,/browserScheduleCell\(preserveScheduleLabels&&!student\?period:null\)/);
  assert.equal([...entry.matchAll(/classesOutlineSchedule\(/g)].length,1,'one schedule formatter call for every node');
  const scheduleView=readFileSync(new URL('../../../web/classes-data/views/schedule-section.js',import.meta.url),'utf8');
  assert.match(scheduleView,/schedule=classesScheduleFields\(kind,item,course\)/);
  const css=readFileSync(new URL('../../../web/classes.css',import.meta.url),'utf8');
  assert.match(css,/\.classes-preview \.browser-expanded-row>\.browser-end-cell\{display:block\}/);
});

test('shared schedule cell preserves the original clickable control and label',()=>{
  const previous=globalThis.document;
  try{
    globalThis.document={getElementById:id=>{
      assert.equal(id,'hierarchy-end-cell-template');
      return {content:{firstElementChild:{cloneNode:()=>({className:'browser-end-cell',children:[],append(node){this.children.push(node);}})}}};
    }};
    for(const kind of ['class','unit','lesson','assignment']){
      const date={textContent:classesScheduleRange(kind,{starts_at:Date.UTC(2026,11,5)},'UTC','en-US'),disabled:false,onclick:()=>kind};
      const cell=browserScheduleCell(date);
      assert.equal(cell.className,'browser-end-cell');
      assert.equal(cell.children.length,1);
      assert.equal(cell.children[0],date);
      assert.equal(cell.children[0].onclick(),kind);
    }
  }finally{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}
});

test('Classes names edit while only the dedicated chevrons toggle branch expansion',()=>{
  const hierarchyUi=readFileSync(new URL('../../../web/classes-data/hierarchy-ui.js',import.meta.url),'utf8');
  const tree=readFileSync(new URL('../../../web/classes-data/instructional-tree.js',import.meta.url),'utf8');
  const names=hierarchyUi.slice(hierarchyUi.indexOf('function configureNameTitle('),hierarchyUi.indexOf('export function createLinkedSourceBadge('));
  const branches=entry.slice(entry.indexOf('function branchRow('),entry.indexOf('function contentRow('));
  assert.match(names,/title\.textContent=titleText;\s*title\.onclick=onOpen;/);
  assert.doesNotMatch(names,/aria-expanded/);
  assert.match(tree,/configureBranchExpander\(row\.querySelector\('\.accordion-toggle'\)/);
  assert.match(tree,/expander\.onclick=onToggle;/);
  assert.match(tree,/createNodeNameControl\(\{[\s\S]*?branch:true/);
  assert.match(tree,/if\(panelId\)contents\.id=panelId;/);
  assert.match(branches,/const open=\(\)=>\{if\(enabled\)editDialog\(\{kind,item,course\}\);\}/);
  assert.match(branches,/renderHierarchyBranchRow\(\{/);
  assert.match(branches,/onToggle:toggle,/);
  assert.match(branches,/onOpen:open,/);
  assert.match(branches,/Expand to show /);
  assert.match(branches,/Collapse to hide /);
  assert.match(branches,/kind==='class'\?'units':'lessons and assignments'/);
  assert.match(entry,/panelId:'unit-panel-'\+u\.id/);
  const browser=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');
  assert.match(browser,/expander\?\.getAttribute\('aria-expanded'\)\?\?title\?\.getAttribute\('aria-expanded'\)/);
});

test('Classes renders a single top-level sort header and applies that sort to expanded children',()=>{
  const headers=[...entry.matchAll(/browserSortHeader\([^)]*\)/g)].map(m=>m[0]);
  assert.deepEqual(headers,["browserSortHeader(organizer,'classes')"]);
  assert.match(entry,/const activeSort=organizer\.sortFor\('classes'\)/);
  assert.match(entry,/sortBrowserItems\(c\.units,activeSort,'units'\)/);
  assert.match(entry,/sortBrowserItems\(u\.content_items,activeSort,'content'\)/);
  assert.doesNotMatch(entry,/organizer\.sortItems\(/);

  const rendered=renderWorkspace({
    classes:[
      {id:'c2',title:'Zulu Class',publication_state:'published',ends_at:Date.UTC(2026,11,20),units:[
        {id:'u2',title:'Unit B',publication_state:'published',ends_at:Date.UTC(2026,11,15),items:[
          {id:'l1',type:'lesson',title:'Lesson B',publication_state:'published',ends_at:Date.UTC(2026,11,12)},
          {id:'a1',type:'assignment',title:'Assignment A',publication_state:'draft',ends_at:Date.UTC(2026,11,10)},
          {id:'l2',type:'lesson',title:'Lesson C',publication_state:'draft',ends_at:null},
        ]},
        {id:'u1',title:'Unit A',publication_state:'draft',ends_at:Date.UTC(2026,11,5),items:[]},
      ]},
      {id:'c1',title:'Alpha Class',publication_state:'draft',ends_at:Date.UTC(2026,11,10),units:[]},
    ]
  });
  const classes=rendered.classes_teaching,units=classes[0].units,items=units[0].content_items;

  // Date ascending: all node types use ends_at, undated last.
  const dateAsc={key:'date',direction:'asc'};
  assert.deepEqual(sortBrowserItems(classes,dateAsc,'classes').map(x=>x.id),['c1','c2']);
  assert.deepEqual(sortBrowserItems(units,dateAsc,'units').map(x=>x.id),['u1','u2']);
  assert.deepEqual(sortBrowserItems(items,dateAsc,'content').map(x=>x.id),['a1','l1','l2']);

  // Date descending: undated still last.
  const dateDesc={key:'date',direction:'desc'};
  assert.deepEqual(sortBrowserItems(classes,dateDesc,'classes').map(x=>x.id),['c2','c1']);
  assert.deepEqual(sortBrowserItems(units,dateDesc,'units').map(x=>x.id),['u2','u1']);
  assert.deepEqual(sortBrowserItems(items,dateDesc,'content').map(x=>x.id),['l1','a1','l2']);

  // Status ascending (draft first) and descending (published first).
  const statusAsc={key:'status',direction:'asc'};
  assert.deepEqual(sortBrowserItems(classes,statusAsc,'classes').map(x=>x.id),['c1','c2']);
  assert.deepEqual(sortBrowserItems(units,statusAsc,'units').map(x=>x.id),['u1','u2']);
  assert.deepEqual(sortBrowserItems(items,statusAsc,'content').map(x=>x.id),['a1','l2','l1']);

  const statusDesc={key:'status',direction:'desc'};
  assert.deepEqual(sortBrowserItems(classes,statusDesc,'classes').map(x=>x.id),['c2','c1']);
  assert.deepEqual(sortBrowserItems(units,statusDesc,'units').map(x=>x.id),['u2','u1']);
  assert.deepEqual(sortBrowserItems(items,statusDesc,'content').map(x=>x.id),['l1','a1','l2']);

  // Default preserves original sibling order.
  const def={key:'default',direction:'asc'};
  assert.deepEqual(sortBrowserItems(units,def,'units').map(x=>x.id),['u2','u1']);
  assert.deepEqual(sortBrowserItems(items,def,'content').map(x=>x.id),['l1','a1','l2']);
});

test('Classes exposes Copy invitation link without hardcoding worker origin and opens Option 3 Student access panel',()=>{
  assert.match(entry,/\['Student access',\(\)=>openClassAccess\(item\),busy\]/);
  assert.match(entry,/\['Copy invitation link',\(\)=>copyClassInvitation\(item\),Boolean\(inviteReason\),inviteReason\]/);
  assert.match(entry,/new URL\(invitation\.path,location\.origin\)\.href/);
  assert.match(entry,/course\?\.publication_state!=='published'/);
  assert.match(entry,/cs\.status!=='clean'/);
  assert.match(entry,/Publish this class to enable student invitations\./);
  assert.doesNotMatch(entry,/workers\.dev/);
  assert.match(entry,/const count=cs\?\.memberCount\?\?item\.members\?\.length\?\?0/);
  assert.match(entry,/Manage student access for /);
  assert.match(entry,/openStudentAccessDialog/);
  const accessView=readFileSync(new URL('../../../web/classes-data/views/student-access-dialog.js',import.meta.url),'utf8');
  assert.match(accessView,/Grant →/);
  assert.match(accessView,/← Remove/);
  const settingsView=readFileSync(new URL('../../../web/classes-data/views/class-settings-section.js',import.meta.url),'utf8');
  assert.doesNotMatch(settingsView,/not connected to this isolated workspace/i);
  assert.match(settingsView,/data-manage-access/);
  const settingsHtml=readFileSync(new URL('../../../web/templates/class-settings.html',import.meta.url),'utf8');
  assert.match(settingsHtml,/Manage student access…/);
  assert.match(settingsHtml,/Student access[\s\S]*Manage student access…[\s\S]*Content downloads[\s\S]*Student video retention/);
});

test('Classes enables Delete class for inactive classes while keeping edits and child deletions read-only',()=>{
  const now=Date.UTC(2026,11,6);
  const pastClass={
    id:'c-past',
    title:'Past Class',
    publication_state:'published',
    starts_at:Date.UTC(2026,8,1),
    ends_at:Date.UTC(2026,10,1),
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:Date.UTC(2026,8,1),ends_at:Date.UTC(2026,10,1),items:[]}]
  };
  const workspace={classes:[pastClass]};
  assert.throws(()=>applyCommand(workspace,{type:'rename',target_id:'c-past',title:'Edited'},{now:()=>now}),{code:'READ_ONLY'});
  assert.throws(()=>applyCommand(workspace,{type:'delete',target_id:'u1'},{now:()=>now}),{code:'READ_ONLY'});
  const deleted=applyCommand(workspace,{type:'delete',target_id:'c-past'},{now:()=>now}).workspace;
  assert.deepEqual(deleted.classes,[]);

  const actions=readFileSync(new URL('../../../web/classes-data/instructional-actions.js',import.meta.url),'utf8');
  assert.match(entry,/function options\(kind,item,enabled,canCopy=enabled,cs=null,canDelete=enabled,course=null\)/);
  assert.match(entry,/deleteNodeChoice\(\{kind,title:item\.title,disabled:!canDelete,/);
  assert.match(actions,/export function deleteNodeChoice\([\s\S]*?'Delete '\+kind[\s\S]*?Boolean\(disabled\|\|locked\)/);
  assert.match(entry,/const canDeleteClass=canEdit\(\)&&!blocked&&!c\.archived_at;/);
  assert.match(entry,/branchRow\('class',c,c,expanded,toggle,enabled,canEdit\(\),cs,canDeleteClass,warnings\.length\)/);
});

test('Classes uses the shared Classes header with account menu and omits obsolete public workspace banner',()=>{
  assert.match(html,/name="classes-user" content=""/);
  assert.match(html,/id="account-actions" class="account-actions" aria-label="Account"/);
  assert.match(html,/id="account-menu-host"/);
  assert.match(html,/id="classes-back"[^>]*href="\/studio"/);
  assert.match(html,/href="\/slide-recorder\/"/);
  assert.match(html,/href="\/library\?type=lesson"/);
  assert.doesNotMatch(html,/Public shared test workspace/);
  assert.match(entry,/mountAccountMenu/);
  assert.match(entry,/location\.assign\('\/login\?next='\+encodeURIComponent\('\/classes'\+location\.search\)\)/);
});

test('Classes provides Edit in Studio for lessons and assignments and delegates prompt/video/quiz authoring to Studio',()=>{
  const nodeEditor=readFileSync(new URL('../../../web/classes-data/views/node-editor.js',import.meta.url),'utf8');
  const assessment=readFileSync(new URL('../../../web/classes-data/assessment-editor.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../../../web/classes.css',import.meta.url),'utf8');
  const app=readFileSync(new URL('../../../web/app.js',import.meta.url),'utf8');
  const discussion=readFileSync(new URL('../../../web/unit-discussion.js',import.meta.url),'utf8');
  const studioHtml=readFileSync(new URL('../../../web/index.html',import.meta.url),'utf8');
  const studioTemplate=studioHtml.match(/<template id="studio-discussion-template">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(studioTemplate,'Studio discussion template exists');
  assert.match(entry,/launchClassesAuthoringSource/);
  assert.match(entry,/mountAuthoring/);
  assert.match(entry,/!isLinkedLibraryItem\(item\)/);
  assert.match(entry,/onEditInStudio/);
  assert.match(nodeEditor,/!isLinkedLibraryItem\(item\)/);
  assert.match(nodeEditor,/\[data-edit-studio\]/);
  assert.match(html,/data-edit-studio>Edit in Studio/);
  assert.doesNotMatch(nodeEditor,/instructional-editor/);
  assert.doesNotMatch(assessment,/quizQuestionEditor|classes-type-switch/);
  assert.doesNotMatch(css,/classes-instructional-editor|classes-rich-text|classes-type-switch/);
  assert.doesNotMatch(discussion,/Edit prompt|data-prompt-editor|Instructions \/ text|unit-prompt-editor/);
  assert.doesNotMatch(discussion,/Previous \$\{unitKindLabel\}|Next \$\{unitKindLabel\}/);
  assert.doesNotMatch(discussion,/data-stage-banner|Back to prompt|'s note/);
  assert.doesNotMatch(discussion,/data-edit-title-btn|data-title-editor|data-toggle-item-publish/);
  assert.match(studioTemplate,/data-open-composer/);
  assert.match(discussion,/data-open-composer/);
  assert.doesNotMatch(discussion,/data-quick-record|quickRecordBtn/);
  assert.doesNotMatch(studioTemplate,/data-quick-record|data-stage-banner|data-edit-title-btn|data-title-editor|data-toggle-item-publish/);
  assert.match(studioTemplate,/data-record-feedback/);
  assert.match(discussion,/data-record-feedback/);
  assert.match(studioTemplate,/data-upload-feedback/);
  assert.match(discussion,/data-upload-feedback/);
  assert.match(studioTemplate,/class="unit-stage-composer"/);
  assert.match(discussion,/cloneTemplate\(\x27studio-discussion-template\x27\)/);
  assert.match(discussion,/createVideoThumbnailTile/);
  assert.ok(
    studioTemplate.includes('data-quick-bar') && studioTemplate.includes('data-comments') &&
    studioTemplate.indexOf('data-quick-bar') < studioTemplate.indexOf('data-comments'),
    'Right-panel Add comment/instructions action should appear above the comments list'
  );
  assert.match(app,/!context\.assignment\?\.class_blobs&&!studioDraftTarget/);
});

test('Classes lock-safe delete preserves locked assignments and ancestors, replace closes predecessor and creates draft v2, and UI warns on unpublish',()=>{
  const now=Date.UTC(2026,11,8,12,0);
  const workspace={
    classes:[{
      id:'c1',title:'ASL 101',publication_state:'published',starts_at:now-10_000,ends_at:null,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,revision:1,
      units:[
        {
          id:'u1',title:'Unit 1',publication_state:'published',starts_at:now-10_000,ends_at:null,
          items:[
            {id:'a-locked',type:'assignment',title:'Locked Assign',publication_state:'published',starts_at:now-10_000,ends_at:null,description:'Original',asset_id:null,group_id:'a-locked',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,submission_student_ids:['s1','s2','s3'],assessment:{type:'submission',response_mode:'choice',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}},
            {id:'a-open',type:'assignment',title:'Unlocked Assign',publication_state:'published',starts_at:now-10_000,ends_at:null,description:'Open',asset_id:null,group_id:'a-open',version:1,predecessor_id:null,grace_days:0,closes_at:null,close_origin:null,submission_student_ids:[],assessment:{type:'submission',response_mode:'choice',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}},
            {id:'l1',type:'lesson',title:'Lesson 1',publication_state:'published',starts_at:now-10_000,ends_at:null,description:'Read',asset_id:null}
          ]
        },
        {
          id:'u-empty',title:'Unit 2',publication_state:'published',starts_at:now-10_000,ends_at:null,
          items:[{id:'l2',type:'lesson',title:'Lesson 2',publication_state:'published',starts_at:now-10_000,ends_at:null,description:'Read 2',asset_id:null}]
        }
      ]
    }]
  };
  const lockedIds=new Set(['a-locked']);

  assert.throws(()=>applyCommand(workspace,{type:'delete',target_id:'a-locked'},{now:()=>now,lockedIds}),{code:'ASSIGNMENT_LOCKED'});

  const afterUnitDelete=applyCommand(workspace,{type:'delete',target_id:'u1'},{now:()=>now,lockedIds}).workspace;
  assert.deepEqual(afterUnitDelete.classes[0].units[0].items.map(i=>i.id),['a-locked']);

  const afterClassDelete=applyCommand(workspace,{type:'delete',target_id:'c1'},{now:()=>now,lockedIds}).workspace;
  assert.equal(afterClassDelete.classes.length,1);
  assert.deepEqual(afterClassDelete.classes[0].units.map(u=>u.id),['u1']);
  assert.deepEqual(afterClassDelete.classes[0].units[0].items.map(i=>i.id),['a-locked']);

  const afterReplace=applyCommand(workspace,{
    type:'replace',
    target_id:'a-locked',
    new_id:'a-locked-v2',
    fields:{assessment:{type:'submission',response_mode:'video',continuous_recording:true,timed_recording:false,time_limit_seconds:null,max_attempts:2}}
  },{now:()=>now,lockedIds}).workspace;
  const items=afterReplace.classes[0].units[0].items;
  assert.equal(items[0].id,'a-locked');
  assert.equal(items[0].closes_at,now);
  assert.equal(items[0].close_origin,'manual_close');
  assert.equal(items[1].id,'a-locked-v2');
  assert.equal(items[1].publication_state,'draft');
  assert.equal(items[1].group_id,'a-locked');
  assert.equal(items[1].version,2);
  assert.equal(items[1].predecessor_id,'a-locked');
  assert.equal('submission_student_ids' in items[1],false);
  assert.equal(items[1].assessment.continuous_recording,true);

  const nodeEditor=readFileSync(new URL('../../../web/classes-data/views/node-editor.js',import.meta.url),'utf8');
  assert.match(html,/class="classes-activity-meta"/);
  assert.match(entry,/hierarchy-activity-template/);
  assert.match(entry,/confirmUnpublishIfLocked/);
  assert.match(entry,/type:'replace'/);
  assert.match(nodeEditor,/classes-lock-banner/);
});




test('Classes organizers use direct operations, without emulated legacy API endpoints',()=>{
  const organizer=readFileSync(new URL('../../../web/class-organizer-ui.js',import.meta.url),'utf8');
  const student=readFileSync(new URL('../../../web/classes-data/student-classes-view.js',import.meta.url),'utf8');
  const browser=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');
  for(const source of [organizer,entry,student]){
    assert.doesNotMatch(source,/\/api\/class-labels|\/api\/class-organizer-preferences|organizerRequest|studentOrganizerRequest/);
    for(const operation of ['getOrganization','saveSelection','setTags','setFavorite'])assert.ok(source.includes(operation),operation);
  }
  assert.doesNotMatch(browser,/createStudentClassBrowser|openInactiveClassDialog/);
});

test('Student Classes uses explicit outline cells instead of teacher formatting',()=>{
  const student=readFileSync(new URL('../../../web/classes-data/student-classes-view.js',import.meta.url),'utf8');
  const browser=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../../../web/classes-workspace.css',import.meta.url),'utf8');
  assert.match(student,/renderBrowserRows\(host,results,renderClassCard,\{studentOutline:true,scope:accountId,signatureFor,/);
  assert.match(browser,/if\(!studentOutline\)decorateBrowserBranch/);
  assert.equal([...student.matchAll(/studentOutlineCells\(row,\{/g)].length,3);
  assert.match(student,/status:pill,actions/);
  assert.match(css,/--student-outline-columns:minmax\(0,1fr\)/);
  assert.match(css,/classes-student-outline>\.browser-name-cell\{\s*grid-column:1;grid-row:1/);
  assert.match(css,/classes-student-outline>\.hierarchy-row-actions\{grid-column:4;grid-row:1/);
  assert.match(css,/@container\(max-width:760px\)\{\s*body\.cloud-classes-mode\.classes-student-mode/);
  assert.match(css,/classes-student-outline>\.hierarchy-row-actions\{grid-column:1\/-1;grid-row:3/);
});


test('assignment scheduled end uses ends_at and changes the final submission cutoff without changing the due date label',()=>{
  const starts_at=Date.UTC(2027,0,1),ends_at=Date.UTC(2027,0,10,17),grace_days=2;
  const assignment={id:'a',type:'assignment',title:'Response',publication_state:'draft',starts_at,ends_at,description:null,asset_id:null,grace_days,closes_at:ends_at+2*86400000,close_origin:'scheduled',assessment:{type:'submission',response_mode:'choice',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}};
  const workspace={classes:[{id:'c',title:'Class',publication_state:'draft',timezone:'UTC',units:[{id:'u',title:'Unit',items:[assignment]}]}]};
  const newEnd=ends_at+86400000;
  const edited=applyCommand(workspace,{type:'patch',target_id:'a',fields:{ends_at:newEnd}}).workspace.classes[0].units[0].items[0];
  assert.equal(edited.ends_at,newEnd);
  assert.equal(edited.closes_at,newEnd+grace_days*86400000);
  assert.equal(classesScheduleFields('assignment',edited,workspace.classes[0]).endLabel,'Due date');
  assert.equal(classesScheduleFields('assignment',edited,workspace.classes[0]).endKey,'ends_at');
  assert.equal(assignment.ends_at,ends_at);
  const closed={...assignment,close_origin:'manual_close',closes_at:starts_at+86400000};
  const closedWorkspace={classes:[{...workspace.classes[0],units:[{id:'u',title:'Unit',items:[closed]}]}]};
  const editedClosed=applyCommand(closedWorkspace,{type:'patch',target_id:'a',fields:{ends_at:newEnd}}).workspace.classes[0].units[0].items[0];
  assert.equal(editedClosed.ends_at,newEnd);
  assert.equal(editedClosed.closes_at,closed.closes_at);
});

test('compact Classes outline shows effective dates and identifies each inherited boundary independently',()=>{
  const start=Date.UTC(2026,11,1,6),end=Date.UTC(2026,11,31,5),middle=Date.UTC(2026,11,15,22);
  const course={starts_at:start,ends_at:end,timezone:'America/New_York'};
  const unit={starts_at:null,ends_at:null};
  const assignment={type:'assignment',starts_at:null,ends_at:null,grace_days:3,closes_at:end+3*86400000};
  const before=JSON.stringify({course,unit,assignment});
  const u=classesOutlineSchedule('unit',unit,course);
  assert.equal(u.label,'12/01/26 – 12/30/26');
  assert.equal(u.alignment,'center');
  assert.equal(u.inheritance,'Same as class');
  const a=classesOutlineSchedule('assignment',assignment,course,unit);
  assert.equal(a.label,u.label);
  assert.equal(a.inheritance,'Same as unit');
  assert.equal(a.alignment,'center');
  assert.equal(classesOutlineSchedule('assignment',{...assignment,ends_at:middle},course,unit).alignment,'start');
  assert.equal(classesOutlineSchedule('assignment',{...assignment,starts_at:middle},course,unit).alignment,'end');
  assert.equal(classesOutlineSchedule('assignment',{...assignment,starts_at:start,ends_at:end},course,unit).alignment,null);
  assert.equal(classesOutlineSchedule('assignment',assignment,{timezone:'UTC'},unit).label,'Set dates');
  assert.equal(classesOutlineSchedule('assignment',assignment,{...course,ends_at:null},unit).label,'12/01/26 – No due date');
  assert.equal(classesOutlineSchedule('assignment',assignment,course,{...unit,ends_at:middle}).label,'12/01/26 – 12/15/26');
  assert.equal(JSON.stringify({course,unit,assignment}),before,'rendering must never materialize inherited dates');
});

test('Teacher Classes renders Option 1 dedicated Students column, plain activity subtitle, and single-line actions without altering Student Classes',()=>{
  const workspaceCss=readFileSync(new URL('../../../web/classes-workspace.css',import.meta.url),'utf8');
  const classesCss=readFileSync(new URL('../../../web/classes.css',import.meta.url),'utf8');
  const browserJs=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');

  for(const id of ['hierarchy-students-cell-template','hierarchy-students-empty-template','hierarchy-icon-users-template','hierarchy-icon-lock-template']){
    assert.ok(html.includes(`id="${id}"`),id);
  }
  assert.match(html,/id="hierarchy-activity-template"><div class="classes-activity-row"><span class="classes-activity-meta"><\/span><\/div>/);
  assert.match(html,/id="organizer-sort-header-template">[\s\S]*class="browser-sort-students">Students<\/span>[\s\S]*class="browser-sort-actions">Actions<\/span>/);

  assert.match(entry,/function accessButton\(/);
  assert.match(entry,/hierarchy-icon-users-template/);
  assert.match(entry,/hierarchy-icon-lock-template/);
  assert.match(entry,/hierarchy-students-cell-template/);
  assert.match(browserJs,/row\.prepend\(name,studentsCell,end,statusCell,actions\)/);
  assert.match(browserJs,/if\(studentsCell\)row\.insertBefore\(studentsCell,actions\|\|null\)/);

  // Student Classes and student dialog keep sort columns hidden and action strip stays auto-sized for Teacher Classes.
  assert.match(workspaceCss,/\.browser-sort-header>:is\(\.browser-sort-students,\.browser-sort-actions\)\{display:none\}/);
  assert.match(workspaceCss,/\.teaching-class:not\(\.student-class\) :is\(\.browser-outline-row,\.teacher-content-outline\)>\.hierarchy-row-actions>button\{width:auto;/);

  // Unstarted activity is plain read-only text; locked activity keeps amber badge; 5-column layout scopes to non-student Teacher Classes.
  assert.match(classesCss,/\.classes-preview \.classes-activity-row\{flex:0 0 100%;/);
  assert.match(classesCss,/\.classes-preview \.classes-activity-meta\{[^}]*border:0;[^}]*background:transparent;/);
  assert.match(classesCss,/\.classes-preview \.classes-activity-meta\.is-locked\{[^}]*border:1px solid #d4a359;[^}]*background:#fff3d6;/);
  assert.match(classesCss,/body\.cloud-classes-mode\.classes-preview:not\(\.classes-student-mode\)[\s\S]*--teacher-students-width:/);
  assert.match(classesCss,/body\.cloud-classes-mode\.classes-preview:not\(\.classes-student-mode\) \.teacher-content-outline\{/);

  const previous=globalThis.document;
  try{
    globalThis.document={getElementById:id=>{
      if(id==='hierarchy-students-cell-template')return {content:{firstElementChild:{cloneNode:()=>({className:'browser-students-cell',children:[],append(...nodes){this.children.push(...nodes);}})}}};
      if(id==='hierarchy-students-empty-template')return {content:{firstElementChild:{cloneNode:()=>({className:'classes-students-empty',textContent:'—'})}}};
      throw Error('Unexpected template '+id);
    }};
    const empty=browserStudentsCell();
    assert.equal(empty.className,'browser-students-cell');
    assert.equal(empty.children[0].className,'classes-students-empty');
    const customBtn={className:'classes-access-trigger'};
    const populated=browserStudentsCell(customBtn);
    assert.equal(populated.children.length,1);
    assert.equal(populated.children[0],customBtn);
  }finally{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}
});



test('Teacher Classes keeps ended classes published and locates warnings until the last effective cutoff',()=>{
  const end=Date.UTC(2027,0,10),day=86400000;
  const assignment=(id,fields={})=>({id,type:'assignment',title:id,publication_state:'published',grace_days:2,...fields});
  const course={id:'class',title:'Class',publication_state:'published',timezone:'UTC',starts_at:end-10*day,ends_at:end,units:[
    {id:'u1',title:'Unit 1',publication_state:'published',items:[assignment('a'),assignment('closed',{close_origin:'manual_close',closes_at:end}),assignment('draft',{publication_state:'draft',grace_days:90})]},
    {id:'u2',title:'Unit 2',publication_state:'published',items:[assignment('b',{grace_days:3})]},
    {id:'draft-unit',title:'Draft unit',publication_state:'draft',items:[assignment('ignored',{grace_days:90})]}
  ]};
  const rendered=now=>renderWorkspace({classes:[course]}, {}, null, now).classes_teaching[0];
  const visible=(c,status,now)=>organizedClasses([c],{statuses:[status],tagIds:[],favoritesOnly:false,range:'all'},[],now).length;
  assert.equal(classFilterStatus(rendered(end-1),end-1),'published');
  assert.deepEqual(teacherGraceWarnings(rendered(end-1),end-1),[]);
  assert.equal(teacherClassBoundary([rendered(end-1)],end-1),end);
  const active=rendered(end);
  assert.equal(classFilterStatus(active,end),'published');
  assert.equal(visible(active,'published',end),1);
  assert.equal(visible(active,'inactive',end),0);
  assert.deepEqual(teacherGraceWarnings(active,end).map(({unitId,itemId})=>[unitId,itemId]),[['u1','a'],['u2','b']]);
  const firstCutoff=teacherClassBoundary([active],end);
  assert.equal(firstCutoff,end+2*day);
  assert.deepEqual(teacherGraceWarnings(rendered(firstCutoff),firstCutoff).map(x=>x.itemId),['b']);
  const lastCutoff=end+3*day,closed=rendered(lastCutoff);
  assert.equal(classFilterStatus(closed,lastCutoff),'inactive');
  assert.equal(visible(closed,'published',lastCutoff),0);
  assert.equal(visible(closed,'inactive',lastCutoff),1);
  assert.deepEqual(teacherGraceWarnings(closed,lastCutoff),[]);
  assert.equal(teacherClassBoundary([closed],lastCutoff),null);
  assert.deepEqual(teacherGraceWarnings({...active,read_only:true},end),[]);
  assert.equal(classFilterStatus({...active,read_only:true},end),'inactive');
  assert.equal(classFilterStatus({...active,student_organization:{active:false}},end),'inactive');
  assert.equal(classFilterStatus({...active,publication_state:'draft'},end),'draft');
});
