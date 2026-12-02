import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';

test('inactive picker reuses Classes rows, filters, ordered content and durable preference actions',async t=>{
  const root=resolve('web');
  const server=createServer(async(req,res)=>{
    if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/classes-workspace.css"><link rel="stylesheet" href="/student-workspace.css"><button id="open">Add to workspace</button>');return;}
    const file=resolve(root,'.'+req.url.split('?')[0]);
    if(!file.startsWith(root)){res.writeHead(404).end();return;}
    try{res.setHeader('Content-Type',extname(file)==='.js'?'text/javascript':'text/css');res.end(await readFile(file));}catch{res.writeHead(404).end();}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'chrome'}:{})});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1100,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(async()=>{
    const {openInactiveClassDialog}=await import('/class-browser.js');
    const org=(active,added=false)=>({active,in_workspace:active||added,explicitly_added:added,favorite:false,revision:0});
    const unit={id:'u',title:'Mixed unit',assignments:[{id:'a',title:'Practice response'}],lessons:[{id:'l',title:'First lesson'}],content_items:[{kind:'assignment',id:'a',title:'Practice response'},{kind:'lesson',id:'l',title:'First lesson'}]};
    const courses=[{id:'active',name:'Active course',status:'current',publication_state:'published',units:[],student_organization:org(true)},
      {id:'past',name:'Past course',status:'past',publication_state:'published',starts_at:Date.UTC(2024,0,1),ends_at:Date.UTC(2024,6,1),units:[unit],student_organization:org(false)},
      {id:'future',name:'Future course',status:'future',publication_state:'published',starts_at:Date.now()+86400000,units:[],student_organization:org(false)}];
    window.changes=[];window.failReload=false;
    document.getElementById('open').onclick=()=>{window.picker=openInactiveClassDialog({account:'student',
      request:async path=>path==='/api/class-labels'?{labels:[{id:'ref',name:'Reference',position:0,revision:0}],memberships:[{class_id:'past',label_id:'ref'}],favorites:[]}:{value:null,revision:0},
      loadDashboard:async()=>{if(window.failReload)throw new Error('Refresh unavailable');return {classes_participating:courses};},
      preferenceClient:{mutate:async(c,p)=>{Object.assign(c.student_organization,p,{revision:c.student_organization.revision+1});c.student_organization.in_workspace=c.student_organization.active||c.student_organization.explicitly_added;return c.student_organization;}},
      onChange:(c,p)=>window.changes.push({id:c.id,...p})});};
  });
  await page.locator('#open').click();
  const dialog=page.getByRole('dialog',{name:'Add to workspace'});
  await dialog.getByRole('button',{name:'Past course',exact:true}).waitFor();
  assert.equal(await dialog.getByText('Active course',{exact:true}).count(),0);
  assert.equal(await dialog.getByRole('button',{name:/^(Draft|Publish|Edit|All|Active)$/}).count(),0);
  const names=()=>dialog.locator('.student-class .class-accordion-row .accordion-name-button').allTextContents();
  assert.deepEqual(await names(),['Future course','Past course']);
  await dialog.getByRole('button',{name:'End date',exact:true}).click();
  assert.deepEqual(await names(),['Past course','Future course']);
  const year=String(new Date().getFullYear()-1);
  await dialog.getByRole('button',{name:year,exact:true}).click();
  assert.deepEqual(await names(),['Past course','Future course']);
  assert.equal(await dialog.getByRole('button',{name:year,exact:true}).getAttribute('aria-pressed'),'true');
  await dialog.getByRole('button',{name:'Enter date range'}).click();
  await dialog.locator('.organizer-date-popover input[aria-label="From"]').fill('2024-01-01');
  await dialog.locator('.organizer-date-popover input[aria-label="To"]').fill('2024-12-31');
  await dialog.getByRole('button',{name:'Apply filter'}).click();
  assert.deepEqual(await names(),['Past course']);
  await dialog.getByRole('button',{name:/Clear date filter/}).click();
  assert.deepEqual(await names(),['Past course','Future course']);
  await dialog.getByRole('button',{name:/^Tags/}).click();
  await dialog.getByRole('button',{name:'Reference (1)',exact:true}).click();
  assert.equal(await dialog.locator('article').count(),1);
  await dialog.getByRole('button',{name:'Reference (1)',exact:true}).click();
  await dialog.locator('article').filter({hasText:'Past course'}).getByRole('button',{name:'Favorite class',exact:true}).click();
  await page.waitForFunction(()=>window.changes.length===1);
  await dialog.getByRole('button',{name:'☆ Favorites',exact:true}).click();
  assert.equal(await dialog.locator('article').count(),1);
  assert.equal(await dialog.getByText('Active course',{exact:true}).count(),0);
  await dialog.getByRole('button',{name:'☆ Favorites',exact:true}).click();
  await dialog.getByRole('button',{name:'Past course',exact:true}).click();
  await dialog.getByRole('button',{name:'Mixed unit',exact:true}).click();
  assert.deepEqual(await dialog.locator('.ordered-content-row .content-title').allTextContents(),['Practice response','First lesson']);
  const membership=dialog.getByRole('checkbox',{name:'Show Past course in workspace'});
  await membership.check();await page.waitForFunction(()=>window.changes.length===2);
  assert.equal(await membership.isChecked(),true);
  await page.evaluate(()=>window.failReload=true);
  await membership.uncheck();await page.waitForFunction(()=>window.changes.length===3);
  assert.equal(await dialog.getByRole('alert').textContent(),'Refresh unavailable');
  assert.equal((await page.evaluate(()=>window.changes))[2].explicitly_added,false);
  await page.setViewportSize({width:375,height:850});
  assert.equal(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth+1),true);
  await page.screenshot({path:'test-results/pr198/student-picker-mobile.png'});
  await dialog.getByRole('button',{name:'Done',exact:true}).click();
  assert.equal(await page.locator('#open').evaluate(n=>n===document.activeElement),true);
  assert.deepEqual(errors,[]);
});
