import {courses, lessons, assignments, submissions} from './data.js';

const $ = id => document.getElementById(id);
const types = ['lessons','assignments'];
const narrow = matchMedia('(max-width:800px)');
const positions = {tabs:{lessons:0,assignments:0},panes:{lessons:0,assignments:0}};
const initialOpen = () => ({type:'lessons',courseId:'asl101',unitId:'introductions',itemId:lessons[0].id,submissionId:null});
const state = {layout:'tabs',tab:'lessons',open:initialOpen(),collapsed:{lessons:false,assignments:false},browserVisible:true};
const selections = new Map([['lessons:'+state.open.unitId,{...state.open}]]);
let appliedMode = 'tabs';

function node(tag,className,text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('aria-hidden','true');
  const use = document.createElementNS('http://www.w3.org/2000/svg','use');
  use.setAttribute('href','#'+name);svg.append(use);return svg;
}
const escape = text => String(text).replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const collection = type => type==='lessons'?lessons:assignments;
const currentCourse = () => courses.find(course=>course.id===state.open.courseId);
const currentUnit = () => currentCourse().units.find(unit=>unit.id===state.open.unitId);
const unitItems = () => collection(state.open.type).filter(item=>item.unitId===state.open.unitId);
const currentItem = () => collection(state.open.type).find(item=>item.id===state.open.itemId);
function announce(text) {$('announcement').textContent=text;}

function fillLists() {
  for (const type of types) {
    const count = collection(type).length;
    $('tab-'+type+'-count').textContent=count;
    $('pane-'+type+'-count').textContent=count;
    const list = $('list-'+type);
    for (const course of courses) for (const unit of course.units) {
      const entries = collection(type).filter(item=>item.unitId===unit.id);
      if (!entries.length) continue;
      const heading = node('h3','list-group');
      heading.append(node('span','',course.title),document.createTextNode(unit.title));list.append(heading);
      for (const [index,item] of entries.entries()) {
        if (type==='lessons') {
          const card = node('button','content-card lesson-card');
          card.type='button';card.dataset.itemId=item.id;card.dataset.type=type;
          card.setAttribute('aria-pressed','false');
          const copy = node('span','card-copy');
          const preview = node('span','lesson-preview'+(item.format==='text'?' text-preview':''));
          preview.setAttribute('aria-hidden','true');preview.append(icon(item.format==='text'?'text':'play'));
          const meta = node('span','card-meta');
          meta.append(icon(item.format==='text'?'text':'play'),document.createTextNode(item.format==='text'?'Reading lesson':item.duration+' · Video lesson'));
          copy.append(preview,node('span','card-title',item.title),meta);
          card.append(node('span','card-number',index+1),copy);
          card.addEventListener('click',()=>openItem(type,item));list.append(card);
        } else {
          const title = node('h4','assignment-group',item.title);
          title.append(node('small','',item.count+' student submissions'));list.append(title);
          for (const submission of submissions.filter(row=>row.assignmentId===item.id)) {
            const card = node('button','content-card submission-card');
            card.type='button';card.dataset.itemId=item.id;card.dataset.submissionId=submission.id;card.dataset.type=type;
            card.setAttribute('aria-pressed','false');
            const avatar=node('span','student-avatar',submission.initials);avatar.setAttribute('aria-hidden','true');
            const copy=node('span','card-copy');const meta=node('span','card-meta');
            const dot=node('span','review-dot'+(submission.status==='Reviewed'?' done':''));dot.setAttribute('aria-hidden','true');
            meta.append(dot,document.createTextNode(submission.status+' · '+submission.duration));
            copy.append(node('span','card-title',submission.name),meta);card.append(avatar,copy);
            card.addEventListener('click',()=>openItem(type,item,submission));list.append(card);
          }
        }
      }
    }
  }
}

function savePositions() {
  for (const type of types) {
    const list=$('list-'+type);
    if (list.clientHeight && !list.hidden && !$('section-'+type).hidden && state.browserVisible) {
      positions[appliedMode][type]=list.scrollTop;
    }
  }
}
function applyBrowser() {
  const mode = narrow.matches?'tabs':state.layout;
  appliedMode=mode;$('content-browser').dataset.mode=mode;
  $('workspace').classList.toggle('browser-hidden',!state.browserVisible);
  $('sidebar-toggle').setAttribute('aria-expanded',String(state.browserVisible));
  $('sidebar-toggle').setAttribute('aria-label',(state.browserVisible?'Hide':'Show')+' content browser');
  $('browser-tabs').hidden=mode==='panes';
  for (const type of types) {
    const section=$('section-'+type),tab=$('tab-'+type),list=$('list-'+type);
    section.hidden=mode==='tabs' && state.tab!==type;
    section.setAttribute('role',mode==='tabs'?'tabpanel':'region');
    section.setAttribute('aria-labelledby',(mode==='tabs'?'tab-':'heading-')+type);
    const collapsed=mode==='panes' && state.collapsed[type];
    section.classList.toggle('collapsed',collapsed);list.hidden=collapsed;
    tab.setAttribute('aria-selected',String(state.tab===type));tab.tabIndex=state.tab===type?0:-1;
    const collapse=document.querySelector('[data-collapse="'+type+'"]');
    collapse.setAttribute('aria-expanded',String(!collapsed));
    collapse.setAttribute('aria-label',(collapsed?'Expand ':'Collapse ')+type);
    collapse.textContent=collapsed?'+':'−';
    if (!section.hidden && !collapsed) list.scrollTop=positions[mode][type];
  }
  for (const button of document.querySelectorAll('[data-layout]')) button.setAttribute('aria-pressed',String(button.dataset.layout===state.layout));
  $('layout-description').textContent=narrow.matches && state.layout==='panes'
    ? 'On smaller screens, both layouts use tabs with matching breadcrumbs.'
    : state.layout==='tabs'?'Each tab shows its own breadcrumb and remembers your place.'
      :'Both lists stay in view. Scroll each independently, or collapse a pane for more room.';
}
function switchTab(type,focus=false) {
  if (type!==state.open.type) {
    const {courseId,unitId}=state.open;
    const remembered=selections.get(type+':'+unitId);
    const item=collection(type).find(item=>remembered?item.id===remembered.itemId:item.unitId===unitId);
    const submission=remembered && submissions.find(row=>row.id===remembered.submissionId);
    openItem(type,item,submission,{courseId,unitId,reveal:false});
  }
  if (focus) $('tab-'+type).focus({preventScroll:true});
}
function showSelection() {
  for (const card of document.querySelectorAll('.content-card')) {
    const selected = card.dataset.type===state.open.type && card.dataset.itemId===state.open.itemId
      && (state.open.type==='lessons' || card.dataset.submissionId===state.open.submissionId);
    card.classList.toggle('selected',selected);card.setAttribute('aria-pressed',String(selected));
  }
}
function revealSelection() {
  const card=document.querySelector('.content-card.selected');
  if (!card || !state.browserVisible) return;
  const list=$('list-'+state.open.type),bounds=list.getBoundingClientRect(),tile=card.getBoundingClientRect();
  if (tile.top<bounds.top) list.scrollTop-=bounds.top-tile.top+5;
  else if (tile.bottom>bounds.bottom) list.scrollTop+=tile.bottom-bounds.bottom+5;
  positions[appliedMode][state.open.type]=list.scrollTop;
}
function openItem(type,item,submission=null,{courseId=item?.courseId,unitId=item?.unitId,reveal=true}={}) {
  savePositions();
  const selectedSubmission=type==='assignments' && item
    ? submission || submissions.find(row=>row.assignmentId===item.id):null;
  state.open={type,courseId,unitId,itemId:item?.id||null,submissionId:selectedSubmission?.id||null};
  selections.set(type+':'+unitId,{...state.open});
  state.tab=type;state.collapsed[type]=false;
  applyBrowser();renderBreadcrumb();renderStage();showSelection();
  if (reveal) revealSelection();
  $('main-content').scrollTop=0;
  announce(item?'Opened '+item.title+(selectedSubmission?', '+selectedSubmission.name:'')+'.':
    'No '+type+' in '+currentUnit().title+'.');
}
function options(select,items,selected) {
  select.replaceChildren(...items.map(item=>{
    const option=node('option','',item.title);option.value=item.id;return option;
  }));select.value=selected||'';
}
function renderBreadcrumb() {
  const open=state.open;
  options($('class-choice'),courses,open.courseId);
  options($('unit-choice'),currentCourse().units,open.unitId);
  const items=unitItems();
  options($('item-choice'),items.length?items:[{id:'',title:'No '+open.type+' available'}],open.itemId);
  $('item-choice').disabled=!items.length;
  const kind=open.type==='lessons'?'Lesson':'Assignment';
  $('item-kind').textContent=kind;$('item-choice').setAttribute('aria-label',kind);
}
function placeholder(item,submission) {
  return `<div class="video-placeholder" role="img" aria-label="Static ${submission?'student submission':'lesson video'} placeholder, ${escape(submission?.duration||item.duration)}. No video is loaded.">
    <span class="media-tag">${submission?'Student submission':'Teacher lesson'}</span>
    <div class="placeholder-center"><div class="placeholder-mark"><svg aria-hidden="true"><use href="#play"/></svg></div><p>${submission?escape(submission.name):'A little practice, every day.'}</p><small>Video placeholder · Fictional content</small></div>
    <span class="duration">${escape(submission?.duration||item.duration)}</span></div>
    <div class="media-caption"><span><svg aria-hidden="true"><use href="#${submission?'assignment':'book'}"/></svg>${submission?'Submitted for '+escape(item.title):'Posted by your teacher'}</span><span>${submission?'Original submission':'Watch, pause, and practice at your own pace'}</span></div>`;
}
function lessonBody(item) {
  const first=item.id==='introducing-yourself';
  return `${item.format==='video'?placeholder(item):'<div class="text-lesson-banner"><svg aria-hidden="true"><use href="#text"/></svg><div><h2>A moment to read and reflect</h2><p>Text lesson · Go at your own pace</p></div></div>'}
    <article class="lesson-notes"><p class="section-eyebrow">${first?'Start a conversation':'Learn & practice'}</p>
    <h2>${first?'Make your first introduction feel natural.':escape(item.title)}</h2>
    <p>${first?'A good introduction is more than fingerspelling your name. In this lesson, practice a greeting, share your name, and use eye contact and facial expression to make a connection.':'Work through this lesson at a comfortable pace. Notice the handshape, movement, and facial expression, then practice a short exchange with a classmate.'}</p>
    <div class="practice-grid"><div class="practice-card"><span class="practice-number">01</span><div>${first?'Say hello':'Notice the details'}<small>${first?'Start with a comfortable greeting.':'Look for handshape and movement.'}</small></div></div><div class="practice-card"><span class="practice-number">02</span><div>${first?'Share your name':'Try it yourself'}<small>${first?'Fingerspell slowly and clearly.':'Practice at your own pace.'}</small></div></div><div class="practice-card"><span class="practice-number">03</span><div>${first?'Keep it going':'Make a connection'}<small>${first?'Ask your classmate their name.':'Use what you learned in a short exchange.'}</small></div></div></div></article>`;
}
function assignmentBody(item,submission) {
  return `${placeholder(item,submission)}<div class="review-details"><article class="lesson-notes"><p class="section-eyebrow">Assignment brief</p><h2>${escape(item.title)}</h2><p>Record a short signed response using the vocabulary and expressions from this unit. Keep your hands and face visible, use a clear signing space, and take your time.</p></article><section class="lesson-notes" aria-label="Submission details"><p class="section-eyebrow">Submission details</p><div class="detail-row"><span>Student</span><strong>${escape(submission.name)}</strong></div><div class="detail-row"><span>Length</span><strong>${submission.duration}</strong></div><div class="detail-row"><span>Review</span><strong>${submission.status}</strong></div></section></div>`;
}
function renderStage() {
  const item=currentItem(),main=$('main-content');
  const isLesson=state.open.type==='lessons';
  if (!item) {
    main.innerHTML=`<div class="stage-inner empty-state"><div><svg aria-hidden="true"><use href="#${isLesson?'book':'assignment'}"/></svg><h1>No ${state.open.type} here yet.</h1><p>${escape(currentCourse().title)} · ${escape(currentUnit().title)}<br>Choose another unit from the breadcrumb, or browse the other list.</p></div></div>`;
    return;
  }
  const submission=submissions.find(row=>row.id===state.open.submissionId);
  const items=unitItems(),index=items.indexOf(item);
  main.innerHTML=`<div class="stage-inner"><header class="stage-header"><div><p class="eyebrow"><svg aria-hidden="true"><use href="#${isLesson?'book':'assignment'}"/></svg>${isLesson?'Lesson · '+(item.format==='text'?'Read & reflect':'Watch & learn'):'Assignment review'}</p><h1>${escape(isLesson?item.title:submission.name)}</h1><p class="stage-subtitle">${isLesson?escape(currentUnit().title)+' · Lesson '+(index+1)+' of '+items.length:escape(item.title)+' · '+escape(currentCourse().title)}</p></div><span class="stage-badge ${!isLesson && submission.status==='Needs review'?'review-needed':''}">${isLesson?'Teacher lesson':submission.status}</span></header>
    ${isLesson?lessonBody(item):assignmentBody(item,submission)}
    <nav class="lesson-nav" aria-label="${isLesson?'Lesson':'Assignment'} navigation"><button type="button" class="previous" id="previous-item" ${index===0?'disabled':''}><svg aria-hidden="true"><use href="#arrow"/></svg>Previous ${isLesson?'lesson':'assignment'}</button><span>${index+1} of ${items.length} in this unit</span><button type="button" id="next-item" ${index===items.length-1?'disabled':''}>Next ${isLesson?'lesson':'assignment'}<svg aria-hidden="true"><use href="#arrow"/></svg></button></nav></div>`;
  $('previous-item').addEventListener('click',()=>step(-1));$('next-item').addEventListener('click',()=>step(1));
}
function step(direction) {
  const items=unitItems(),item=items[items.indexOf(currentItem())+direction];
  if (!item) return;
  openItem(state.open.type,item);
  const control=$(direction<0?'previous-item':'next-item');
  (control.disabled?$('main-content'):control).focus({preventScroll:true});
}

for (const type of types) {
  $('tab-'+type).addEventListener('click',()=>switchTab(type));
  $('tab-'+type).addEventListener('keydown',event=>{
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    switchTab(event.key==='Home'?'lessons':event.key==='End'?'assignments':types[1-types.indexOf(type)],true);
  });
  document.querySelector('[data-collapse="'+type+'"]').addEventListener('click',()=>{
    savePositions();state.collapsed[type]=!state.collapsed[type];
    if (state.collapsed[type]) state.collapsed[types.find(other=>other!==type)]=false;
    applyBrowser();announce((state.collapsed[type]?'Collapsed ':'Expanded ')+type+'.');
  });
}
for (const button of document.querySelectorAll('[data-layout]')) button.addEventListener('click',()=>{
  savePositions();state.layout=button.dataset.layout;applyBrowser();
  announce((state.layout==='tabs'?'Tabs':'Stacked panes')+' layout selected. Open content unchanged.');
});
$('class-choice').addEventListener('change',event=>{
  const course=courses.find(course=>course.id===event.target.value);
  const unit=course.units.find(unit=>collection(state.open.type).some(item=>item.unitId===unit.id)) || course.units[0];
  const item=collection(state.open.type).find(item=>item.unitId===unit.id);
  openItem(state.open.type,item,null,{courseId:course.id,unitId:unit.id});
});
$('unit-choice').addEventListener('change',event=>{
  const unitId=event.target.value,item=collection(state.open.type).find(item=>item.unitId===unitId);
  openItem(state.open.type,item,null,{courseId:state.open.courseId,unitId});
});
$('item-choice').addEventListener('change',event=>openItem(state.open.type,collection(state.open.type).find(item=>item.id===event.target.value)));
$('sidebar-toggle').addEventListener('click',()=>{savePositions();state.browserVisible=!state.browserVisible;applyBrowser();});
narrow.addEventListener('change',()=>{savePositions();applyBrowser();});
$('reset-demo').addEventListener('click',()=>{
  for (const layout of Object.values(positions)) for (const type of types) layout[type]=0;
  Object.assign(state,{layout:'tabs',tab:'lessons',open:initialOpen(),collapsed:{lessons:false,assignments:false},browserVisible:true});
  selections.clear();selections.set('lessons:'+state.open.unitId,{...state.open});
  applyBrowser();renderBreadcrumb();renderStage();showSelection();$('main-content').scrollTop=0;
  announce('Demo reset. Introducing yourself lesson opened.');
});
fillLists();applyBrowser();renderBreadcrumb();renderStage();showSelection();
