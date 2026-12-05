import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {classes2ScheduleFields,classes2ScheduleRange} from '../../../web/schedule-summary.js';
import {browserScheduleCell} from '../../../web/class-browser.js';
import {scheduleDate} from '../../../web/schedule-dates.js';
import {applyCommand,renderWorkspace} from '../../../web/classes-data/render-model.js';
const html=readFileSync(new URL('../../../web/classes2.html',import.meta.url),'utf8');
const entry=readFileSync(new URL('../../../web/classes-data/preview.js',import.meta.url),'utf8');
test('Classes 2 loads shared Classes presentation without legacy portal bootstrap',()=>{
  for(const file of ['cloud-portal.css','classes-workspace.css','teaching-library.css','lifecycle-ui.css','media-sync.css','video-interface.css','student-workspace.css'])assert.ok(html.includes(file));
  assert.match(html,/class="cloud-portal cloud-classes-mode classes2-preview"/);
  assert.match(html,/id="class-organizer"/);
  assert.match(html,/id="teaching-classes"/);
  assert.doesNotMatch(html,/src="[^"]*cloud-portal\.js/);
  assert.match(entry,/createClassOrganizer/);
  assert.match(entry,/renderBrowserRows/);
  assert.match(entry,/openNodeEditor/);
  const scheduleView=readFileSync(new URL('../../../web/classes-data/views/schedule-section.js',import.meta.url),'utf8');
  assert.match(scheduleView,/createSliderPeriod/);
});
test('Experimental entry only uses the isolated transport and adapter for writes',()=>{
  assert.doesNotMatch(entry,/\bfetch\s*\(/);
  assert.match(entry,/await adapter\.edit\(value\)/);
  assert.match(entry,/adapter\.save\(\)/);
  assert.match(entry,/writes=status\.writes_available===true/);
  assert.match(entry,/Unsupported Classes 2 operation/);
});

test('Classes2 activates the exact shared Classes CSS scope and control hooks',()=>{
  const original=readFileSync(new URL('../../../web/cloud-portal.html',import.meta.url),'utf8');
  const portal=readFileSync(new URL('../../../web/cloud-portal.js',import.meta.url),'utf8');
  const styles=s=>[...s.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m=>m[1].replace(/^\.\//,'/'));
  assert.deepEqual(styles(html).filter(p=>p!=='/classes2.css'),styles(original));
  assert.match(portal,/classList\.add\('cloud-classes-mode'\)/);
  assert.match(html,/<body class="[^"]*\bcloud-classes-mode\b/);
  assert.match(entry,/browser-status-target/);
  assert.match(entry,/dataset\.publicationState/);
  assert.match(entry,/['"]chevron['"]/);
  const css=readFileSync(new URL('../../../web/classes2.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/\.classes-toolbar\s*\{/);
});

test('Classes2 retains the rename pencil on expanded rows and restores controls after a server action',()=>{
  const css=readFileSync(new URL('../../../web/classes2.css',import.meta.url),'utf8');
  assert.match(css,/body\.cloud-classes-mode\.classes2-preview \.browser-expanded-row \.rename-trigger\{display:inline-flex/);
  assert.match(entry,/finally\{busy=false;savingWorkspace=false;renderControls\(\);renderRows\(\);\}/);
  assert.match(entry,/writes&&latest\?\.editable&&!busy&&!comparison/);
  assert.match(entry,/'rename-trigger',!enabled/);
});

test('Classes2 outer schedule labels use the published start immediately, including expanded branches',()=>{
  const timezone='America/New_York',now=Date.UTC(2026,11,5,2,11,42,123);
  const common={publication_state:'draft',starts_at:null,ends_at:null};
  const workspace={classes:[{...common,id:'c',title:'Class',timezone,units:[{...common,id:'u',title:'Unit',items:[{...common,id:'l',type:'lesson',title:'Lesson'},{...common,id:'a',type:'assignment',title:'Assignment',due_at:null}]}]}]};
  for(const [kind,id] of [['class','c'],['unit','u'],['lesson','l'],['assignment','a']]){
    const next=applyCommand(workspace,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now}).workspace;
    const c=renderWorkspace(next).classes_teaching[0],u=c.units[0];
    const row=kind==='class'?c:kind==='unit'?u:u.content_items.find(i=>i.id===id);
    assert.equal(classes2ScheduleRange(kind,row,timezone,'en-US'),'Dec 4, 2026 to '+(kind==='assignment'?'No due date':'No end date'));
    assert.equal(row.starts_at,now);
    const fields=classes2ScheduleFields(kind,row,c);
    assert.equal(fields.start,now);
    assert.equal(fields.timezone,timezone);
    assert.equal(scheduleDate(fields.start,fields.timezone),'2026-12-04');
    assert.equal(fields.endKey,kind==='assignment'?'due_at':'ends_at');
    assert.equal(classes2ScheduleRange(kind,{...row,starts_at:null},timezone,'en-US'),'Set dates');
    const dated=applyCommand(workspace,{type:'patch',target_id:id,fields:{starts_at:now+86400000}}).workspace;
    const published=applyCommand(dated,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now}).workspace;
    const pc=renderWorkspace(published).classes_teaching[0],pu=pc.units[0];
    const scheduled=kind==='class'?pc:kind==='unit'?pu:pu.content_items.find(i=>i.id===id);
    assert.equal(scheduled.starts_at,now+86400000);
    assert.match(classes2ScheduleRange(kind,scheduled,timezone,'en-US'),/^Dec 5, 2026 to /);
    const republished=applyCommand(applyCommand(next,{type:'lifecycle',target_id:id,operation:'draft'}).workspace,{type:'lifecycle',target_id:id,operation:'publish'},{now:()=>now+86400000}).workspace;
    const rc=renderWorkspace(republished).classes_teaching[0],ru=rc.units[0];
    const repeated=kind==='class'?rc:kind==='unit'?ru:ru.content_items.find(i=>i.id===id);
    assert.equal(repeated.starts_at,now);
    assert.equal(classes2ScheduleRange(kind,repeated,timezone,'en-US'),classes2ScheduleRange(kind,row,timezone,'en-US'));
  }
  for(const target_id of ['c','u']){
    const published=applyCommand(workspace,{type:'lifecycle',target_id,operation:'publish_all'},{now:()=>now}).workspace;
    const c=renderWorkspace(published).classes_teaching[0],u=c.units[0];
    const affected=target_id==='c'?[c,u,...u.content_items]:[u,...u.content_items];
    assert.ok(affected.every(node=>node.starts_at===now));
    if(target_id==='u')assert.equal(c.starts_at,null);
  }
  const end=Date.UTC(2026,11,12,5);
  assert.equal(classes2ScheduleRange('unit',{starts_at:now,ends_at:end},timezone,'en-US'),'Dec 4, 2026 to Dec 11, 2026');
  assert.equal(classes2ScheduleRange('assignment',{starts_at:now,due_at:end,closes_at:end+86400000},timezone,'en-US'),'Dec 4, 2026 to Dec 11, 2026 (due)');
  assert.match(entry,/renderBrowserRows\([^\n]+preserveScheduleLabels:true/);
  const browser=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');
  assert.match(browser,/preserveScheduleLabels\?lifecycle\?\.querySelector\('\.schedule-date-button'\)/);
  assert.match(browser,/browserScheduleCell\(date\)/);
  assert.match(browser,/browserScheduleCell\(preserveScheduleLabels&&!student\?period:null\)/);
  assert.equal([...entry.matchAll(/classes2ScheduleRange\(/g)].length,1,'one schedule formatter call for every node');
  const scheduleView=readFileSync(new URL('../../../web/classes-data/views/schedule-section.js',import.meta.url),'utf8');
  assert.match(scheduleView,/schedule=classes2ScheduleFields\(kind,item,course\)/);
  const css=readFileSync(new URL('../../../web/classes2.css',import.meta.url),'utf8');
  assert.match(css,/\.classes2-preview \.browser-expanded-row>\.browser-end-cell\{display:block\}/);
});

test('shared schedule cell preserves the original clickable control and label',()=>{
  const previous=globalThis.document;
  try{
    globalThis.document={createElement:tag=>({tagName:tag,children:[],append(node){this.children.push(node);}})};
    for(const kind of ['class','unit','lesson','assignment']){
      const date={textContent:classes2ScheduleRange(kind,{starts_at:Date.UTC(2026,11,5)},'UTC','en-US'),disabled:false,onclick:()=>kind};
      const cell=browserScheduleCell(date);
      assert.equal(cell.className,'browser-end-cell');
      assert.equal(cell.children.length,1);
      assert.equal(cell.children[0],date);
      assert.equal(cell.children[0].onclick(),kind);
    }
  }finally{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}
});

test('Classes2 names edit while only the dedicated chevrons toggle branch expansion',()=>{
  const names=entry.slice(entry.indexOf('function nameControl('),entry.indexOf('function branchRow('));
  const branches=entry.slice(entry.indexOf('function branchRow('),entry.indexOf('function contentRow('));
  assert.match(names,/button\(item\.title\|\|item\.name,open,[^\n]+,!enabled\)/);
  assert.doesNotMatch(names,/aria-expanded/);
  assert.match(branches,/button\('',toggle,'accordion-toggle'\)/);
  assert.match(branches,/const open=\(\)=>\{if\(enabled\)editDialog\(\{kind,item,course\}\);\}/);
  assert.match(branches,/nameControl\(kind,item,open,enabled,true\)/);
  assert.match(branches,/Expand to show /);
  assert.match(branches,/Collapse to hide /);
  assert.match(branches,/kind==='class'\?'units':'lessons and assignments'/);
  assert.match(entry,/contents\.id='unit-panel-'\+u\.id/);
  const browser=readFileSync(new URL('../../../web/class-browser.js',import.meta.url),'utf8');
  assert.match(browser,/expander\?\.getAttribute\('aria-expanded'\)\?\?title\?\.getAttribute\('aria-expanded'\)/);
});
