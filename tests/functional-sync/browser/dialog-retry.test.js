import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';

function phase(step,cue){
  if(process.env.ASL_BROWSER_VERBOSE==='1')console.log('Step '+step+'\nLook for '+cue);
}

// Run the real browser components with a controllable persistence boundary.
async function open(page,area){
  await page.evaluate(async area=>{
    window.attempts=[];
    const write=async value=>{
      window.attempts.push(value);
      if(window.attempts.length===1)await new Promise((_,reject)=>{
        window.failSave=()=>reject(Error('Test connection interrupted'));
      });
    };
    if(area==='settings'){
      const {openSubmissionSettingsDialog}=await import('/submission-settings.js');
      openSubmissionSettingsDialog({timezone:'UTC',deadline:'12:00',onSave:(_,time)=>write(time)});
    }else if(area==='access'){
      const {openStudentAccessDialog}=await import('/classes-data/views/student-access-dialog.js');
      const learner={user_id:'test',display_name:'Practice student'};
      openStudentAccessDialog({kind:'class',published:true,loadAccess:async()=>({removed_members:[learner]}),
        restoreMember:async id=>{await write(id);return {members:[learner]};}});
    }else if(area==='quiz'){
      const {bindAssessmentQuizPanel}=await import('/studio-question-controls.js');
      const host=document.createElement('section');
      host.append(document.querySelector('[data-quiz-panel]').content.cloneNode(true));
      const quizHost=host.querySelector('[data-quiz-panel-host]');
      if(quizHost)quizHost.hidden=false;
      document.body.append(host);
      const item={id:'practice',type:'assignment',assessment:{type:'quiz',questions:[]}};
      const panel=bindAssessmentQuizPanel(host,{getItem:()=>item,onSavePatch:patch=>write(patch.assessment.questions[0].question)});
      panel.refresh(item);

    }else if(area==='tags'){
      const {createClassOrganizer}=await import('/class-organizer-ui.js');
      const host=document.createElement('div');
      document.body.prepend(host);
      const organizer=createClassOrganizer({host,onChange:()=>{},onError:()=>{},operations:{
        setTags:(_,tags)=>write(tags),getOrganization:async()=>({labels:[],memberships:[],favorites:[]})
      }});
      host.append(organizer.associations({id:'practice'}));
    }else if(area==='rename'){
      const {createTeachingLibrary}=await import('/teaching-library.js');
      const entry={id:'sample',library_type:'unit',type:'unit',title:'Before',description:'',updated_at:1};
      const request=async(_,opts)=>{
        if(opts?.method==='PATCH'){const {title}=JSON.parse(opts.body).content;await write(title);entry.title=title;}
        return {entries:[entry]};
      };
      const dialog=document.querySelector('#shared-response-library-dialog');
      document.body.append(dialog);
      const library=createTeachingLibrary({request,storage:{user:{id:'test'},request},notify:()=>{},
        onOpen:()=>dialog.showModal(),onClose:()=>dialog.close()});
      dialog.addEventListener('cancel',event=>{event.preventDefault();library.close();});
      library.open('unit',{navigate:false});
      await library.refresh();
    }else{
      const {openNodeEditor}=await import('/classes-data/views/node-editor.js');
      openNodeEditor({kind:area,item:{title:'Before'},renameOnly:true,canEdit:()=>true,onDone:({name})=>write(name)});
    }
  },area);
}

const node=['dialog[open] [data-name]','After','dialog[open] [data-save]','dialog[open] [data-cancel]'];
const cases={
  class:node,unit:node,lesson:node,assignment:node,
  settings:['dialog[open] [name=deadline]','13:00','dialog[open] button[type=submit]','dialog[open] button[type=button]'],
  access:[null,'test','[data-denied-list] [data-action]','dialog[open] [data-footer-close]'],
  tags:['#class-tag-new-tag-input',['Practice'],'#class-tag-save-tags','#class-tag-cancel-tags'],
  quiz:['[data-authoring-assessment-quiz] [data-authoring-quiz-prompt]','First sign?','[data-authoring-assessment-quiz] [data-authoring-quiz-save]','[data-authoring-assessment-quiz] [data-authoring-quiz-cancel]'],
  rename:['.library-inline-rename input','After','.library-inline-rename [type=submit]','.library-inline-rename [type=button]']
};
for(const [area,[input,value,save,cancel]] of Object.entries(cases)){
  test('Pending '+area+' write resists dismissal and retries unchanged (#550)',{timeout:45000},async t=>{
    const {session}=await classroomBrowser(t);
    const {page}=await session('teacher');
    await page.goto('/classes');
    await page.locator('#add-class:enabled').waitFor();
    phase('1. Edit '+area+' and save during a connection delay.','The draft stays visible while the save waits.');
    await open(page,area);
    if(area==='tags')await page.locator('.library-edit-tags').click();
    if(area==='rename')await page.locator('[data-entry-id=sample] .library-rename-trigger').click();
    if(area==='quiz'){
      await page.locator('[data-authoring-assessment-quiz] [data-authoring-quiz-add]').click();
      await page.locator('[data-authoring-assessment-quiz] [data-authoring-quiz-choices]').fill('Hello\nGoodbye');
      await page.locator('[data-authoring-assessment-quiz] [data-authoring-quiz-correct]').selectOption('0');
    }
    if(input)await page.locator(input).fill(String(value));
    if(area==='tags')await page.locator('#class-tag-add-tag').click();
    const button=page.locator(save);
    await button.click();
    await page.waitForFunction(()=>typeof window.failSave==='function');
    phase('2. Try dismissal and Escape, then interrupt the save and retry.','No premature exit. The same change can be saved once after the failure.');
    assert.ok(await button.isDisabled());
    const dismiss=page.locator(cancel);
    if(await dismiss.isEnabled())await dismiss.click();
    if(area==='access')await page.locator('dialog[open] [data-close]').click();
    if(node===cases[area])assert.ok(await page.locator('dialog[open] [data-close]').isDisabled());
    const form=area==='quiz'?page.locator('[data-authoring-quiz-form]'):
      area==='rename'?page.locator('.library-inline-rename'):null;
    if(form){
      // Disabled fields lose focus. Direct the key to the inline form that owns Escape.
      await form.evaluate(el=>{
        el.tabIndex=-1;
        el.focus();
        el.addEventListener('keydown',event=>{
          if(event.key==='Escape')window.escapeHandled=event.defaultPrevented;
        },{once:true});
      });
    }
    await page.keyboard.press('Escape');
    if(form)assert.equal(await page.evaluate(()=>window.escapeHandled),true);
    assert.ok(await button.isVisible());
    await page.evaluate(()=>window.failSave());
    await page.waitForFunction(s=>document.querySelector(s)?.disabled===false,save);
    if(input&&area!=='tags')assert.equal(await page.locator(input).inputValue(),value);
    await button.click();
    await button.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.attempts),[value,value]);
  });
}

for(const action of ['copy','link']){
  test('Library picker keeps '+action+' guarded through failure and retry (#550)',async t=>{
    const {session}=await classroomBrowser(t);
    const {page}=await session('teacher');
    await page.goto('/classes');
    await page.locator('#add-class:enabled').waitFor();
    phase('1. Open the Library picker and choose '+action+'.','One cached lesson. Close waits for this write.');
    await page.evaluate(async()=>{
      const {openLibraryPicker}=await import('/class-library-ui.js');
      const workspace={list:async()=>[{id:'sample',title:'Practice',tags:[],library_type:'lesson',revision:1,comments:[]}],
        records:async()=>[],refresh:async()=>{}};
      window.attempts=[];
      openLibraryPicker({type:'lesson',catalog:{workspace:()=>workspace},onChoose:async(entry,mode)=>{
        window.attempts.push([entry.id,mode]);
        if(window.attempts.length===1)await new Promise((_,reject)=>{window.failSave=()=>reject(Error('Try again'));});
      }});
    });
    const dialog=page.locator('dialog.unit-library-dialog[open]');
    const choose=dialog.locator('[data-'+action+']');
    await choose.click();
    assert.ok(await dialog.locator('[data-close]').isDisabled());
    await page.keyboard.press('Escape');
    assert.ok(await dialog.isVisible());
    assert.ok(await choose.isDisabled());
    phase('2. Fail the request and retry the same choice.','The error appears in the picker. A successful retry closes it.');
    await page.evaluate(()=>window.failSave());
    await dialog.getByText('Try again',{exact:true}).waitFor();
    await choose.click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.attempts),[['sample',action],['sample',action]]);
  });
}
