import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hasAssignmentLessonContent,lessonHasVideo,flattenLessonText,lessonNodeContainsImage}
  from '../web/assignment-lesson.js';
import {createLessonContentEditor,cloneLessonContentMarkup}
  from '../web/lesson-content-editor.js';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const html=read('web/cloud-portal.html');
const portal=read('web/cloud-portal.js');
const unit=read('web/unit-lesson-editor.js');
const server=read('cloudflare/lms.js');
const shared=read('web/lesson-content-editor.js');
const library=read('web/teaching-library.js');
const css=read('web/cloud-portal.css');
const accountMenu=read('web/account-menu.js');

test('description-only, video-only and linked pending media are valid assignment lessons',()=>{
  assert.equal(hasAssignmentLessonContent(),false);
  assert.equal(hasAssignmentLessonContent({description:'  '}),false);
  assert.equal(hasAssignmentLessonContent({description:'Read this lesson'}),true);
  assert.equal(hasAssignmentLessonContent({descriptionNodes:[{type:'img',src:'data:image/jpeg;base64,AA=='}]}),true);
  assert.equal(hasAssignmentLessonContent({assetId:'existing-r2'}),true);
  assert.equal(hasAssignmentLessonContent({file:{size:42}}),true);
  assert.equal(hasAssignmentLessonContent({library:{job_id:'queued-r2'}}),true);
  assert.equal(lessonHasVideo({library:{description:[{type:'text',text:'Only text'}]}}),false);
  assert.match(server,/Object\.hasOwn\(body,'description'\) \? text\(body\.description,10000,false\)/,
    'name-only assignment patches preserve existing instructions');
});

test('one shared content editor drives both the Unit and single-lesson Assignment forms',()=>{
  assert.equal(typeof createLessonContentEditor,'function');
  assert.equal(typeof cloneLessonContentMarkup,'function');
  assert.match(unit,/createLessonContentEditor\(/);
  assert.match(portal,/createLessonContentEditor\(/);
  assert.match(portal,/cloneLessonContentMarkup\(/);
  assert.match(html,/id="unit-lesson-preview"/);
  assert.match(html,/id="assignment-lesson-host"/);
  assert.doesNotMatch(html,/id="assignment-video-preview"/);
  assert.match(shared,/cloneNode\(true\)/);
  assert.match(shared,/createTeachingDescriptionEditor/);
  assert.match(shared,/recordStudentSubmission/);
  assert.match(shared,/cachedPlaybackUrl/);
  assert.match(shared,/data-lesson-field/);
  assert.match(portal,/assignmentDescriptionNodes/);
  assert.match(portal,/description_rich:assignment\.description_rich/,
    'editing must reload the structured teacher description, not flatten it');
  assert.match(portal,/payload\.description_rich=structuredClone\(assignmentDescriptionNodes\)/);
  assert.match(portal,/assignmentLessonContent\.flush\(\)/);
});

test('structured inline images are stored intact, and plain text remains a fallback',()=>{
  const nodes=[
    {type:'p',children:[{type:'strong',children:[{type:'text',text:'Practice <b>ASL</b>'}]}]},
    {type:'p',children:[{type:'img',src:'data:image/jpeg;base64,AA=='},{type:'text',text:'Again'}]}
  ];
  assert.equal(flattenLessonText(nodes),'Practice <b>ASL</b>\nAgain');
  assert.equal(lessonNodeContainsImage(nodes[1]),true);
  assert.equal(lessonNodeContainsImage(nodes[0]),false);
  assert.match(shared,/structuredClone\(entry\.description\)/);
  assert.match(portal,/restoreDescription\(form\.dataset\.localIdentity,assignmentDescriptionNodes\)/);
  assert.doesNotMatch(portal,/innerHTML\s*=\s*entry\.description/);
});

test('record/upload is local-first; imported media and Library save do not duplicate R2',()=>{
  assert.match(portal,/await videoStorage\.saveVideo\(file/);
  assert.match(portal,/queueMediaBinding\(item\.job_id,destination\)/);
  assert.match(portal,/\/api\/media\/attachments/);
  assert.match(unit,/storage\.saveVideo\(file/);
  assert.match(unit,/storage\.mediaSession\.awaitSynced\(pending\.jobId\)/);
  assert.match(shared,/onFile\?\.\(file\)/);
  assert.match(library,/async function saveFromEditor\(\{type,assetId,jobId,localId,title,description=\[\]/);
  assert.match(library,/if\(!assetId&&!jobId&&!hasTeachingDescription\(description\)\)/);
});

test('assignment options remain underneath one lesson editor with lock protections',()=>{
  const positions=['id="assignment-lesson-host"','id="assignment-extras"',
    'id="assignment-continuous-recording"','id="create-quiz"',
    'id="assignment-regular-toggle"','id="assignment-timed-toggle"',
    'id="assignment-extra-time"','id="assignment-max-attempts"'];
  let prior=-1;
  for(const marker of positions){
    const pos=html.indexOf(marker);
    assert.ok(pos>prior,marker);
    prior=pos;
  }
  assert.match(portal,/assignmentLessonContent\?\.setLocked\(!!locked\|\|assignmentSource\?\.mode==='link'\)/);
  assert.match(portal,/refreshAssignmentVideoLock\(\)/);
  assert.match(portal,/\$\('assignment-extra-time-label'\)\.hidden = !timedAssignmentEnabled/);
  assert.match(portal,/\$\('assignment-attempts-label'\)\.hidden = !timedAssignmentEnabled/);
  assert.match(portal,/\$\('assignment-regular-toggle'\)\.onclick=/);
  assert.match(portal,/hasAssignmentLessonContent\(/);
});

test('both editors expose the same library actions; each saves to its own library',()=>{
  assert.match(html,/<button id="unit-lesson-from-unit" type="button">Import from Lesson Library<\/button>/);
  assert.match(html,/<button id="unit-lesson-from-assignment" type="button">Import from Assignment Library<\/button>/);
  assert.match(html,/<button id="unit-lesson-save-library" type="button" title="Save to Lesson Library">Save to Library<\/button>/);
  assert.match(shared,/#assignment-video-save-library'\)\.title='Save to Assignment Library'/);
  assert.match(shared,/onLibrary\?\.\('unit'\)/);
  assert.match(shared,/onLibrary\?\.\('assignment'\)/);
  assert.match(unit,/await saveToLibrary\(\{\s*type:'unit'/);
  assert.match(portal,/onSaveLibrary:async\(\)=>\{[\s\S]*?type=form\.elements\.action\.value==='unit'\?'unit':'assignment'/);
});

test('new assignment and lesson editors hide library imports without removing edit or dropdown actions',()=>{
  assert.match(shared,/function setLibraryImportVisible\(visible\)\{\s*f\(libraryKind==='unit'\?'from-unit':'from-assignment'\)\.hidden=!visible;/);
  assert.match(portal,/assignmentLessonContent\.setLibraryImportVisible\(!assignment \|\| !!current\?\.id\)/);
  assert.match(unit,/lessonContent\.setLibraryImportVisible\(!addNew\)/);
  assert.match(portal,/kind==='Assignment'\?'assignment':'lesson'/);
  assert.match(portal,/library\(kind==='Assignment'\?'assignment':'unit'\)/);
});

test('library selection preserves lesson routing across close and imports direct lesson content',()=>{
  assert.match(library,/if\(!saving&&isSelectable\(item\)\)/);
  assert.match(library,/openChoice\(item\)/);
  assert.match(library,/onClose\?\.\(\{navigate,selectingEntry\}\)/);
  assert.match(portal,/function leaveTeachingLibrary\(\{navigate,selectingEntry=false\}\)/);
  assert.match(portal,/if\(!selectingEntry\)pickingUnitLesson = false/);
  assert.match(portal,/pickingUnitLesson=false;unitLessonEditor\.importLibraryEntry\(entry\);return/);
  assert.match(unit,/const imported=libraryLessonContent\(entry\)/);
  assert.match(portal,/const imported=libraryLessonContent\(entry\)/);
  assert.match(unit,/item\.asset_override_id=imported\.assetId/);
  assert.doesNotMatch(unit,/source_library_id:entry\.id/);
});

test('single lesson authoring removes bulk management and uses compact shared action styles',()=>{
  assert.doesNotMatch(unit,/unit-lesson-management|renderRows|inlineEditor|Manage lessons/);
  assert.doesNotMatch(html,/unit-lesson-management|unit-lesson-rows/);
  assert.doesNotMatch(portal,/Manage lessons|breadcrumbVisibilityButton/);
  assert.match(css,/\.cloud-portal \.unit-lesson-preview-actions > button,[\s\S]*?font-size:\.75rem/);
  assert.match(css,/\.cloud-portal #unit-lessons-dialog\.single-lesson-editor/);
});


test('teacher class hierarchy uses mixed ordered content rows and deletes inside editors',()=>{
  assert.match(portal,/actionButton\(assignment\.title,\(\)=>openText\('assignment'/);
  assert.match(portal,/actionButton\(lesson\.title\|\|'Lesson',\(\)=>void unitLessonEditor\.open/);
  assert.doesNotMatch(portal,/deleteButton\('assignments'/);
  assert.match(portal,/deleteAssignment\.disabled=!!current\?\.has_submissions/);
  assert.match(portal,/request\('\/api\/assignments\/'\+encodeURIComponent\(id\),\{method:'DELETE'\}\)/);
  assert.match(html,/id="assignment-delete"[^>]*hidden/);
  assert.match(html,/id="unit-lesson-delete"[^>]*hidden/);
  assert.match(unit,/if\(item\.id===deletedId\)continue/);
  assert.match(unit,/save\(\{deleteSelected:true\}\)/);
  assert.match(css,/\.teaching-unit-content/);
  assert.match(portal,/function renderOrderedTeachingContent\(course,unit(?:,searchMatch)?\)/);
  assert.match(portal,/for\(const item of unit\.content_items\|\|\[\]\)/);
  assert.match(portal,/Open submission/);
});

test('teacher Classes page is setup-only, searchable, compact and archives without hiding access',()=>{
  assert.match(html,/id="class-search"/);
  assert.match(html,/id="add-class"/);
  assert.match(html,/class="teaching-menu"/);
  assert.match(html,/data-class-period="archived"/);
  assert.doesNotMatch(html,/CLASSES I’M TAKING|id="participating-classes"/);
  assert.doesNotMatch(html,/id="evaluation-attempts"/);
  assert.match(portal,/Manage student access for/);
  assert.match(portal,/class-edit-settings/);
  assert.match(portal,/async function submitClassSettings/);
  assert.match(portal,/You have unsaved class or unit name changes\. Discard them and continue\?/);
  assert.match(portal,/hasPendingNameEdit&&!confirm\('You have unsaved class or unit name changes/);
  assert.match(portal,/\/api\/classes\/\$\{course\.id\}\/configuration/);
  assert.match(html,/id="class-settings-dialog"/);
  assert.match(html,/id="class-settings-roster-list"/);
  assert.match(html,/id="class-settings-timezone"/);
  assert.match(html,/cloud-portal\.js\?v=/);
  assert.match(html,/id="class-settings-save"[^>]*>Save class/);
  assert.match(portal,/remove_membership_ids:\[\.\.\.teachingUI\.settingsRemoveIds\]/);
  assert.match(server,/\['PATCH', 'DELETE'\]\.includes\(req\.method\)/);
  assert.match(server,/UPDATE classes SET archived_at=\?/);
  assert.match(server,/DELETE FROM class_memberships WHERE class_id=\? AND id IN/);
  assert.match(css,/\.cloud-classes-mode:not\(\.teaching-library-route\) \.portal-topbar\{position:sticky/);
});

test('classes header exposes compact back and account controls',()=>{
  const header=html.split('</header>')[0];
  assert.match(header,/id="classes-back"[^>]*href="\/studio"[^>]*aria-label="Close Classes and return to review"[^>]*>×<\/a>/);
  assert.match(css,/\.cloud-classes-mode:not\(\.teaching-library-route\) \.portal-topbar>#classes-back\{display:inline-flex\}/);
  assert.match(header,/id="class-search"/);
  assert.match(header,/id="add-class"/);
  assert.match(header,/>More\.\.<\/summary>/);
  assert.match(portal,/mountAccountMenu\(/);
  assert.match(accountMenu,/menu\.className = 'account-menu'/);
  assert.match(accountMenu,/signOutAccount/);
});
test('class and unit names use explicit rename controls',()=>{
  assert.match(portal,/if\(teachingUI\.classNameDrafts\.has\(course\.id\)\)\{const value=teachingUI\.classNameDrafts/);
  assert.match(portal,/if\(teachingUI\.unitNameDrafts\.has\(unit\.id\)\)unitTitle\.append\(unitRenameEditor\(unit\)\)/);
  assert.match(portal,/openLessonSettings\(unit,item\)/);
  assert.match(portal,/function contentNameControl\(/);
  assert.match(portal,/function renameAssignment\(/);
  assert.match(unit,/onTitle:value=>/);
  assert.doesNotMatch(portal,/actionButton\('Edit name'|add\('Edit unit name'/);
  assert.match(portal,/submit\.hidden=!changed;cancel\.hidden=false/);
  assert.match(unit,/async function renameLesson\(/);
  assert.match(unit,/item\.title_override=title/);
  assert.match(unit,/revision:result\.unit\.revision\|\|0,title:result\.unit\.title,lessons:items\.map\(serialize\)/);
});
test('creation retains inline hosting; existing content uses modal editing and parent schedule save',()=>{
  assert.match(shared,/host\.append\(dialog\)/);
  assert.match(shared,/show\(\)\{dialog\.show\(\)/);
  assert.match(shared,/home\.replaceWith\(dialog\)/);
  assert.match(portal,/inlineAssignmentMount = mountInlineLessonEditor\(dialog,inlineHost\)/);
  assert.match(unit,/inlineMount=mountInlineLessonEditor\(dialog,inlineHost\)/);
  assert.match(portal,/function openAssignmentSettings\(unit,item\)\{\s*openText\('assignment',unit.id,'Edit assignment',true,/);
  assert.match(portal,/assignmentEmbeddedSchedule\.saveForParent\(\)/);
  assert.match(portal,/function dismissAssignmentModal\(/);
  assert.match(portal,/if\(inlineAssignmentHost\|\|unitLessonEditor\.isInline\(\)\)\{refreshVisibleScheduleControls\(\);return;\}[\s\S]{0,1200}const courses=/);
  assert.match(portal,/if \(selecting && \$\('text-dialog'\)\.open && !inlineAssignmentHost\)/);
  assert.match(portal,/if \(selecting && \$\('unit-lessons-dialog'\)\.open && !unitLessonEditor\.isInline\(\)\)/);
  assert.match(css,/:is\(#text-dialog,#unit-lessons-dialog\)\.inline-content-editor\[open\]\{position:static/);
});


test('lesson serialization preserves shared links, unchanged revisions and explicit link-to-copy changes',()=>{
  const helpers=unit.slice(unit.indexOf('  function effectiveTitle('),unit.indexOf('  function hasVideo('));
  const serializer=unit.slice(unit.indexOf('  function serialize('),unit.indexOf('  function draftSnapshot('));
  const serialize=new Function(helpers+serializer+'return serialize;')();
  const content={title:'Lesson',description:[{type:'text',text:'Read'}],asset_id:null};
  const existing={id:'lesson',content,content_revision_id:'revision',pending_job_id:'job',original_pending_job_id:'job'};
  assert.equal(serialize(existing).content,undefined);
  assert.equal(serialize(existing).pending_job_id,'job');
  assert.equal(serialize({...existing,comments_private:true}).content,undefined);
  assert.equal(serialize({...existing,title_override:'Renamed'}).content.title,'Renamed');
  assert.equal(serialize({...existing,pending_job_id:'replacement'}).content.asset_id,null);
  assert.deepEqual(serialize({id:'new',base_title:'New',base_description:content.description}).content,{...content,title:'New'});
  const source={mode:'link',library_id:'library',revision_id:'revision'};
  const linked={...existing,pending_job_id:null,original_pending_job_id:null,source,reuse_mode:'link'};
  assert.deepEqual(serialize(linked).source,source);
  assert.equal(serialize(linked).content,undefined);
  assert.deepEqual(serialize({...linked,source:{...source,mode:'copy'}}).source,{...source,mode:'copy'});
  const copy={...linked,reuse_mode:'copy',source:{...source,mode:'copy'}};
  assert.equal(serialize(copy).source,undefined);
  assert.equal(serialize(copy).content,undefined);
  assert.equal(serialize({...copy,title_override:'Edited copy'}).content.title,'Edited copy');
});


test('content rename keeps the existing revision and allows independent library copies',()=>{
  assert.match(portal,/content_revision_id:current\.content_revision_id,content:\{\.\.\.current\.content,title\}/);
  assert.match(portal,/item\.source\?\.mode\|\|item\.reuse_mode/);
  assert.match(unit,/expectedRevision!==item\.content_revision_id/);
  assert.match(html,/id="assignment-edit-error"[^>]*role="alert"/);
});

test('removed UI has no retained R2 upload controls, handlers or hidden roster proxy',()=>{
  const html=read('web/index.html'),app=read('web/app.js'),video=read('web/video-interface.js');
  const portal=read('web/cloud-portal.js'),portalHtml=read('web/cloud-portal.html');
  const css=read('web/cloud-portal.css'),workspaceCss=read('web/classes-workspace.css');
  for(const source of [html,app,video])assert.doesNotMatch(source,/upload-r2|r2-dialog|r2-form|r2SubmissionId|r2UsesLMS|r2Uploads/);
  assert.match(app,/async function submitEvaluated\(/);
  assert.match(app,/async function publishCloudReview\(/);
  assert.doesNotMatch(portal,/const unitCount=/);
  assert.doesNotMatch(portalHtml,/<a class="button secondary" href="\/studio">Review<\/a>/);
  assert.doesNotMatch(css,/#account-actions>\.button\{display:none\}/);
  assert.match(portalHtml,/id="classes-back"/);
  assert.doesNotMatch(portal,/remove\.hidden=true|remove\.dispatchEvent/);
  assert.doesNotMatch(workspaceCss,/\.class-settings-member input\[hidden\]/);
  assert.match(portal,/settingsRemoveIds\.delete\(member\.id\)/);
  assert.match(portal,/settingsRemoveIds\.add\(member\.id\)/);
  assert.match(portal,/remove_membership_ids:\[\.\.\.teachingUI\.settingsRemoveIds\]/);
});
