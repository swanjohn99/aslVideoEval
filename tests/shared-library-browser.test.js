import {launchBrowser} from '../scripts/browser-launch.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));

test('shared Library manager and picker support every instructional type and nested Link/Detach',async t=>{
  const html=(await readFile(resolve(root,'web/library.html'),'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
  const server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(path==='/'){res.setHeader('content-type','text/html');res.end(html);return;}
      const file=resolve(root,'.'+path);
      if(!file.startsWith(root+sep)){res.writeHead(403).end();return;}
      res.setHeader('content-type',['.js','.mjs'].includes(extname(file))?'text/javascript':extname(file)==='.css'?'text/css':'application/octet-stream');
      res.end(await readFile(file));
    }catch{res.writeHead(404).end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const browser=await launchBrowser(chromium);t.after(()=>browser.close());
  const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(async()=>{
    const {mountClassLibrary,openLibraryPicker}=await import('/web/class-library-ui.js');
    const entries=new Map();
    const ws=type=>({
      async list(){return [...entries.values()].filter(e=>e.library_type===type);},
      async records(){return [];},async refresh(){},async get(id){return entries.get(id);},
      async save(e){entries.set(e.id,{...e,revision:e.revision+1});},async remove(e){entries.delete(e.id);}
    });
    const catalog={workspace:ws,async entries(type){return ws(type).list();}};
    entries.set('assignment',{id:'assignment',library_type:'assignment',title:'Practice',revision:1,tags:['ASL'],favorite:false,comments:[],expected_response_format:'video'});
    entries.set('unit',{id:'unit',library_type:'unit',title:'Greetings',revision:1,tags:[],favorite:false,items:[]});
    const host=document.querySelector('#teaching-library-host');
    const shellHtml=host.innerHTML;
    window.showLibrary=type=>{host.innerHTML=shellHtml;mountClassLibrary(host,{type,catalog,workspace:ws(type)});};
    window.openPicker=()=>openLibraryPicker({type:'assignment',catalog,onChoose:async(e,mode)=>{window.chosen={id:e.id,mode};}});
    window.showLibrary('unit');
  });
  await page.locator('[data-library-entry-id="unit"] [data-title]').click();
  await page.getByTestId('add-assignment-menu').locator('summary').click();
  await page.getByTestId('add-assignment-menu').getByTestId('reuse-library-assignment').click();
  await page.locator('dialog.unit-library-dialog [data-link]').click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  await page.locator('#teaching-library-host').getByText('Practice',{exact:true}).waitFor();
  await page.getByRole('link',{name:'Linked · Open source',exact:true}).waitFor();
  await page.getByTestId('detach-library-node').click();
  await page.getByRole('link',{name:'Linked · Open source',exact:true}).waitFor({state:'detached'});
  await page.locator('#teaching-library-host').getByText('Practice',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Linked · Open source',exact:true}).count(),0);
  await page.getByRole('button',{name:'Edit in Studio',exact:true}).waitFor();
  await page.evaluate(()=>window.showLibrary('assignment'));
  await page.locator('[data-library-entry-id="assignment"] [data-title]').click();
  await page.getByTestId('edit-library-settings').click();
  const editDialog=page.locator('dialog.classes-node-editor[open]');
  await editDialog.waitFor();
  await editDialog.locator('input[value="written"]').check({force:true});
  assert.equal(await editDialog.getByText('Student access',{exact:true}).count(),0);
  await editDialog.locator('[data-save]').click();
  await editDialog.waitFor({state:'detached'});
  await page.getByText('Assignment · Written',{exact:false}).waitFor();
  await page.evaluate(()=>window.showLibrary('lesson'));
  await page.locator('[data-create-template]').click();
  const lessonDialog=page.locator('dialog.classes-node-editor[open]');
  await lessonDialog.locator('[data-name]').fill('My lesson');
  await lessonDialog.locator('[data-save]').click();
  await lessonDialog.waitFor({state:'detached'});
  await page.getByText('My lesson',{exact:true}).waitFor();
  await page.evaluate(()=>window.showLibrary('class'));
  await page.locator('[data-create-template]').click();
  const classDialog=page.locator('dialog.classes-node-editor[open]');
  await classDialog.locator('[data-name]').fill('My template');
  await classDialog.locator('[data-save]').click();
  await classDialog.waitFor({state:'detached'});
  await page.getByText('My template',{exact:true}).waitFor();
  await page.evaluate(()=>window.openPicker());
  await page.locator('dialog.unit-library-dialog [data-copy]').click();
  assert.deepEqual(await page.evaluate(()=>window.chosen),{id:'assignment',mode:'copy'});
  await page.route('**/teacher/classes/course/participation',route=>route.fulfill({
    json:[{id:'a',retained:true,authorized:['first','second'],started:['first']}]
  }));
  const split=await page.evaluate(async()=>{
    const {inWorker}=await import('/web/classes-data/preview-transport.js');
    const {instantiateFromLibrary}=await import('/shared/classes-data/library-model.js');
    const entry={id:'lib',library_type:'assignment',title:'Practice',revision:1,tags:[],favorite:false,comments:[],expected_response_format:'video'};
    const item=await instantiateFromLibrary(entry,{mode:'link',allocate:()=> 'a'});
    const node={title:'Class',starts_at:null,ends_at:null,publication_state:'draft'};
    const course={...node,id:'course',timezone:'UTC',units:[{...node,id:'unit',items:[item]}]};
    entry.comments.push({
      id:'prompt',
      owner:{scope:'library',libraryType:'assignment',entryId:'lib',itemId:'lib'},
      authorId:'teacher',
      authorRole:'teacher',
      purpose:'instruction',
      content:{richText:[{type:'p',children:[{type:'text',text:'New instructions'}]}],videos:[]},
      status:'published',
      parentId:null,
      videoInstanceId:null,
      timestampMs:null,
      createdAt:1000,
      updatedAt:1000
    });
    return inWorker({operation:'prepareLibrarySync',input:{course,librariesById:new Map([['lib',entry]]),now:1000}});
  });
  assert.equal(split.sync_ops[0].type,'split');
  assert.equal(split.course.units[0].items[1].group_id,split.sync_ops[0].newId);
  assert.equal(split.course.units[0].items[0].library_id,undefined);
  assert.deepEqual(errors,[]);
});
