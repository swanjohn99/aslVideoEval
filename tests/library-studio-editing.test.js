import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {libraryStudioEditUrl,assessmentForLibraryEntry} from '../web/teaching-library.js';
import {prepareAuthoredRevision,resolveLibraryEntries} from '../cloudflare/shared-content.js';

test('libraryStudioEditUrl builds Studio edit links for Lesson and Assignment Library entries only',()=>{
  assert.equal(
    libraryStudioEditUrl({id:'lib-lesson-1',library_type:'unit'}),
    '/studio?view=teaching&library_entry=lib-lesson-1&library_type=unit&edit=1&from=library'
  );
  assert.equal(
    libraryStudioEditUrl({id:'lib-assign-1',library_type:'assignment'}),
    '/studio?view=teaching&library_entry=lib-assign-1&library_type=assignment&edit=1&from=library'
  );
  assert.equal(libraryStudioEditUrl({id:'resp-1',library_type:'response'}),null);
  assert.equal(libraryStudioEditUrl({id:null,library_type:'unit'}),null);
});

test('assessmentForLibraryEntry preserves Classes assessment and maps legacy Library assignment defaults',()=>{
  const modern={
    assessment:{
      type:'submission',
      response_mode:'both',
      continuous_recording:true,
      timed_recording:true,
      time_limit_seconds:90,
      max_attempts:3
    }
  };
  assert.deepEqual(assessmentForLibraryEntry(modern),modern.assessment);

  const legacy={
    assignment:{
      video_response_required:true,
      text_response_required:false,
      continuous_recording_only:true,
      extra_time_seconds:45,
      max_attempts:2
    }
  };
  assert.deepEqual(assessmentForLibraryEntry(legacy),{
    type:'submission',
    response_mode:'video',
    continuous_recording:true,
    timed_recording:true,
    time_limit_seconds:45,
    max_attempts:2
  });
});

test('Teaching Library reuses Classes assessment editor and Studio edit mode wiring',()=>{
  const libraryJs=readFileSync(new URL('../web/teaching-library.js',import.meta.url),'utf8');
  const libraryHtml=readFileSync(new URL('../web/library.html',import.meta.url),'utf8');
  const appJs=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const discussionJs=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');

  assert.match(libraryJs,/import \{createAssessmentEditor\} from '\.\/classes-data\/assessment-editor\.js'/);
  assert.doesNotMatch(libraryJs,/assignment-draft-controls/);
  assert.match(libraryJs,/classes-edit-in-studio/);
  assert.match(libraryHtml,/href="\/classes\.css"/);
  assert.match(appJs,/requestedLibraryEntryId = studioStartupParams\.get\('library_entry'\)/);
  assert.match(appJs,/legacyLibraryEditUrl/);
  assert.doesNotMatch(appJs,/backLabel: 'Back to Library'/);
  assert.doesNotMatch(appJs,/onSaveLibraryComments/);
  assert.match(libraryJs,/clipresponse:teaching-library:sync/);
  assert.doesNotMatch(appJs,/clipresponse:teaching-library:sync/);
  assert.match(discussionJs,/usesInstructionSnapshot/);
  assert.match(discussionJs,/is_library_entry/);
  assert.match(discussionJs,/onSaveLibraryComments/);
  assert.doesNotMatch(discussionJs,/onSavePrompt/);
});

test('shared-content persists unified assessment options and teacher thread/quiz comments for Library entries',async()=>{
  const docs=new Map();
  const revisions=new Map();
  const db={
    prepare(sql){
      return {
        bind(...args){
          return {
            async first(){
              if(/SELECT id FROM rich_text_documents/i.test(sql))return null;
              if(/SELECT 1 FROM assets/i.test(sql))return {1:1};
              return null;
            },
            async all(){
              if(/FROM authored_revisions r JOIN rich_text_documents d/i.test(sql)){
                const ids=JSON.parse(args[0]);
                return {results:ids.map(id=>revisions.get(id)).filter(Boolean)};
              }
              if(/FROM quiz_questions/i.test(sql))return {results:[]};
              return {results:[]};
            },
            sql,
            args
          };
        }
      };
    }
  };
  const env={DB:db};
  const user={id:'teacher-1'};

  const preparedLesson=await prepareAuthoredRevision(env,user,{
    title:'Lesson with quiz checkpoint',
    description:[],
    asset_id:'asset-1',
    comments:[
      {
        id:'c-1',
        body:'What sign is this?',
        timestamp:12.5,
        comment_kind:'question',
        status:'published',
        question:{prompt:'What sign is this?',choices:['Hello','Goodbye'],correct_choice:0}
      },{id:'instruction-video',body:'Instruction',asset_id:'asset-1',feedback:[{id:'f1',start:2,end:2,note:'Practice',private_note:'private',clips:[]}]}
    ]
  },'lesson');
  assert.ok(preparedLesson.revision);

  const preparedAssignment=await prepareAuthoredRevision(env,user,{
    title:'Timed quiz assignment',
    description:[],
    asset_id:'asset-1',
    assessment:{
      type:'submission',
      response_mode:'video',
      continuous_recording:false,
      timed_recording:true,
      time_limit_seconds:120,
      max_attempts:3
    },
    comments:[
      {
        id:'c-2',
        body:'Checkpoint 1',
        timestamp:5,
        comment_kind:'question',
        status:'published',
        question:{prompt:'Checkpoint 1',choices:['A','B'],correct_choice:1}
      }
    ]
  },'assignment');
  assert.ok(preparedAssignment.revision);

  for(const stmt of [...preparedLesson.statements,...preparedAssignment.statements]){
    if(/INSERT INTO rich_text_documents/i.test(stmt.sql)){
      docs.set(stmt.args[0],stmt.args[2]);
    }else if(/INSERT INTO authored_revisions/i.test(stmt.sql)){
      revisions.set(stmt.args[0],{
        id:stmt.args[0],
        owner_id:stmt.args[1],
        title:stmt.args[2],
        rich_text_document_id:stmt.args[3],
        video_asset_id:stmt.args[4],
        assignment_settings_json:stmt.args[5],
        quiz_set_id:stmt.args[6],
        created_at:stmt.args[7],
        content_json:docs.get(stmt.args[3])
      });
    }
  }

  const resolved=await resolveLibraryEntries(env,[
    {id:'lib-l1',library_type:'unit',current_revision_id:preparedLesson.revision,tags_json:'["unit1"]',favorite:1},
    {id:'lib-a1',library_type:'assignment',current_revision_id:preparedAssignment.revision,tags_json:'[]',favorite:0}
  ]);

  assert.equal(resolved[0].comments.length,2);
  assert.equal(resolved[0].comments[1].feedback[0].private_note,'private');
  assert.equal(resolved[0].comments[0].timestamp,12.5);
  assert.equal(resolved[0].comments[0].comment_kind,'question');
  assert.equal(resolved[0].comments[0].question.correct_choice,0);

  assert.equal(resolved[1].assessment.timed_recording,true);
  assert.equal(resolved[1].assessment.time_limit_seconds,120);
  assert.equal(resolved[1].assessment.max_attempts,3);
  assert.equal(resolved[1].comments.length,1);
  assert.equal(resolved[1].comments[0].question.correct_choice,1);
});
