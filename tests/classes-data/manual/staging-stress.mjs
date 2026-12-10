// Manually dispatched staging browser stress test. Only named test fixtures may be deleted.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright';

const origin='https://clipresponse-staging.michelle-boruah.workers.dev';
const secret=String(process.env.STAGING_TEST_AUTH_SECRET||'').trim();
if(!secret)throw Error('Missing STAGING_TEST_AUTH_SECRET environment variable.');
const chrome='C:/Program Files/Google/Chrome/Application/chrome.exe';
const zone='America/New_York';
// Deliberately run the browser in a different timezone from the class.
const browserOptions={acceptDownloads:false,locale:'en-US',timezoneId:'UTC'};
const today=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'numeric'}).formatToParts(new Date());
const part=name=>Number(today.find(p=>p.type===name).value);
const dateAt=(months,day)=>new Date(Date.UTC(part('year'),part('month')-1+months,day,12)).toISOString().slice(0,10);
const shiftDay=(date,days)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
const groups=[
  {name:'Draft',count:6},
  {name:'Current published',count:6,start:dateAt(-1,10),end:dateAt(1,20)},
  {name:'Future published',count:6,start:dateAt(2,10),end:dateAt(4,20)},
  {name:'Recent inactive',count:6,start:dateAt(-4,10),end:dateAt(-2,20)},
  {name:'Historical inactive',count:6,start:dateAt(-16,10),end:dateAt(-14,20)}
];
const prefix='[ClipResponse staging stress]';
const fixtureName=/^\[ClipResponse staging stress\] (Draft|Current published|Future published|Recent inactive|Historical inactive) 0[1-6]$/;
const total=groups.reduce((sum,g)=>sum+g.count,0);
const titleFor=(group,i)=>prefix+' '+group.name+' '+String(i).padStart(2,'0');
const browser=await chromium.launch({headless:true,...(process.platform==='win32'&&existsSync(chrome)?{executablePath:chrome}:{})});
let context=await browser.newContext(browserOptions);
let page=await context.newPage();
const api=[],pageErrors=[];
function observe(page){
  page.on('response',response=>{
    const path=new URL(response.url()).pathname;
    if(path.startsWith('/api/classes-data'))api.push({method:response.request().method(),path,status:response.status()});
  });
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
}
observe(page);
const log=(step,detail={})=>console.log(JSON.stringify({step,...detail}));
const exactText=value=>new RegExp('^'+value.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&')+'$');
const rows=()=>page.locator('article.teaching-class');
const classHeader=card=>card.locator('.class-accordion-row');
const unitHeader=unit=>unit.locator('.unit-accordion-row');
const classNames=()=>page.locator('.class-accordion-row .accordion-name-button');
const row=title=>rows().filter({has:classNames().filter({hasText:exactText(title)})});
const fixtures=()=>rows().filter({has:classNames().filter({hasText:fixtureName})});
const classTitle=card=>classHeader(card).locator('.accordion-name-button').innerText();
const statusFilter=()=>page.getByRole('group',{name:'Class status'});
const waitWrite=async(method,action)=>{
  const response=page.waitForResponse(r=>/^\/api\/classes-data\/teacher\/classes\/[^/]+$/.test(new URL(r.url()).pathname)&&r.request().method()===method,{timeout:30000});
  // Attach both promises immediately so a failed UI action cannot leave an unhandled rejection.
  const [result]=await Promise.all([response,action()]);
  assert.equal(result.status(),200,method+' '+new URL(result.url()).pathname+': '+await result.text());
};
async function selectAll(){
  const all=statusFilter().getByRole('button',{name:'All',exact:true});
  if(await all.getAttribute('aria-pressed')!=='true')await all.click();
}
async function selectStatus(name){
  await selectAll();
  if(name!=='All')await statusFilter().getByRole('button',{name,exact:true}).click();
}
async function waitClean(){
  await page.waitForFunction(()=>
    /^Workspace: (clean|saved)$/.test(document.querySelector('#notice')?.textContent||'')&&
    document.querySelectorAll('.classes-class-badge').length===0,null,{timeout:30000});
  assert.equal(await page.locator('.classes-class-badge').count(),0,'No pending or rejected save');
}
async function ready(){
  await page.goto(origin+'/classes?view=teaching');
  assert.equal(new URL(page.url()).origin,origin);
  assert.equal(new URL(page.url()).pathname,'/classes');
  await page.locator('#account-menu-host').waitFor({state:'visible',timeout:30000});
  await page.getByText('Ready for offline workspace editing (page and assets cached).',{exact:true}).waitFor({timeout:30000});
  await waitClean();
  await page.getByRole('button',{name:'Clear filters',exact:true}).click();
  await selectAll();
}
async function clearExisting(){
  const blocked=[];
  for(let i=0;i<await fixtures().count();i++){
    const card=fixtures().nth(i),title=await classTitle(card);
    const remove=classHeader(card).locator('details.browser-actions button').filter({hasText:exactText('Delete class')});
    if(!await remove.isEnabled())blocked.push(title);
  }
  if(blocked.length)throw Error('Cannot clear existing test classes: '+blocked.join(', '));
  let deleted=0;
  while(await fixtures().count()){
    const card=fixtures().first(),title=await classTitle(card);
    assert.match(title,fixtureName,'Refusing to delete a non-test class');
    const menu=classHeader(card).locator('details.row-menu').filter({hasText:'Delete class'});
    await menu.locator('summary').click();
    const remove=menu.getByRole('button',{name:'Delete class',exact:true});
    assert.equal(await remove.isEnabled(),true,'Cannot delete '+title);
    await waitWrite('DELETE',()=>remove.click());
    await row(title).waitFor({state:'detached'});
    await waitClean();
    deleted++;
    await selectAll();
  }
  assert.equal(await fixtures().count(),0);
  log('deleted-existing-fixtures',{count:deleted});
}
async function createNode(kind,title,open){
  await open();
  const dialog=page.getByRole('dialog',{name:'Create '+kind,exact:true});
  await dialog.getByLabel(kind[0].toUpperCase()+kind.slice(1)+' name',{exact:true}).fill(title);
  await waitWrite('POST',()=>dialog.getByRole('button',{name:'Create '+kind,exact:true}).click());
  await dialog.waitFor({state:'detached'});
  await waitClean();
}
async function createClass(title){
  await createNode('class',title,()=>page.getByRole('button',{name:'Create class',exact:true}).click());
  await selectAll();
  await row(title).waitFor();
}
async function expand(toggle){
  if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
}
async function createContent(title){
  const card=row(title),unitTitle=title+' unit';
  await expand(classHeader(card).locator('.accordion-toggle'));
  const unitMenu=classHeader(card).locator('.hierarchy-add-menu');
  await createNode('unit',unitTitle,async()=>{
    await unitMenu.locator('summary').click();
    await unitMenu.getByRole('button',{name:'Create new unit',exact:true}).click();
  });
  const unit=card.locator('section.teaching-unit').filter({hasText:unitTitle});
  await unit.waitFor();
  await expand(unitHeader(unit).locator('.accordion-toggle'));
  for(const kind of ['assignment','lesson']){
    const menu=unitHeader(unit).locator('.hierarchy-add-menu').filter({hasText:'Create new '+kind});
    await createNode(kind,title+' '+kind,async()=>{
      await menu.locator('summary').click();
      await menu.getByRole('button',{name:'Create new '+kind,exact:true}).click();
    });
    await unit.locator('.ordered-content-group').filter({hasText:title+' '+kind}).waitFor();
  }
}
// Date inputs are hidden by the current UI. Drive the visible calendar buttons.
const displayDay=date=>new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));
const displayMonth=date=>new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(date.slice(0,7)+'-01T12:00:00Z'));
const trigger=(dialog,side)=>dialog.locator('.schedule-calendar-trigger').nth(side==='start'?0:1);
async function openDay(dialog,side,date){
  const button=trigger(dialog,side);
  if(await button.getAttribute('aria-expanded')!=='true')await button.click();
  const panel=dialog.locator('.schedule-calendar');
  await panel.waitFor({state:'visible'});
  const month=panel.locator('.schedule-calendar-header strong'),target=date.slice(0,7);
  for(let i=0;i<36;i++){
    const text=await month.innerText();
    if(text===displayMonth(date)){
      // A day may include a parent-boundary marker or a blocked-date explanation.
      const label=displayDay(date);
      return panel.getByRole('button',{name:new RegExp(exactText(label).source.slice(0,-1)+'(?:,|$)')});
    }
    const current=new Date(Date.parse('1 '+text+' UTC')).toISOString().slice(0,7);
    const nav=panel.getByRole('button',{name:current<target?'Next month':'Previous month',exact:true});
    assert.equal(await nav.isEnabled(),true,'Calendar cannot navigate to '+target);
    await nav.click();
  }
  throw Error('Calendar navigation exceeded 36 months: '+date);
}
async function chooseDate(dialog,side,date){
  const day=await openDay(dialog,side,date);
  assert.equal(await day.count(),1,'Expected one calendar day for '+date);
  assert.notEqual(await day.getAttribute('aria-disabled'),'true','Date unexpectedly blocked: '+date);
  await day.click();
  assert.ok((await trigger(dialog,side).innerText()).includes(displayDay(date)),'Calendar displays '+date);
}
async function saveDialog(dialog){
  const done=dialog.getByRole('button',{name:'Done',exact:true});
  assert.equal(await done.isEnabled(),true,'Valid schedule must be saveable');
  await waitWrite('POST',()=>done.click());
  await dialog.waitFor({state:'detached'});
  await waitClean();
}
async function scheduleClass(title,start,end){
  await classHeader(row(title)).getByRole('button',{name:'Edit class '+title,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Edit class',exact:true});
  await dialog.getByLabel('Timezone',{exact:true}).selectOption(zone);
  await chooseDate(dialog,'start',start);
  await chooseDate(dialog,'end',end);
  await saveDialog(dialog);
}
async function verifyScheduleControls(title,start,end){
  const card=row(title);
  await expand(classHeader(card).locator('.accordion-toggle'));
  const unit=card.locator('section.teaching-unit');
  await expand(unitHeader(unit).locator('.accordion-toggle'));
  const assignment=unit.locator('.ordered-content-group').filter({hasText:title+' assignment'});
  const lesson=unit.locator('.ordered-content-group').filter({hasText:title+' lesson'});
  assert.equal(await unitHeader(unit).locator('.classes-outline-inheritance').innerText(),'Same as class');
  for(const item of [assignment,lesson])assert.equal(await item.locator('.classes-outline-inheritance').innerText(),'Same as unit');
  await unitHeader(unit).getByRole('button',{name:'Edit unit '+title+' unit',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Edit unit',exact:true});
  for(const side of ['start','end'])assert.ok((await trigger(dialog,side).innerText()).includes('Same as class'));
  for(const [side,date,reason] of [['start',shiftDay(start,-1),'starts'],['end',shiftDay(end,1),'ends']]){
    const blocked=await openDay(dialog,side,date);
    assert.equal(await blocked.getAttribute('aria-disabled'),'true','Invalid child date must be blocked');
    const tooltip=await blocked.getAttribute('title');
    assert.match(tooltip,new RegExp('Blocked because the parent class '+reason+' on'));
    assert.ok(!tooltip.includes(title),'Tooltip must omit the class title');
    await dialog.getByRole('button',{name:'Close calendar',exact:true}).click();
  }
  // Equal boundaries must work, and changing one date must not move the other.
  await chooseDate(dialog,'start',start);
  assert.ok((await trigger(dialog,'end').innerText()).includes(displayDay(end)));
  await chooseDate(dialog,'end',end);
  await saveDialog(dialog);
  assert.equal(await unitHeader(unit).locator('.classes-outline-inheritance').count(),0);
  await classHeader(card).getByRole('button',{name:'Edit class '+title,exact:true}).click();
  const parent=page.getByRole('dialog',{name:'Edit class',exact:true});
  const blockedParent=await openDay(parent,'start',shiftDay(start,1));
  assert.equal(await blockedParent.getAttribute('aria-disabled'),'true','Parent start cannot pass explicit child start');
  assert.match(await blockedParent.getAttribute('title'),/Blocked because one of the units starts on/);
  await parent.getByRole('button',{name:'Close calendar',exact:true}).click();
  await parent.getByRole('button',{name:'Cancel',exact:true}).click();
  await assignment.getByRole('button',{name:'Edit assignment '+title+' assignment',exact:true}).click();
  const edit=page.getByRole('dialog',{name:'Edit assignment',exact:true});
  await edit.getByLabel('Grace period (calendar days)').fill('7');
  const due=edit.locator('.classes-deadline-stat').filter({hasText:'Due date'}).locator('.classes-stat-value');
  const cutoff=edit.locator('.classes-deadline-stat').filter({hasText:'Final submission date'}).locator('.classes-stat-value');
  assert.ok((await due.innerText()).includes(displayDay(end)),'Inherited due date must remain unchanged');
  assert.ok((await cutoff.innerText()).includes(displayDay(shiftDay(end,7))),'Grace can extend past parent end');
  await saveDialog(edit);
  log('verified-schedule-controls',{title,zone,browserZone:browserOptions.timezoneId});
}
async function publishClass(title){
  const card=row(title);
  const menu=classHeader(card).locator('details.browser-actions');
  await menu.locator('summary').click();
  await waitWrite('POST',()=>menu.getByRole('button',{name:'Publish All',exact:true}).click());
  await selectAll();
  await classHeader(row(title)).locator('summary[data-publication-state=published]').waitFor();
  await waitClean();
}
async function verify(){
  // New context keeps login cookies, but not IndexedDB or cached application assets.
  const storageState=await context.storageState();
  await context.close();
  context=await browser.newContext({...browserOptions,storageState:{cookies:storageState.cookies,origins:[]}});
  page=await context.newPage();
  observe(page);
  await ready();
  assert.equal(await fixtures().count(),total,'All view should show every generated fixture');
  for(const group of groups){
    const matching=fixtures().filter({hasText:prefix+' '+group.name+' '});
    assert.equal(await matching.count(),group.count,group.name);
    for(let i=1;i<=group.count;i++){
      const title=titleFor(group,i),card=row(title),published=group.name!=='Draft',inactive=group.name.endsWith('inactive');
      assert.equal(await card.count(),1,title);
      assert.equal(await classHeader(card).locator('summary[data-publication-state]').getAttribute('data-publication-state'),published?'published':'draft',title);
      assert.equal(await card.evaluate(node=>node.classList.contains('is-archived')),inactive,title);
      await expand(classHeader(card).locator('.accordion-toggle'));
      const unit=card.locator('section.teaching-unit').filter({hasText:title+' unit'});
      assert.equal(await unit.count(),1,title+': one unit');
      await expand(unitHeader(unit).locator('.accordion-toggle'));
      assert.equal(await unit.locator('.ordered-content-group').count(),2,title+': assignment and lesson');
      for(const kind of ['assignment','lesson']){
        const item=unit.locator('.ordered-content-group').filter({hasText:title+' '+kind});
        assert.equal(await item.count(),1,title+': '+kind);
        assert.equal(await item.locator('summary[data-publication-state]').getAttribute('data-publication-state'),published?'published':'draft');
      }
      assert.equal(await unitHeader(unit).locator('summary[data-publication-state]').getAttribute('data-publication-state'),published?'published':'draft');
      if(inactive){
        assert.equal(await classHeader(card).locator('.accordion-name-button').isDisabled(),true,'Ended class is read-only');
        assert.equal(await classHeader(card).locator('details.browser-actions button').filter({hasText:exactText('Delete class')}).isEnabled(),true,'Ended test class can still be deleted');
      }
    }
  }
  for(const [name,expected] of [['Draft',groups.slice(0,1)],['Published',groups.slice(1,3)],['Inactive',groups.slice(3)]]){
    await selectStatus(name);
    assert.equal(await fixtures().count(),expected.reduce((sum,g)=>sum+g.count,0),name+' filter');
    for(const group of expected)assert.equal(await fixtures().filter({hasText:prefix+' '+group.name+' '}).count(),group.count,group.name);
  }
  assert.deepEqual(pageErrors,[],'No browser page errors');
  log('verified',{classes:total,units:total,assignments:total,lessons:total,inactive:12,
    apiRequests:api.length,reads:api.filter(r=>r.method==='GET').length,
    writes:api.filter(r=>r.method==='POST'||r.method==='DELETE').length});
}
try{
  const auth=await context.request.post(origin+'/api/auth/test-session',{
    headers:{Authorization:'Bearer '+secret},data:{user:'teacher'}
  });
  assert.equal(auth.status(),200,'Staging test sign-in failed ('+auth.status()+'): '+await auth.text());
  await ready();
  await clearExisting();
  for(const group of groups){
    for(let i=1;i<=group.count;i++){
      const title=titleFor(group,i);
      await createClass(title);
      await createContent(title);
      if(group.start)await scheduleClass(title,group.start,group.end);
      if(group.name==='Current published'&&i===1)await verifyScheduleControls(title,group.start,group.end);
      if(group.name!=='Draft')await publishClass(title);
    }
    log('created-group',{name:group.name,count:group.count});
  }
  await verify();
}catch(error){
  log('failed',{message:error.message,visibleClasses:await rows().count(),pageErrors,apiRequests:api.length});
  process.exitCode=1;
}finally{
  await context.request.post(origin+'/api/auth/logout').catch(()=>{});
  await browser.close();
}
