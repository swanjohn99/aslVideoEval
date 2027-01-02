import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const message = 'RED-GREEN: openNodeEditor must not open a dialog when canEdit returns false';

test('openNodeEditor returns early when canEdit is false', async t => {
  const prevDoc = globalThis.document;
  let opened = 0;
  globalThis.document = {body: {append() { opened++; }}};
  const doubles = {
    'controls.js': 'export const button=()=>({setAttribute(){},addEventListener(){},textContent:""});export const cloneHtmlTemplate=()=>({setAttribute(){},remove(){},before(){},append(){},focus(){},showModal(){globalThis.__rgOpened++;},close(){},addEventListener(){},querySelector:()=>({value:"",textContent:"",disabled:false,readOnly:false,setAttribute(){},remove(){},before(){},append(){},focus(){},querySelector:()=>({textContent:""}),querySelectorAll:()=>[]}),querySelectorAll:()=>[]});',
    'schedule-section.js': 'export const createScheduleSection=()=>({element:{},changedPatch:()=>({}),valid:()=>true});',
    'class-settings-section.js': 'export const createClassSettingsSection=()=>({element:{},changedPatch:()=>({}),valid:()=>true});',
    'assessment-editor.js': 'export const createAssessmentEditor=()=>({element:{},changedPatch:()=>({}),valid:()=>true});'
  };
  globalThis.__rgOpened = 0;
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      const src = ctx.parentURL?.includes('/node-editor.js') && doubles[url.split('/').at(-1).split('?')[0]];
      return src ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)} : next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__rgOpened;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });

  const {openNodeEditor} = await import('../../web/classes-data/views/node-editor.js?rg=1');
  let result;
  try {
    result = openNodeEditor({
      kind: 'assignment',
      item: {id: 'a-1', title: 'Intro'},
      canEdit: () => false,
      onDone: async () => true
    });
  } catch (error) {
    assert.fail(`${message}\n${error.message}`);
  }
  assert.equal(result, undefined, message + '\nopenNodeEditor returned a dialog when canEdit() was false');
  assert.equal(opened + globalThis.__rgOpened, 0, message + '\nopenNodeEditor mounted or showed a dialog when canEdit() was false');
});
