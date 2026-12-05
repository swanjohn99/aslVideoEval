import {classEndDate,classStartDate,nearestClassYear} from './class-organization.js';
import {createClassOrganizer} from './class-organizer-ui.js';
import {orderClassesNewestFirst,searchTeachingClasses,branchExpanded,setBranchExpanded} from './cloud-portal-order.js';
import {createStudentPreferenceClient,inactiveClasses} from './student-class-preferences.js';

const periods=new Set(['current','past','future','archived','draft','inactive']);
const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;};
const button=(text,action,cls='secondary')=>{const node=el('button',cls,text);node.type='button';node.onclick=action;return node;};
const focus=(node,key)=>{node.dataset.classFocusKey=key;return node;};
const mark=(node,match)=>{if(match)node.classList.add('class-search-match');};
export function browserResults(courses,query,tagNames=()=>[],allowedPeriods=periods,{preserveClassOrder=true}={}){
  return searchTeachingClasses(orderClassesNewestFirst(courses,{preserveClassOrder}),allowedPeriods,query);
}
export function browserSortHeader(organizer,level){
  const row=el('div','browser-sort-header');
  row.setAttribute('role','group');row.setAttribute('aria-label','Sort '+level);
  const selected=organizer.sortFor(level);
  for(const [key,label] of [['name','Name'],['date',level==='content'?'Due / end':level==='classes'?'Schedule':'End date'],['status','Status']]){
    const active=selected.key===key;
    const control=button(label+(active?(selected.direction==='asc'?' ↑':' ↓'):''),()=>organizer.setSort(level,key),'quiet');
    control.setAttribute('aria-label',(level==='classes'&&key==='date'?'Sort by end date':label)+(active?', '+(selected.direction==='asc'?'ascending':'descending'):''));
    control.setAttribute('aria-pressed',String(active));row.append(control);
  }
  return row;
}
// Shared content-type glyphs for teacher and student hierarchy rows.
export function contentKindIcon(kind){
  const hierarchy=kind==='class'||kind==='unit';
  const type=hierarchy||kind==='lesson'?kind:'assignment';
  const label=type[0].toUpperCase()+type.slice(1);
  // Namespace the modifier to avoid legacy container classes such as .unit.
  const icon=el('span','content-kind content-kind-'+type);
  icon.title=label;icon.setAttribute('role','img');icon.setAttribute('aria-label',label);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width',hierarchy?'16':'18');svg.setAttribute('height',hierarchy?'16':'18');
  svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width',hierarchy?'2':'1.8');
  svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
  svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',type==='class'?'M22 10 12 5 2 10l10 5 10-5v6 M6 12v5c3.5 3 8.5 3 12 0v-5':type==='unit'?'m12 2 10 5-10 5L2 7l10-5Z m-10 10 10 5 10-5 M2 17l10 5 10-5':type==='lesson'?'M12 7v14 M3 4c4-1 7 0 9 3 2-3 5-4 9-3v15c-4-1-7 0-9 2-2-2-5-3-9-2z':'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M9.5 12a2.5 2.5 0 1 1 4 2c-.9.6-1.5 1-1.5 2 M12 19h.01');
  svg.append(path);icon.append(svg);return icon;
}

// Decorative line icons preserve the original accessible label and command handler.
const menuIconPaths={
  edit:'M12 20h9 M16 4l4 4 M4 16l12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1z',
  clock:'M12 7v5l3 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  link:'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2',
  copy:'M8 7H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2 M9 2h10a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z',
  download:'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',
  publish:'M12 20V4m-6 6 6-6 6 6 M4 20h16',
  all:'m3 12 4 4L17 6 m-5 12 2 2 8-8',
  draft:'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6',
  close:'M6 11h12a2 2 0 0 1 2 2v7H4v-7a2 2 0 0 1 2-2z M8 11V7a4 4 0 0 1 8 0v4',
  delete:'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  calendar:'M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4',
  library:'M4 4h4v16H4z M10 4h4v16h-4z M16 5l4-1 4 15-4 1z',
  plus:'M12 5v14 M5 12h14',
  eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hide:'M3 3l18 18 M10 5c7-1 12 7 12 7s-2 3-5 5 M6 6c-2 2-4 6-4 6s4 7 10 7l2-.2',
  lessons:'M12 5v16 M3 4c4-1 7 0 9 2 2-2 5-3 9-2v15c-4-1-7 0-9 2-2-2-5-3-9-2z',
  video:'M3 5h13v14H3z M16 10l5-4v12l-5-4',
  import:'M12 3v12m-5-5 5 5 5-5 M4 17v4h16v-4',
  tag:'M3 3h8l10 10-8 8L3 11z M7 7h.01',
};
function menuIconKey(label){
  const text=label.trim().toLowerCase();
  if(text.startsWith('submission at')||text==='set submission deadline')return 'clock';
  if(text==='edit'||text.startsWith('edit '))return text.includes('tags')?'tag':'edit';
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
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('class','class-menu-icon');svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
    const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',menuIconPaths[icon]);
    svg.append(path);control.prepend(svg);
  }
}

export function renderBrowserRows(host,results,renderRow,{preserveScheduleLabels=false}={}){
  host.classList.toggle('student-browser',results.some(match=>!!match.course.student_organization));
  const key=host.contains(document.activeElement)?document.activeElement.dataset.classFocusKey:null;
  host.replaceChildren(...results.map(match=>{const row=renderRow(match);row.dataset.classEndYear=classEndDate(match.course).slice(0,4);decorateBrowserBranch(row,match.course,{preserveScheduleLabels});return row;}));
  decorateMenuIcons(host);
  if(key)[...host.querySelectorAll('[data-class-focus-key]')].find(node=>node.dataset.classFocusKey===key)?.focus({preventScroll:true});
}
// Move existing controls rather than cloning commands or their handlers.
function browserActionMenu(actions,lifecycle,item){
  const menu=el('details','row-menu browser-actions');
  const summary=el('summary','','More ▾');summary.setAttribute('aria-label','All actions for '+(item.name||item.title));
  const options=el('div','row-menu-options');menu.append(summary,options);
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
  const cell=el('div','browser-end-cell');
  if(control)cell.append(control);
  return cell;
}

// Content rows use the same live status disclosure and action menu as their parents.
export function decorateTeacherContentRow(row,item,name,open){
  const lifecycle=row.querySelector('.content-lifecycle-controls');
  if(!lifecycle)return;
  const date=lifecycle.querySelector('.schedule-date-button');
  const status=lifecycle.querySelector('.publication-status-menu');
  const actions=el('div','hierarchy-row-actions');
  const badge=row.querySelector('.content-badge');if(badge)name.append(badge);
  const edit=button('Edit',open);edit.classList.add('primary');actions.append(edit);
  for(const control of [...row.children])if(control.tagName==='BUTTON')actions.append(control);
  const end=browserScheduleCell(date);
  const statusCell=el('div','browser-status-cell');if(status)statusCell.append(status);
  browserActionMenu(actions,lifecycle,item);
  lifecycle.remove();
  row.classList.add('teacher-content-outline');
  row.prepend(name,end,statusCell,actions);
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
    const status=el('div','browser-status-cell');
    if(student){status.append(row.querySelector('.content-badge')||el('span','content-badge','—'));}
    else if(publicationMenu){status.append(publicationMenu);}
    else{status.append(el('span','content-badge',item.publication_state==='published'?'Published':'Draft'));}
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

export function createStudentClassBrowser({host,account,loadDashboard,request,preferenceClient,inactiveOnly=false,onOpen,onBeforePreference=async()=>true,onChange=()=>{}}){
  let courses=[],query='',period='all',disposed=false,loading=false;
  const expanded=new Set(),searchExpanded=new Map(),units=new Set(),searchUnits=new Map();
  const search=el('input');search.type='search';search.placeholder='Search classes, units, lessons and assignments';search.setAttribute('aria-label','Search classes');
  const filters=el('div','class-organization-scope'),status=el('p','form-note'),error=el('p','form-note'),rows=el('div','class-grid');
  status.setAttribute('role','status');error.setAttribute('role','alert');
  const periodSelect=el('select');periodSelect.setAttribute('aria-label','Inactive class period');
  for(const [value,label] of [['all','All inactive classes'],['past','Past classes'],['future','Future classes']]){const opt=el('option','',label);opt.value=value;periodSelect.append(opt);}
  if(inactiveOnly)host.append(search,periodSelect);else host.append(search);
  host.append(filters,status,error,rows);
  const report=message=>{error.textContent=message;};
  const clearSearch=()=>{query='';search.value='';searchExpanded.clear();searchUnits.clear();};
  const organizer=createClassOrganizer({host:filters,request,onChange:render,onClearSearch:clearSearch,onError:report,inactiveOnly,
    onStudentPreference:mutate,beforeChange:()=>!disposed,onJump:year=>jumpToClassYear(rows,year)});
  async function mutate(course,patch){
    if(!await onBeforePreference(course,patch))return course.student_organization;
    error.textContent='';
    try{const result=await preferenceClient.mutate(course,patch);await onChange(course,patch);await reload();return result;}
    catch(e){report(e.message);render();throw e;}
  }
  function render(){
    if(disposed)return;
    const base=organizer.classes().filter(c=>!inactiveOnly||c.student_organization?.active===false)
      .filter(c=>period==='all'||c.status===period);
    const results=browserResults(base,query,()=>[]);
    status.textContent=loading?'Loading classes…':`Showing ${results.length} of ${courses.length} classes`;
    renderBrowserRows(rows,results,match=>{
      const id=match.course.id,searching=!!query.trim();
      const open=branchExpanded(expanded,searchExpanded,id,searching,match.units.size>0);
      return studentClassRow(match,{organizer,expanded:open,searching,online:navigator.onLine!==false,
        onClassToggle:()=>{setBranchExpanded(expanded,searchExpanded,id,searching,!open);render();},
        unitExpanded:(unit,m)=>branchExpanded(units,searchUnits,unit.id,searching,!!m?.items.size),
        onUnitToggle:(unit,open)=>{setBranchExpanded(units,searchUnits,unit.id,searching,open);render();},
        onPreference:async(c,p)=>{try{await mutate(c,p);}catch{}},onOpen});
    });
    if(results.length)rows.prepend(browserSortHeader(organizer,'classes'));
    if(!results.length&&!loading)rows.append(el('p','form-note',query||base.length?'No classes match your search or filters.':inactiveOnly?'No inactive classes match the selected filters.':'No classes match the selected filters.'));
  }
  async function reload(){
    if(disposed)return;loading=true;status.textContent='Loading classes…';
    try{const data=await loadDashboard();if(disposed)return;courses=inactiveOnly?inactiveClasses(data.classes_participating):data.classes_participating;await organizer.load(account,'participating',courses);}
    catch(e){report(e.message);throw e;}
    finally{loading=false;render();}
  }
  search.oninput=()=>{query=search.value;searchExpanded.clear();searchUnits.clear();render();};
  periodSelect.onchange=()=>{period=periodSelect.value;render();};
  const online=()=>render();window.addEventListener('online',online);window.addEventListener('offline',online);
  return {reload,render,dispose(){disposed=true;organizer.dispose();window.removeEventListener('online',online);window.removeEventListener('offline',online);host.replaceChildren();}};
}
export function openInactiveClassDialog(options){
  const origin=document.activeElement,dialog=el('dialog','class-settings-dialog student-workspace-dialog');
  dialog.setAttribute('aria-label','Add to workspace');
  const header=el('div','dialog-heading'),title=el('h2','','Add to workspace'),body=el('div','class-settings-body student-workspace-browser'),footer=el('footer','class-settings-footer');
  const done=button('Done',()=>dialog.close(),'primary');header.append(title);footer.append(done);dialog.append(header,body,footer);document.body.append(dialog);
  const browser=createStudentClassBrowser({...options,host:body,inactiveOnly:true});
  dialog.addEventListener('close',()=>{browser.dispose();dialog.remove();if(origin?.isConnected)origin.focus();},{once:true});
  dialog.showModal();void browser.reload().catch(()=>{});return {dialog,...browser};
}
