import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, extname} from 'node:path';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'../web');
async function fixture(t,lifecycle=true,participating=false){
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    const stubs={
      '/lifecycle-app-gate.js':'export async function runGuardedLifecycleApp({initialize}){return initialize();}',
      '/cloudflare-storage.js':'export async function probeVideo(){}; export class CloudflareStorage {constructor(){this.mediaSession={ready:Promise.resolve()};}setUser(user){this.user=user;}}'
    };
    try{
      if(stubs[path]){res.setHeader('content-type','text/javascript');res.end(stubs[path]);return;}
      const file=resolve(root,'.'+(path==='/classes'?'/cloud-portal.html':path));
      if(!file.startsWith(root+'/')&&!file.startsWith(root+'\\'))throw new Error('Invalid path');
      res.setHeader('content-type',extname(file)==='.js'?'text/javascript':extname(file)==='.css'?'text/css':'text/html');
      res.end(await readFile(file));
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const installed='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const browser=await chromium.launch({headless:true,...(process.platform==='win32'&&existsSync(installed)?{executablePath:installed}:{})});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:1000}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const user={id:'teacher',display_name:'Teacher',email:'teacher@example.test',default_schedule_timezone:'UTC',default_submission_deadline_time:'17:00'};
  const course=(id,name,extra={})=>({id,name,status:'current',publication_state:'published',created_at:1,schedule_timezone:'UTC',submission_deadline_time:'17:00',submission_settings_configured:true,timing_revision:0,starts_at:null,ends_at:null,members:[],units:[],...extra});
  const courses=[course('current','Current class'),course('draft','Existing draft',{publication_state:'draft'}),course('past','Past class',{status:'past',ends_at:1})];
  let labels=[{id:'label',name:'ASL',revision:0}],memberships=[{label_id:'label',class_id:'current'}];
  let preferences={tab:'current',period:'all',from:'',to:''},revision=0,failNext=false,holdCreate=null,holdPreference=null,dashboardReads=0;
  const writes=[];
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,method=request.method();
    const json=value=>route.fulfill({json:value});
    if(path==='/api/auth/status')return json({user});
    if(/^\/api\/classes\/(current|draft)\/invitation$/.test(path)){
      const code=path.includes('/draft/')?'d'.repeat(32):'c'.repeat(32);
      return json({url:new URL('/invite?code='+code,request.url()).href});
    }
    if(path==='/api/lms/dashboard'){dashboardReads++;return json({user,content_lifecycle_active:lifecycle,classes_teaching:courses,classes_participating:participating?courses.filter(c=>c.publication_state==='published').map(c=>({...c,student_organization:{active:c.id==='current',explicitly_added:false,favorite:false,revision:0}})):[]});}
    if(path==='/api/class-labels')return json({labels,memberships});
    if(path==='/api/class-labels/classes/current/tags'&&method==='PUT'){
      const body=request.postDataJSON();
      const desired=body.tags.map(name=>{let label=labels.find(l=>l.name===name);if(!label){label={id:'tag-'+labels.length,name,revision:0};labels.push(label);}return label.id;});
      memberships=memberships.filter(m=>m.class_id!=='current');memberships.push(...desired.map(label_id=>({label_id,class_id:'current'})));return json({ok:true});
    }
    if(path==='/api/content/class/current/lifecycle'&&method==='GET')return json({item:{...courses[0],kind:'class',title:courses[0].name,lifecycle_revision:0},hierarchy_revision:0,schedule_timezone:'UTC',submission_deadline_time:'17:00',descendants:[],subtree_summary:{class:1}});
    if(path.startsWith('/api/class-organizer-preferences/')){
      if(method==='GET')return json({value:preferences,revision});
      preferences=request.postDataJSON().value;revision++;if(holdPreference)await holdPreference;
      return json({revision});
    }
    if((path==='/api/classes'||path==='/api/units')&&method==='POST'){
      const body=request.postDataJSON();writes.push({path,body});
      if(holdCreate)await holdCreate;
      if(failNext){failNext=false;return route.fulfill({status:503,json:{error:'Temporary create failure'}});}
      const id='created-'+writes.length;
      if(path==='/api/classes')courses.push(course(id,body.name,{created_at:Date.now(),publication_state:'draft'}));
      else courses.find(c=>c.id===body.class_id).units.push({id,title:body.title,publication_state:'draft',position:Date.now(),assignments:[],lessons:[],content_items:[]});
      return json({id});
    }
    return route.fulfill({status:404,json:{error:'Unexpected route: '+path}});
  });
  await page.goto('http://127.0.0.1:'+server.address().port+'/classes'+(participating?'?view=participating':''));
  await page.locator('#dashboard:visible').waitFor();
  return {page,writes,courses,errors,preferences:()=>preferences,reads:()=>dashboardReads,
    fail:()=>{failNext=true;},holdCreate:value=>{holdCreate=value;},holdPreference:value=>{holdPreference=value;}};
}

test('new class switches every organizer tab to Draft immediately and keeps its inline draft through refresh',async t=>{
  const f=await fixture(t),{page,writes}=f;
  const editor=page.locator('#text-dialog'),name=page.getByRole('textbox',{name:'Class name',exact:true});
  for(const tab of ['Published','Inactive','ASL (1)','Draft']){
    if(tab==='ASL (1)')await page.getByRole('button',{name:/^Tags/}).click();
    await page.getByRole('button',{name:tab,exact:true}).click();
    await page.locator('#class-search').fill('No match');
    let release;f.holdPreference(new Promise(done=>{release=done;}));
    await page.locator('#add-class').click();
    try{
      assert.equal(await page.getByRole('button',{name:'Draft',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('#class-search').inputValue(),'');
      assert.equal(await editor.evaluate(el=>el.matches(':modal')),false);
      assert.equal(await editor.evaluate(el=>el.closest('#teaching-classes')!==null),true);
      assert.equal(await name.evaluate(el=>el===document.activeElement),true);
      assert.equal(await editor.getByRole('button',{name:'Create class',exact:true}).isDisabled(),true);
      assert.equal(await page.locator('#class-creation-settings').getAttribute('open'),null);
      assert.equal(writes.length,0,'opening and cancelling never creates a server row');
    }finally{release();f.holdPreference(null);}
    await page.locator('#creation-collapse').click();
    assert.equal(await page.locator('#add-class').evaluate(el=>el===document.activeElement),true);
  }
  await page.locator('#add-class').click();await name.fill('Retained draft');
  const reads=f.reads();await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/api/lms/dashboard')),
    page.evaluate(()=>window.dispatchEvent(new Event('online')))
  ]);
  assert.ok(f.reads()>reads);
  assert.equal(await name.inputValue(),'Retained draft');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'Published',exact:true}).click();
  assert.equal(await name.inputValue(),'Retained draft');
  assert.equal(await page.getByRole('button',{name:'Draft',exact:true}).getAttribute('aria-pressed'),'true');
  for(const width of [1360,375,320]){
    await page.setViewportSize({width,height:900});
    await page.locator('#class-creation-settings summary').click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'creation fits '+width);
    await mkdir(resolve(import.meta.dirname,'../test-results'),{recursive:true});
    await page.screenshot({path:resolve(import.meta.dirname,'../test-results/class-creation-'+width+'.png'),fullPage:true});
    await page.locator('#class-creation-settings summary').click();
  }
  page.once('dialog',dialog=>dialog.accept());await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(writes.length,0);assert.deepEqual(f.errors,[]);
});

test('class and unit creation validate, preserve failed input, prevent duplicate saves and expand the created item',async t=>{
  const f=await fixture(t),{page,writes}=f,editor=page.locator('#text-dialog');
  await page.locator('#add-class').click();
  await page.getByRole('textbox',{name:'Class name',exact:true}).fill('   ');
  assert.equal(await editor.getByRole('button',{name:'Create class',exact:true}).isDisabled(),true);
  await page.getByRole('textbox',{name:'Class name',exact:true}).fill('  New ASL class  ');
  await page.locator('#class-creation-settings summary').click();
  await page.locator('#class-video-retention').selectOption('180');
  await page.locator('#class-scheduled').click();
  await page.locator('#class-period-fields input[type=date]').first().fill('2030-02-02');
  await page.locator('#class-period-fields input[type=date]').last().fill('');
  await editor.getByRole('button',{name:'Create class',exact:true}).click();
  assert.equal(writes.length,0,'scheduled classes require both dates');
  await page.locator('#class-period-fields input[type=date]').last().fill('2030-01-01');
  await editor.getByRole('button',{name:'Create class',exact:true}).click();assert.equal(writes.length,0);
  await page.locator('#class-period-fields input[type=date]').last().fill('2030-06-01');
  f.fail();await editor.getByRole('button',{name:'Create class',exact:true}).click();
  await page.locator('#creation-error:visible').waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Class name',exact:true}).inputValue(),'  New ASL class  ');
  assert.equal(await page.locator('#class-video-retention').inputValue(),'180');
  let release;f.holdCreate(new Promise(done=>{release=done;}));
  await editor.getByRole('button',{name:'Create class',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'Create class',exact:true}).isDisabled(),true);
  await page.evaluate(()=>document.getElementById('text-form').requestSubmit());
  release();f.holdCreate(null);
  const created=page.getByRole('button',{name:'Collapse New ASL class',exact:true});await created.waitFor();
  assert.equal(writes.length,2,'only the explicit retry sends a second create');
  assert.deepEqual(writes[1].body,{name:'New ASL class',video_retention_days:180,starts_at:'2030-02-02',ends_at:'2030-06-01',schedule_timezone:'UTC',submission_deadline_time:'17:00'});
  assert.deepEqual(f.preferences().statuses,['draft']);
  await created.click();
  const card=page.locator('.teaching-class').filter({has:page.getByRole('button',{name:'Expand New ASL class',exact:true})});
  await card.locator('.hierarchy-add-menu > summary').click();
  await card.getByRole('button',{name:'Create new unit',exact:true}).click();
  assert.equal(await editor.evaluate(el=>el.matches(':modal')),false);
  assert.equal(await editor.evaluate(el=>el.closest('.class-expanded-panel')!==null),true);
  assert.equal(await page.getByRole('textbox',{name:'Unit name',exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.getByRole('textbox',{name:'Unit name',exact:true}).fill('Unit one');
  f.fail();await editor.getByRole('button',{name:'Create unit',exact:true}).click();
  await page.locator('#creation-error:visible').waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Unit name',exact:true}).inputValue(),'Unit one');
  await editor.getByRole('button',{name:'Create unit',exact:true}).click();
  await page.getByRole('button',{name:'Collapse Unit one',exact:true}).waitFor();
  assert.deepEqual(writes.at(-1).body,{class_id:'created-2',title:'Unit one'});
  // Reusing the shared dialog must restore the regular assignment interface.
  const unit=page.locator('.teaching-unit').filter({has:page.getByRole('button',{name:'Collapse Unit one',exact:true})});
  assert.equal(await unit.locator('.unit-accordion-row > .hierarchy-row-actions > .hierarchy-add-menu').count(),2);
  await unit.getByLabel('Add assignment',{exact:true}).click();
  await unit.getByRole('button',{name:'Create new assignment',exact:true}).click();
  assert.equal(await editor.evaluate(el=>el.matches(':modal')),false);
  assert.equal(await page.locator('#creation-collapse').isVisible(),false);
  assert.equal(await page.locator('#creation-status').isVisible(),false);
  assert.equal(await page.locator('#class-creation-settings').isVisible(),false);
  assert.equal(await editor.getByRole('button',{name:'Save',exact:true}).isVisible(),true);
  await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.deepEqual(f.errors,[]);
});

test('legacy class filters reveal new classes and units without enabling the lifecycle rollout',async t=>{
  const f=await fixture(t,false),{page}=f,editor=page.locator('#text-dialog');
  await page.locator('[data-class-period=current]').click();
  await page.locator('#add-class').click();
  await page.getByRole('textbox',{name:'Class name',exact:true}).fill('Legacy class');
  await editor.getByRole('button',{name:'Create class',exact:true}).click();
  await page.getByRole('button',{name:'Collapse Legacy class',exact:true}).waitFor();
  assert.equal(await page.locator('[data-class-period=current]').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#class-organizer').isVisible(),false);
  const card=page.locator('.teaching-class').filter({has:page.getByRole('button',{name:'Collapse Legacy class',exact:true})});
  await card.locator('.hierarchy-add-menu > summary').click();
  await card.getByRole('button',{name:'Create new unit',exact:true}).click();
  await page.getByRole('textbox',{name:'Unit name',exact:true}).press('Escape');
  assert.equal(await card.getByRole('button',{name:'Collapse Legacy class',exact:true}).evaluate(el=>el===document.activeElement),true);
  assert.deepEqual(f.errors,[]);
});


test('class status opens its own lifecycle menu and preserves date shortcuts',async t=>{
  const {page,errors}=await fixture(t);
  const row=page.locator('.class-accordion-row').filter({hasText:'Current class'});
  await row.waitFor();
  assert.equal(await row.locator('.lifecycle-row-status').count(),0);
  const status=row.locator('.publication-status-menu > summary');
  assert.equal(await status.isVisible(),true);
  await status.click();
  assert.equal(await row.locator('.publication-status-menu').evaluate(el=>el.open),true);
  assert.equal(await row.locator('.browser-actions').evaluate(el=>el.open),false);
  for(const label of ['Move to Draft','Close for Submission'])assert.equal(await row.getByRole('button',{name:new RegExp('^'+label+':')}).isVisible(),true);
  await page.locator('#class-search').click();
  assert.equal(await row.locator('.publication-status-menu').evaluate(el=>el.open),false);
  await status.focus();await status.press('Enter');
  await row.getByRole('button',{name:/^Move to Draft:/}).click();
  const lifecycleDialog=page.locator('.lifecycle-dialog');
  await lifecycleDialog.waitFor();
  assert.equal(await row.locator('.publication-status-menu').evaluate(el=>el.open),false);
  await lifecycleDialog.getByRole('button',{name:'Cancel',exact:true}).click();
  await status.click();await status.press('Escape');
  assert.equal(await row.locator('.publication-status-menu').evaluate(el=>el.open),false);
  assert.equal(await row.locator('.library-tag-chip').textContent(),'ASL');
  assert.equal(await page.getByText('Manage private labels',{exact:true}).count(),0);
  await row.getByRole('button',{name:'Edit tags'}).click();
  await page.locator('#class-tag-new-tag-input').fill('University A');
  await page.locator('#class-tag-add-tag').click();
  await page.locator('#class-tag-save-tags').click();
  await row.locator('.library-tag-chip').filter({hasText:'University A'}).waitFor();
  assert.deepEqual(await row.locator('.library-tag-chip').allTextContents(),['ASL','University A']);
  await row.getByRole('button',{name:'Edit class period for Current class'}).click();
  const dialog=page.locator('#class-settings-dialog');
  assert.equal(await dialog.isVisible(),true);
  assert.equal(await dialog.locator('[data-embedded-schedule] h3').evaluate(el=>el===document.activeElement),true);
  await dialog.getByText('Published · Start: No start · End: Infinity',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('shared outline exposes columns, compresses expanded headers and supports explicit focus at desktop and mobile',async t=>{
  const {page,courses,errors}=await fixture(t);
  courses[0].units=[{id:'unit-one',title:'Practice unit',publication_state:'published',position:1,starts_at:null,ends_at:null,assignments:[],lessons:[],content_items:[]}];
  await page.reload();
  await page.getByRole('button',{name:'All',exact:true}).click();
  const card=page.locator('.teaching-class').filter({has:page.getByRole('button',{name:'Current class',exact:true})});
  await card.locator('.browser-end-cell').waitFor();
  assert.equal(await card.locator('.browser-status-cell').innerText(),'Published ▾');
  assert.equal(await card.locator('.browser-actions').count(),1);
  await card.getByRole('button',{name:'Current class',exact:true}).click();
  assert.equal(await card.locator('.class-accordion-row > .browser-secondary-metadata').isVisible(),false);
  assert.equal(await card.getByRole('button',{name:'Practice unit',exact:true}).isVisible(),true);
  assert.ok(await page.locator('.teaching-class:visible').count()>1);
  for(const width of [1360,375,320]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await mkdir('test-results/classes-redesign',{recursive:true});
    await page.screenshot({path:`test-results/classes-redesign/teacher-${width}.png`,fullPage:true});
  }
  assert.deepEqual(errors,[]);
});

test('student Add to workspace destination uses the shared outline without teacher commands',async t=>{
  const {page,errors}=await fixture(t,true,true);
  await page.getByRole('button',{name:'All',exact:true}).click();
  assert.equal(await page.locator('.student-class').count(),2);
  assert.equal(await page.locator('.rename-trigger').count(),0);
  assert.equal(await page.getByRole('button',{name:/Manage student access|Publication options/}).count(),0);
  assert.equal(await page.getByRole('checkbox',{name:'Show Past class in workspace'}).isVisible(),true);
  await page.getByRole('button',{name:'Past class',exact:true}).click();
  assert.equal(await page.getByRole('checkbox',{name:'Show Past class in workspace'}).isVisible(),true);
  for(const width of [1360,375,320]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await mkdir('test-results/classes-redesign',{recursive:true});
    await page.screenshot({path:`test-results/classes-redesign/student-page-${width}.png`,fullPage:true});
  }
  assert.deepEqual(errors,[]);
});

test('class add controls are neutral, menu commands have decorative icons and expansion needs no focus action',async t=>{
  const f=await fixture(t),{page}=f;
  const card=page.locator('.teaching-class').filter({has:page.getByRole('button',{name:'Expand Current class',exact:true})});
  await card.waitFor();
  const add=card.getByLabel('Add unit',{exact:true});
  assert.equal(await add.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(255, 255, 255)');
  await add.click();
  const create=card.getByRole('button',{name:'Create new unit',exact:true});
  assert.equal(await create.locator('svg.class-menu-icon[aria-hidden="true"]').count(),1);
  await add.click();
  await card.locator('.browser-actions > summary').click();
  assert.equal(await card.getByRole('button',{name:'Focus class',exact:true}).count(),0);
  const copy=card.getByRole('button',{name:'Copy class',exact:true});
  assert.equal(await copy.locator('svg.class-menu-icon[aria-hidden="true"]').count(),1);
  await card.locator('.browser-actions > summary').click();
  await card.getByRole('button',{name:'Expand Current class',exact:true}).click();
  await page.getByRole('button',{name:'Collapse Current class',exact:true}).waitFor();
  assert.equal(await page.locator('.browser-back').count(),0);
  assert.deepEqual(f.errors,[]);
});


test('invitation copy is present for published and draft classes, with success and clipboard failure feedback',async t=>{
  const {page}=await fixture(t);
  await page.evaluate(()=>{
    window.copied=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.copied.push(value);}}});
  });
  for(const [tab,name,code] of [['Published','Current class','c'],['Draft','Existing draft','d']]){
    await page.getByRole('button',{name:tab,exact:true}).click();
    const card=page.locator('.teaching-class').filter({has:page.getByRole('button',{name:name,exact:true})});
    await card.getByLabel('All actions for '+name,{exact:true}).click();
    await card.getByRole('button',{name:'Copy invitation link',exact:true}).click();
    await page.locator('#message').filter({hasText:'Invitation link copied'}).waitFor();
    const url=await page.evaluate(()=>window.copied.at(-1));
    assert.equal(new URL(url).pathname,'/invite');
    assert.equal(new URL(url).searchParams.get('code'),code.repeat(32));
  }
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('denied');};});
  const draft=page.locator('.teaching-class').filter({has:page.getByRole('button',{name:'Existing draft',exact:true})});
  if(!await draft.locator('.browser-actions').evaluate(el=>el.open))await draft.getByLabel('All actions for Existing draft',{exact:true}).click();
  await draft.getByRole('button',{name:'Copy invitation link',exact:true}).click();
  await page.locator('#message.error').filter({hasText:'Could not copy the invitation link'}).waitFor();
  await draft.getByRole('button',{name:'Edit Existing draft settings'}).click();
  assert.equal(await page.locator('#class-settings-add-emails').count(),0);
});

test('student invitation shows coupon errors, confirms enrollment and links to its class',async t=>{
  const {page,errors}=await fixture(t);
  const code='a'.repeat(32);
  await page.route('**/api/class-invitations/'+code,async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{state:'enroll',class_name:'Invited class'}});
    if(route.request().postDataJSON().coupon!=='123')return route.fulfill({status:400,json:{error:'That coupon code is not valid.'}});
    return route.fulfill({json:{state:'member',class_name:'Invited class',class_id:'joined-class'}});
  });
  await page.goto(new URL('/class-invitation.html?code='+code,page.url()).href);
  await page.getByRole('heading',{name:'Invited class'}).waitFor();
  await page.getByText('Coming soon',{exact:true}).waitFor();
  await page.getByLabel('Coupon code').fill('wrong');
  await page.getByRole('button',{name:'Join class'}).click();
  await page.getByRole('status').filter({hasText:'That coupon code is not valid.'}).waitFor();
  await page.getByLabel('Coupon code').fill('123');
  await page.getByRole('button',{name:'Join class'}).click();
  const open=page.getByRole('link',{name:'Open class'});
  await open.waitFor();
  const target=new URL(await open.getAttribute('href'),page.url());
  assert.equal(target.pathname,'/studio');
  assert.equal(target.searchParams.get('view'),'participating');
  assert.equal(target.searchParams.get('class'),'joined-class');
  assert.deepEqual(errors,[]);
});

test('class footer saves lifecycle schedule and other settings without separate schedule buttons',async t=>{
  const {page,courses,errors}=await fixture(t);
  const course=courses[0], writes=[];
  let lifecycleRevision=0, failSchedule=true, failConfiguration=true;
  await page.route('**/api/content/class/current/lifecycle',async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{item:{...course,kind:'class',title:course.name,lifecycle_revision:lifecycleRevision},hierarchy_revision:lifecycleRevision,schedule_timezone:course.schedule_timezone,submission_deadline_time:course.submission_deadline_time,descendants:[],subtree_summary:{class:1}}});
    const body=route.request().postDataJSON();writes.push({kind:'schedule',body});
    if(failSchedule){failSchedule=false;return route.abort('failed');}
    course.submission_deadline_time=body.schedule.deadline_time;
    course.timing_revision++;lifecycleRevision++;
    return route.fulfill({json:{ok:true}});
  });
  await page.route('**/api/classes/current/configuration',async route=>{
    const body=route.request().postDataJSON();writes.push({kind:'configuration',body});
    if(failConfiguration){failConfiguration=false;return route.fulfill({status:400,json:{error:'Configuration rejected'}});}
    course.video_retention_days=body.video_retention_days;
    return route.fulfill({json:{ok:true}});
  });
  await page.getByRole('button',{name:'Edit Current class settings'}).click();
  const dialog=page.locator('#class-settings-dialog'),schedule=dialog.locator('[data-embedded-schedule]');
  const deadline=schedule.getByLabel('Submission deadline time');
  await deadline.waitFor();
  for(const label of ['Save schedule','Reload schedule'])assert.equal(await dialog.getByRole('button',{name:label,exact:true}).count(),0);
  assert.equal(await dialog.getByRole('heading',{name:'Submission settings',exact:true}).count(),0);
  assert.equal(await dialog.getByText('The server validates parent starts, descendant ends, and protected closures before saving.',{exact:true}).count(),0);
  await deadline.fill('18:00');
  await dialog.locator('#class-settings-retention').selectOption('180');
  const save=dialog.getByRole('button',{name:'Save class',exact:true});
  await save.click();
  await schedule.getByText(/retry the same schedule request/).waitFor();
  assert.deepEqual(writes.map(x=>x.kind),['schedule']);
  assert.equal(await deadline.isDisabled(),true);
  await save.click();
  await dialog.getByText(/Schedule saved. Other class settings could not be saved/).waitFor();
  assert.deepEqual(writes.map(x=>x.kind),['schedule','schedule','configuration']);
  assert.deepEqual(writes[0].body,writes[1].body);
  assert.deepEqual(writes[1].body.schedule,{deadline_time:'18:00'});
  assert.equal(writes[2].body.timing_revision,1);
  assert.equal(writes[2].body.video_retention_days,180);
  await save.click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(writes.map(x=>x.kind),['schedule','schedule','configuration','configuration']);
  assert.equal(course.video_retention_days,180);
  assert.deepEqual(errors,[]);
});

test('teacher unit and content rows share class-style actions and closed status',async t=>{
  const {page,courses,errors}=await fixture(t);
  const lesson={id:'lesson-one',kind:'lesson',title:'Lesson one',publication_state:'published',starts_at:null,ends_at:null};
  const assignment={id:'assignment-one',kind:'assignment',title:'Assignment one',publication_state:'published',closes_at:1};
  courses[0].units=[{id:'unit-one',title:'Practice unit',publication_state:'published',position:1,starts_at:null,ends_at:null,assignments:[assignment],lessons:[lesson],content_items:[lesson,assignment]}];
  await page.reload();
  await page.getByRole('button',{name:'Current class',exact:true}).click();
  const unit=page.locator('.unit-accordion-row').filter({hasText:'Practice unit'});
  const direct=unit.locator(':scope > .hierarchy-row-actions');
  assert.equal(await direct.locator(':scope > .hierarchy-add-menu').count(),2);
  assert.equal(await direct.locator('.browser-actions > summary').innerText(),'More ▾');
  await page.getByRole('button',{name:'Practice unit',exact:true}).click();
  assert.equal(await direct.locator(':scope > .hierarchy-add-menu').count(),2);
  for(const kind of ['class','unit','lesson','assignment']){
    const label=kind[0].toUpperCase()+kind.slice(1);
    const scope=kind==='class'?page.locator('.class-accordion-row').filter({hasText:'Current class'}):kind==='unit'?unit:page.locator('.teacher-content-outline').filter({hasText:label+' one'});
    const icon=scope.locator('.content-kind');
    assert.equal(await icon.count(),1);
    const state=await icon.evaluate((node,type)=>{
      const css=getComputedStyle(node),svg=node.querySelector('svg');
      return {modifier:node.classList.contains('content-kind-'+type),bare:node.classList.contains(type),title:node.title,role:node.getAttribute('role'),label:node.getAttribute('aria-label'),background:css.backgroundColor,padding:css.padding,border:css.borderTopWidth,svgWidth:svg?.getBoundingClientRect().width,fill:svg?.getAttribute('fill')};
    },kind);
    assert.deepEqual(state,{modifier:true,bare:false,title:label,role:'img',label,background:'rgba(0, 0, 0, 0)',padding:'0px',border:'0px',svgWidth:kind==='class'||kind==='unit'?16:18,fill:'none'},kind+' icon must not inherit legacy container styling');
  }
  for(const title of ['Lesson one','Assignment one']){
    const row=page.locator('.teacher-content-outline').filter({hasText:title});
    const status=row.locator('.publication-status-menu > summary');
    assert.equal(await status.isVisible(),true);
    assert.equal(await status.innerText(),title==='Assignment one'?'Closed for submission ▾':'Published ▾');
    await status.click();
    assert.equal(await row.getByRole('button',{name:/^Move to Draft:/}).isVisible(),true);
    await status.press('Escape');
    await row.locator('.browser-actions > summary').click();
    assert.equal(await row.getByRole('button',{name:'Edit',exact:true}).isVisible(),true);
    assert.equal(await row.getByRole('button',{name:/^Delete:/}).isVisible(),true);
    await row.locator('.browser-actions > summary').press('Escape');
  }
  for(const width of [1360,375,320]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  }
  assert.deepEqual(errors,[]);
});
