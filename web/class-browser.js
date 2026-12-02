import {classEndDate,nearestClassYear} from './class-organization.js';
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
  for(const [key,label] of [['name','Name'],['date',level==='content'?'Due / end':'End date'],['status','Status']]){
    const active=selected.key===key;
    const control=button(label+(active?(selected.direction==='asc'?' ↑':' ↓'):''),()=>organizer.setSort(level,key),'quiet');
    control.setAttribute('aria-label',label+(active?', '+(selected.direction==='asc'?'ascending':'descending'):''));
    control.setAttribute('aria-pressed',String(active));row.append(control);
  }
  return row;
}
export function renderBrowserRows(host,results,renderRow){
  const key=host.contains(document.activeElement)?document.activeElement.dataset.classFocusKey:null;
  host.replaceChildren(...results.map(match=>{const row=renderRow(match);row.dataset.classEndYear=classEndDate(match.course).slice(0,4);return row;}));
  if(key)[...host.querySelectorAll('[data-class-focus-key]')].find(node=>node.dataset.classFocusKey===key)?.focus({preventScroll:true});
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
  title.append(name);if(!expanded)title.append(organizer.favorite(course),organizer.associations(course));
  const metadata=el('div','class-row-metadata');
  const status=el('span','content-badge',org?.active?'Active':course.status==='future'?'Future':'Inactive');
  metadata.append(status);if(!expanded)metadata.prepend(el('span','form-note',classEndDate(course)||'No end date'));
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
  row.append(expander(course.name,expanded,onClassToggle,'class:'+course.id),title,metadata,controls);mark(row,match.title);card.append(row);
  if(!expanded)return card;
  const panel=el('div','class-expanded-panel'),units=el('div','teaching-units');
  if(!course.units.length)units.append(el('p','form-note','No units yet.'));
  if(course.units.length)units.append(browserSortHeader(organizer,'units'));
  for(const unit of organizer.sortItems(course.units,'units')){
    const unitMatch=match.units.get(unit.id),open=unitExpanded(unit,unitMatch);
    const section=el('section','teaching-unit'),unitRow=el('div','accordion-row unit-accordion-row'),unitName=el('div','accordion-name');
    const toggle=()=>onUnitToggle(unit,!open);
    const title=button(unit.title,toggle,'accordion-name-button');title.setAttribute('aria-expanded',String(open));unitName.append(title);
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
        itemRow.append(el('span','content-badge',item.kind==='lesson'?'Lesson':'Assignment'),link);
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
