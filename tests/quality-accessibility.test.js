import test from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import {classroomBrowser} from './helpers/classroom-browser.mjs';

// Browser dependencies intentionally remain outside the browserless gate.
test('axe scans isolated teacher and student Classes screens and detects a new unlabeled control', {timeout:180000}, async t => {
  const {session}=await classroomBrowser(t);
  for(const role of ['teacher','student']) {
    const {page}=await session(role);
    await page.goto('/classes');
    await page.getByRole('heading', {name:role==='teacher'?'Classes':'My Classes', exact:true}).waitFor();
    await page.getByRole('button', {name:'Create class', exact:true}).waitFor({state: role==='teacher'?'visible':'hidden'});
    const names=await new AxeBuilder({page}).withRules(['button-name','link-name']).analyze();
    assert.deepEqual(names.violations,[], role+' control names must remain clean');
    const before=await new AxeBuilder({page}).analyze();
    console.log(JSON.stringify({role,existing:before.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))}));
    await page.evaluate(()=>{
      const button=document.createElement('button');
      button.id='quality-unlabeled-control';
      document.body.append(button);
    });
    const after=await new AxeBuilder({page}).analyze();
    assert.ok(after.violations.some(v=>v.id==='button-name' && v.nodes.some(n=>n.target.includes('#quality-unlabeled-control'))));
    await page.locator('#quality-unlabeled-control').evaluate(el=>el.remove());
    const restored=await new AxeBuilder({page}).analyze();
    assert.ok(!restored.violations.some(v=>v.nodes.some(n=>n.target.includes('#quality-unlabeled-control'))));
    await page.setContent('<!doctype html><html lang="en"><head><title>Accessible fixture</title></head><body><main><h1>Class</h1><button>Open class</button></main></body></html>');
    assert.deepEqual((await new AxeBuilder({page}).analyze()).violations,[]);
  }
});
