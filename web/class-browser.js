import {classEndDate,classStartDate,nearestClassYear} from './class-organization.js';
import {orderClassesNewestFirst,searchTeachingClasses} from './cloud-portal-order.js';
import {cloneHtmlTemplate} from './classes-data/views/controls.js';
import {reconcileChildren,reconcileClassEntries} from './classes-render-reconcile.js';

const periods=new Set(['current','past','future','archived','draft','inactive']);
const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;};
const button=(text,action,cls='secondary')=>{const node=el('button',cls,text);node.type='button';node.onclick=action;return node;};
const focus=(node,key)=>{node.dataset.classFocusKey=key;return node;};
const mark=(node,match)=>{if(match)node.classList.add('class-search-match');};
export function browserResults(courses,query,tagNames=()=>[],allowedPeriods=periods,{preserveClassOrder=true}={}){
  return searchTeachingClasses(orderClassesNewestFirst(courses,{preserveClassOrder}),allowedPeriods,query);
}
export function browserSortHeader(organizer,level){
  const row=cloneHtmlTemplate('organizer-sort-header-template');row.setAttribute('aria-label','Sort '+level);
  const selected=organizer.sortFor(level);
  for(const [key,label] of [['name','Name'],['date',level==='content'?'Due / end':level==='classes'?'Schedule':'End date'],['status','Status']]){
    const active=selected.key===key;
    const control=row.querySelector('[data-sort="'+key+'"]');
    control.textContent=label+(active?(selected.direction==='asc'?' ↑':' ↓'):'');control.onclick=()=>organizer.setSort(level,key);
    control.setAttribute('aria-label',(level==='classes'&&key==='date'?'Sort by end date':label)+(active?', '+(selected.direction==='asc'?'ascending':'descending'):''));
    control.setAttribute('aria-pressed',String(active));
  }
  return row;
}
// Shared content-type glyphs for teacher and student hierarchy rows.
export function contentKindIcon(kind){
  const type=['class','unit','lesson'].includes(kind)?kind:'assignment';
  return cloneHtmlTemplate('hierarchy-icon-'+type+'-template');
}

// Decorative line icons preserve the original accessible label and command handler.
function menuIconKey(label){
  const text=label.trim().toLowerCase();
  if(text.startsWith('submission at')||text==='set submission deadline')return 'clock';
  if(text==='edit'||text.startsWith('edit '))return text.includes('tags')?'tag':'edit';
  if(text==='student access')return 'users';
  if(text==='copy invitation link')return 'link';
  if(text.startsWith('copy '))return 'copy';
  if(text.startsWith('download '))return 'download';
  if(text==='publish all')return 'all';
  if(text.startsWith('publish'))return 'publish';
  if(text.includes('draft'))return 'draft';
  if(text.startsWith('close for submission'))return 'close';
  if(text.startsWith('delete'))return 'delete';
  if(text==='schedule')return 'calendar';
  if(text.startsWith('create new'))return 'plus';
  if(text.includes('library'))return 'library';
  if(text==='slide recorder')return 'video';
  if(text.startsWith('import '))return 'import';
  return null;
}
export function decorateMenuIcons(root){
  for(const control of root.querySelectorAll('.row-menu-options button,.row-menu-options a,.teaching-menu nav button,.teaching-menu nav a')){
    if(control.querySelector(':scope > .class-menu-icon'))continue;
    const icon=menuIconKey(control.textContent);
    if(!icon)continue;
    control.prepend(cloneHtmlTemplate('hierarchy-menu-icon-'+icon+'-template'));
  }
}

const browserRenderState=new WeakMap();
export function renderBrowserRows(host,results,renderRow,{preserveScheduleLabels=false,studentOutline=false,signatureFor=null,scope=null,renderHeader=null,headerKey=null,emptyMessage=null}={}){
  host.classList.toggle('student-browser',studentOutline||results.some(match=>!!match.course.student_organization));
  const active=host.contains(document.activeElement)?document.activeElement:null;
  const key=active?.dataset.classFocusKey;
  const old=browserRenderState.get(host);
  const previous=old?.renderer===renderRow&&old.scope===scope&&old.studentOutline===studentOutline&&old.preserveScheduleLabels===preserveScheduleLabels?old:null;
  const {entries,nodes}=reconcileClassEntries(previous?.entries||new Map(),results,{signatureFor,build:match=>{
    const row=renderRow(match);
    row.dataset.classEndYear=classEndDate(match.course).slice(0,4);
    if(!studentOutline)decorateBrowserBranch(row,match.course,{preserveScheduleLabels});
    decorateMenuIcons(row);
    return row;
  }});
  let header=null,empty=null;
  if(results.length&&renderHeader){
    header=previous?.header&&headerKey!=null&&previous.headerKey===headerKey?previous.header:renderHeader();
    nodes.unshift(header);
  }
  if(!results.length&&emptyMessage!=null){
    empty=previous?.empty&&previous.emptyMessage===emptyMessage?previous.empty:el('p','empty-card',emptyMessage);
    nodes.push(empty);
  }
  reconcileChildren(host,nodes);
  browserRenderState.set(host,{renderer:renderRow,scope,studentOutline,preserveScheduleLabels,entries,header,headerKey,empty,emptyMessage});
  if(active&&document.activeElement!==active){
    if(host.contains(active))active.focus({preventScroll:true});
    else if(key)[...host.querySelectorAll('[data-class-focus-key]')].find(node=>node.dataset.classFocusKey===key)?.focus({preventScroll:true});
  }
}
// Move existing controls rather than cloning commands or their handlers.
function browserActionMenu(actions,lifecycle,item){
  const menu=cloneHtmlTemplate('hierarchy-menu-template');menu.classList.add('browser-actions');
  const summary=menu.querySelector('summary');summary.textContent='More ▾';summary.setAttribute('aria-label','All actions for '+(item.name||item.title));
  const options=menu.querySelector('.row-menu-options');
  const candidates=[...actions.children,...(lifecycle?[...lifecycle.querySelector('.lifecycle-primary-actions').children]:[])];
  for(const control of candidates){
    if(control.classList.contains('publication-status-menu')||control.classList.contains('lifecycle-state-indicator')||control.classList.contains('hierarchy-add-menu'))continue;
    if(control.tagName==='DETAILS'&&control.classList.contains('row-menu')){
      options.append(...control.querySelector('.row-menu-options').children);control.remove();
    }else options.append(control);
  }
  actions.append(menu);
  menu.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();menu.open=false;summary.focus();}});
  return menu;
}

// One cell mounts the existing schedule control without cloning or replacing its label.
export function browserScheduleCell(control){
  const cell=cloneHtmlTemplate('hierarchy-end-cell-template');
  if(control)cell.append(control);
  return cell;
}

export function browserStudentsCell(control=null){
  const cell=cloneHtmlTemplate('hierarchy-students-cell-template');
  cell.append(control||cloneHtmlTemplate('hierarchy-students-empty-template'));
  return cell;
}

// A read-only outline is already laid out by the student adapter. The cells
// use the same schedule/status/action vocabulary as the teacher outline.
export function studentOutlineCells(row,{name,schedule,status,actions,metadata=null}){
  row.classList.add('browser-outline-row','classes-student-outline');
  name.classList.add('browser-name-cell');
  const end=browserScheduleCell(schedule);
  const state=cloneHtmlTemplate('hierarchy-status-cell-template');state.append(status);
  row.append(name,end,state,actions);
  if(metadata){
    metadata.classList.add('browser-secondary-metadata');
    row.append(metadata);
  }
  return row;
}

// Content rows use the same live status disclosure and action menu as their parents.
export function decorateTeacherContentRow(row,item,name,open){
  const lifecycle=row.querySelector('.content-lifecycle-controls');
  if(!lifecycle)return;
  const date=lifecycle.querySelector('.schedule-date-button');
  const status=lifecycle.querySelector('.publication-status-menu');
  const actions=cloneHtmlTemplate('hierarchy-actions-template');
  const badge=row.querySelector('.content-badge');if(badge)name.append(badge);
  const edit=button('Edit',open);edit.classList.add('primary');actions.append(edit);
  for(const control of [...row.children])if(control.tagName==='BUTTON')actions.append(control);
  const existingStudents=row.querySelector(':scope > .browser-students-cell');
  const access=existingStudents?null:(row.querySelector('.classes-access-trigger')||name.querySelector('.classes-access-trigger'));
  const studentsCell=existingStudents||browserStudentsCell(access);
  const end=browserScheduleCell(date);
  const statusCell=cloneHtmlTemplate('hierarchy-status-cell-template');if(status)statusCell.append(status);
  browserActionMenu(actions,lifecycle,item);
  lifecycle.remove();
  row.classList.add('teacher-content-outline');
  row.prepend(name,studentsCell,end,statusCell,actions);
}
// Shared presentation only. Commands retain their existing permission checks,
// revision fences and handlers in the teacher/student adapters.
export function decorateBrowserBranch(card,course,{preserveScheduleLabels=false}={}){
  const decorate=(box,item,kind)=>{
    const row=box.querySelector(':scope > .accordion-row');if(!row)return;
    const title=row.querySelector('.accordion-name-button');
    // Expansion belongs to the expander, not the name's edit action. Fall back
    // to the legacy title attribute for callers without a separate toggle.
    const expander=row.querySelector(':scope > .accordion-toggle');
    const expanded=(expander?.getAttribute('aria-expanded')??title?.getAttribute('aria-expanded'))==='true';
    row.classList.add('browser-outline-row');row.classList.toggle('browser-expanded-row',expanded);
    const metadata=row.querySelector(':scope > .class-row-metadata,:scope > .schedule-controls');
    const actions=row.querySelector(':scope > .hierarchy-row-actions');
    const lifecycle=row.querySelector('.content-lifecycle-controls');
    const period=preserveScheduleLabels?lifecycle?.querySelector('.schedule-date-button'):kind==='class'?metadata?.querySelector(':scope > button'):lifecycle?.querySelector('.schedule-date-button');
    const student=card.classList.contains('student-class');
    const publicationMenu=lifecycle?.querySelector('.publication-status-menu');
    const existingStudents=!student?row.querySelector(':scope > .browser-students-cell'):null;
    const studentsCell=!student?(existingStudents||browserStudentsCell(row.querySelector('.classes-access-trigger'))):null;
    if(!student&&actions){
      // Keep add controls on the parent row, regardless of expansion state.
      if(kind==='unit'&&period)period.remove();
      browserActionMenu(actions,lifecycle,item);
      lifecycle?.remove();
    }
    const end=browserScheduleCell(preserveScheduleLabels&&!student?period:null);
    const value=classEndDate({...item,schedule_timezone:course.schedule_timezone});
    const date=value?new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value+'T12:00:00Z')):'No end date';
    if(preserveScheduleLabels&&!student&&period){/* The shared cell already owns the live schedule control. */}
    else if(kind==='class'){const start=classStartDate(course);const startLabel=start?new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(start+'T12:00:00Z')):'No start date';const range=start||value?startLabel+' to '+date:'Set dates';if(!student&&period){period.textContent=range;period.classList.add('browser-text-target');end.append(period);}else end.textContent=start||value?range:'No scheduled dates';}
    else if(!student&&period){period.textContent=date;period.setAttribute('aria-label','Edit end date for '+(item.name||item.title)+', currently '+date);end.append(period);}
    else end.textContent=date;
    const status=cloneHtmlTemplate('hierarchy-status-cell-template');
    if(student){status.append(row.querySelector('.content-badge')||el('span','content-badge','—'));}
    else if(publicationMenu){status.append(publicationMenu);}
    else{status.append(el('span','content-badge',item.publication_state==='published'?'Published':'Draft'));}
    if(studentsCell)row.insertBefore(studentsCell,actions||null);
    row.insertBefore(end,actions||null);row.insertBefore(status,actions||null);
    if(metadata){metadata.classList.add('browser-secondary-metadata');if(kind==='unit')metadata.remove();else{metadata.querySelectorAll('.content-badge').forEach(n=>n.remove());if(!metadata.childElementCount)metadata.remove();}}

  };
  decorate(card,course,'class');
  for(const box of card.querySelectorAll('.teaching-unit')){
    const id=box.querySelector('.unit-accordion-row')?.dataset.accordionId;
    const unit=course.units.find(u=>u.id===id)||course.units[[...card.querySelectorAll('.teaching-unit')].indexOf(box)];
    if(unit)decorate(box,unit,'unit');
  }
}
// Scroll actual rendered cards, after search and tags, without changing the result set.
export function jumpToClassYear(host,year){
  const rows=[...host.querySelectorAll(':scope > [data-class-end-year]')];
  const scrollHost=host.closest('.student-workspace-browser');
  const behavior=window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';
  if(year==='all'){
    (scrollHost||window).scrollTo({top:0,behavior});return;
  }
  const targetYear=nearestClassYear(year,rows.map(row=>row.dataset.classEndYear));
  const target=targetYear&&rows.find(row=>row.dataset.classEndYear===targetYear);
  if(!target)return;
  const top=target.getBoundingClientRect().top;
  if(scrollHost)scrollHost.scrollTo({top:scrollHost.scrollTop+top-scrollHost.getBoundingClientRect().top-8,behavior});
  else{
    const header=document.querySelector('.portal-topbar');
    window.scrollTo({top:window.scrollY+top-(header?.getBoundingClientRect().height||0)-8,behavior});
  }
}
function expander(name,expanded,action,key){
  const toggle=focus(button('›',action,'accordion-toggle'),key);
  toggle.setAttribute('aria-label',(expanded?'Collapse ':'Expand ')+name);
  toggle.setAttribute('aria-expanded',String(expanded));return toggle;
}
function itemsFor(unit){
  return unit.content_items?.length?unit.content_items:[...(unit.lessons||[]).map(item=>({...item,kind:'lesson'})),...(unit.assignments||[]).map(item=>({...item,kind:'assignment'}))];
}
export function studentClassRow(match,{organizer,expanded,unitExpanded,onClassToggle,onUnitToggle,onPreference,onOpen,searching=false,online=true}){
  const {course}=match,org=course.student_organization;
  const card=el('article','cloud-class teaching-class student-class');
  const row=el('div','accordion-row class-accordion-row');
  const title=el('div','accordion-name');
  const name=button(course.name,onClassToggle,'accordion-name-button');name.setAttribute('aria-expanded',String(expanded));
  title.append(contentKindIcon('class'),name);if(!expanded)title.append(organizer.favorite(course),organizer.associations(course));
  const metadata=el('div','class-row-metadata');
  const status=el('span','content-badge',org?.active?'Active':course.status==='future'?'Future':'Inactive');
  metadata.append(status);
  if(!expanded&&org?.open_assignment_count)metadata.append(el('span','form-note',org.open_assignment_count+' open assignment'+(org.open_assignment_count===1?'':'s')));
  const controls=el('div','hierarchy-row-actions');
  if(org?.active)controls.append(el('span','form-note','Always in workspace'));
  else if(org){
    const label=el('label','student-workspace-checkbox'),check=focus(el('input'),'workspace:'+course.id);
    check.type='checkbox';check.checked=org.explicitly_added;check.disabled=!online;
    check.setAttribute('aria-label','Show '+course.name+' in workspace');
    check.onchange=async()=>{const desired=check.checked;check.checked=!!course.student_organization?.explicitly_added;check.disabled=true;try{await onPreference(course,{explicitly_added:desired});}finally{check.checked=!!course.student_organization?.explicitly_added;check.disabled=!online;}};
    label.append(check,document.createTextNode('Show in workspace'));controls.append(label);
  }
  const personal=el('details','row-menu browser-actions'),personalSummary=el('summary','','More ▾'),personalOptions=el('div','row-menu-options');
  personalSummary.setAttribute('aria-label','All actions for '+course.name);
  personal.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();personal.open=false;personalSummary.focus();}});
  personalOptions.append(organizer.favorite(course),organizer.associations(course));personal.append(personalSummary,personalOptions);controls.append(personal);
  row.append(expander(course.name,expanded,onClassToggle,'class:'+course.id),title,metadata,controls);mark(row,match.title);card.append(row);
  if(!expanded)return card;
  const panel=el('div','class-expanded-panel'),units=el('div','teaching-units');
  if(!course.units.length)units.append(el('p','form-note','No units yet.'));
  if(course.units.length)units.append(browserSortHeader(organizer,'units'));
  for(const unit of organizer.sortItems(course.units,'units')){
    const unitMatch=match.units.get(unit.id),open=unitExpanded(unit,unitMatch);
    const section=el('section','teaching-unit'),unitRow=el('div','accordion-row unit-accordion-row'),unitName=el('div','accordion-name');
    const toggle=()=>onUnitToggle(unit,!open);
    const title=button(unit.title,toggle,'accordion-name-button');title.setAttribute('aria-expanded',String(open));unitName.append(contentKindIcon('unit'),title);
    unitRow.append(expander(unit.title,open,toggle,'unit:'+unit.id),unitName,el('span','form-note',open?'':classEndDate({...unit,schedule_timezone:course.schedule_timezone})||'No end date'),el('span','unit-content-count',open?'':itemsFor(unit).length+' items'));
    mark(unitRow,unitMatch?.title);section.append(unitRow);
    if(open){
      const body=el('div','unit-expanded-panel');
      const renderItem=item=>{
        const itemRow=el('div','ordered-content-row'),link=el('a','content-title',item.title);
        const query=new URLSearchParams({view:'participating',class:course.id,unit:unit.id});
        query.set(item.kind==='lesson'?'unit_lesson':'assignment',item.id);
        link.href='/studio?'+query;
        if(onOpen)link.onclick=event=>{event.preventDefault();onOpen(course,unit,item);};
        itemRow.append(contentKindIcon(item.kind),link);
        mark(itemRow,unitMatch?.items.has(item.id));
        if(item.response_policy?.history_only)itemRow.append(el('span','form-note','Previous version · Read-only'));
        return itemRow;
      };
      const items=organizer.sortItems(itemsFor(unit),'content');if(items.length)body.append(browserSortHeader(organizer,'content'));
      for(const item of items){
        body.append(renderItem(item));
        if(item.replacement_children?.length){
          const group=el('div','assignment-chain');
          for(const child of item.replacement_children)group.append(renderItem({...child,kind:'assignment'}));
          body.append(group);
        }
      }
      if(!items.length)body.append(el('p','form-note','No lessons or assignments yet.'));
      section.append(body);
    }
    units.append(section);
  }
  panel.append(units);card.append(panel);return card;
}
