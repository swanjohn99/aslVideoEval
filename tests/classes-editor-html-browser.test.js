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
    let saved=null;
    const dialog=openNodeEditor({kind:'unit',item:{title:'Old'},renameOnly:true,canEdit:()=>true,onDone:value=>{saved=value;}});
    dialog.querySelector('[data-name]').value='New';
    dialog.querySelector('form').requestSubmit();
    await new Promise(r=>setTimeout(r,0));
    return {removed,undo,requiresAck,patch,saved,mode:a.getValue().response_mode,other:b.getValue(),unique:radios[0].name!==b.element.querySelector('input[type=radio]').name,libraryExtra:b.element.querySelectorAll('input[type=checkbox],input[type=number]').length};
  });
  assert.deepEqual(result,{removed:['s'],undo:[],requiresAck:true,patch:{allow_content_export:true},saved:{name:'New',patch:{title:'New'},removeMemberIds:[]},mode:'video',other:'written',unique:true,libraryExtra:0});
});
