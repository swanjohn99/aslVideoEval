// Runs the 4 instructional Libraries (Class, Unit, Lesson, Assignment) through the
// exact Classes UI shell, organizer, outline renderer, node editor, and menus.
import {cloneHtmlTemplate,button,el} from './views/controls.js';
import {openNodeEditor,createRowMenu,createAddNodeMenu,createNodeNameControl,createLinkedSourceBadge} from './hierarchy-ui.js';
import {isLinkedLibraryItem} from './views/node-editor.js';
import {createClassOrganizer} from '../class-organizer-ui.js';
import {sortBrowserItems} from '../class-organization.js';
import {browserSortHeader,decorateMenuIcons,renderBrowserRows,decorateTeacherContentRow} from '../class-browser.js';
import {searchTeachingClasses,branchExpanded,setBranchExpanded} from '../cloud-portal-order.js';
import {classMatchSignature,renderSignature} from '../classes-render-reconcile.js';
import {organizerData} from './render-model.js';
import {editLibraryTree,openLibraryPicker,resolveEntryForExport} from '../class-library-ui.js';
import {exportBranchToLibrary} from '../../shared/classes-data/library-model.js';
import {libraryStudioUrl} from './library-catalog.js';
import {libraryStudioDisabledReason} from './library-authoring-source.js';
import {libraryTiming} from './library-workspace.js';
import {refreshWithReleaseCheck} from '../release-guard.js';
import {exportLibraryZip,preflightLibraryZip,previewLibraryZip,importLibraryZip,stageLibraryVideoLocally} from '../teaching-library-transfer.js';
import {confirmLibraryZipImport,selectLibraryImportEntries} from '../library-import-duplicates.js';
import {libraryUrl} from '../library-route.js';

const ALL_PERIODS=new Set(['current','past','future','archived','draft','inactive']);
const directLink=node=>isLinkedLibraryItem(node);

function buildClassesShell({heading,type,routeType,accountHost,activityHost}){
  const header=el('header','portal-topbar teaching-library-toolbar');
  const brand=el('a','brand');
  brand.href='/';
  brand.setAttribute('aria-label','VisiblyEd ClipResponse home');
  const mark=el('span','brand-mark');
  mark.setAttribute('aria-hidden','true');
  mark.append(el('b'),el('i'),el('i'),el('i'));
  const brandText=el('span','','VisiblyEd ');
  brandText.append(el('span','brand-caption','CLIPRESPONSE'));
  brand.append(mark,brandText);

  const roLabel=el('span','workspace-read-only-label');
  roLabel.title='This tab is read-only. Use the editable workspace to make changes. You can browse and compare saved content here.';
  const lock=el('span','','🔒');lock.setAttribute('aria-hidden','true');
  roLabel.append(lock,document.createTextNode(' Read-only'));

  const toolbar=el('div','classes-toolbar');toolbar.id='classes-header-controls';
  const titleWrap=el('div','classes-title');titleWrap.append(el('h1','',heading));
  const searchLabel=el('label','class-search');
  const mag=el('span','','⌕');mag.setAttribute('aria-hidden','true');
  const sr=el('span','sr-only','Search '+heading);
  const searchInput=el('input');
  searchInput.id='class-search';searchInput.type='search';searchInput.autocomplete='off';
  searchInput.setAttribute('data-search','');
  searchInput.placeholder='Search titles, units, or tags…';
  searchLabel.append(mag,sr,searchInput);

  const createBtn=button('Create '+type,()=>{},'primary');
  createBtn.id='add-class';createBtn.dataset.createTemplate='';

  const moreMenu=el('details','teaching-menu');
  const moreSummary=el('summary','','More..');
  moreSummary.setAttribute('aria-label','More teaching tools');
  const nav=el('nav');nav.setAttribute('aria-label','Teaching tools');
  const links=[
    ['/classes','Classes'],
    ['/slide-recorder/','Slide Recorder'],
    ['class','Class Library'],
    ['composition','Unit Library'],
    ['unit','Lesson Library'],
    ['assignment','Assignment Library'],
    ['response','Teacher Response Library']
  ];
  for(const [target,label] of links){
    if(target===routeType)continue;
    const link=el('a','',label);
    link.href=target.startsWith('/')?target:libraryUrl(target);
    nav.append(link);
  }
  const importBtn=button('Import library (.zip)',()=>{},'secondary');importBtn.setAttribute('data-library-import','');
  const exportBtn=button('Export library (.zip)',()=>{},'secondary');exportBtn.setAttribute('data-library-export','');
  const refreshBtn=button('Refresh workspace',()=>{},'secondary');refreshBtn.id='refresh';refreshBtn.setAttribute('data-refresh','');
  const importInput=el('input');importInput.type='file';importInput.accept='.zip,application/zip';importInput.hidden=true;importInput.setAttribute('data-library-import-file','');
  nav.append(importBtn,exportBtn,refreshBtn);
  moreMenu.append(moreSummary,nav);
  toolbar.append(titleWrap,searchLabel,createBtn,moreMenu,importInput);

  const accountActions=el('nav','account-actions');accountActions.id='account-actions';
  accountActions.setAttribute('aria-label','Account');
  if(activityHost)accountActions.append(activityHost);
  if(accountHost)accountActions.append(accountHost);

  const backLink=el('a','button secondary','×');
  backLink.id='classes-back';backLink.href='/classes';backLink.setAttribute('data-close','');
  backLink.setAttribute('aria-label','Close '+heading+' and return to Classes');
  backLink.title='Return to Classes';

  header.append(brand,roLabel,toolbar,accountActions,backLink);

  const noticeSection=el('section','classes-notice');
  noticeSection.setAttribute('aria-label','Workspace status');
  const noticeEl=el('p','','Loading '+heading+'…');noticeEl.id='notice';noticeEl.setAttribute('data-status','');
  noticeEl.setAttribute('role','status');noticeEl.setAttribute('aria-live','polite');
  const managerNote=el('p','form-note','');managerNote.setAttribute('data-manager-note','');
  const errorEl=el('p');errorEl.id='error';errorEl.setAttribute('role','alert');errorEl.hidden=true;
  noticeSection.append(noticeEl,managerNote,errorEl);

  const dashboard=el('section');dashboard.id='dashboard';
  const organizerHost=el('section');organizerHost.id='class-organizer';
  organizerHost.setAttribute('aria-label','Personal library organization');organizerHost.hidden=true;
  const classesSection=el('section','classes-section');classesSection.setAttribute('aria-label',heading);
  const searchStatus=el('div','form-note');searchStatus.id='class-search-status';
  searchStatus.setAttribute('role','status');searchStatus.setAttribute('aria-live','polite');
  const grid=el('div','class-grid');grid.id='teaching-classes';grid.setAttribute('data-entries','');
  classesSection.append(searchStatus,grid);
  dashboard.append(organizerHost,classesSection);

  decorateMenuIcons(header);
  return {
    header,noticeSection,dashboard,noticeEl,managerNote,errorEl,searchInput,createBtn,
    moreMenu,importBtn,exportBtn,refreshBtn,importInput,organizerHost,searchStatus,grid
  };
}

function normalizeEntryAsCourse(entry,type){
  const tags=Array.isArray(entry.tags)?entry.tags:[];
  const normalizeItem=(item,position)=>({
    ...item,
    title:item.title||'',
    name:item.title||'',
    kind:item.type||(type==='assignment'?'assignment':'lesson'),
    content_type:item.type||(type==='assignment'?'assignment':'lesson'),
    position,
    _rawNode:item
  });
  const normalizeUnit=(unit,position)=>{
    const items=(unit.items||[]).map(normalizeItem);
    return {...unit,title:unit.title||'',name:unit.title||'',position,content_items:items,items,_rawNode:unit};
  };
  const base={
    ...entry,
    title:entry.title||'',
    name:entry.title||'',
    status:'current',
    publication_state:'draft',
    tags,
    tag_names:tags,
    favorite:Boolean(entry.favorite),
    _libraryEntry:entry
  };
  if(type==='class'){
    base.units=(entry.units||[]).map(normalizeUnit);
  }else if(type==='unit'){
    const items=(entry.items||[]).map(normalizeItem);
    base.content_items=items;
    base.units=[{id:entry.id,title:entry.title||'',name:entry.title||'',content_items:items,items}];
  }else{
    base.kind=type;
    base.content_type=type;
    base.units=[];
  }
  return base;
}

export function mountLibraryClassesView({
  main,
  accountHost,
  activityHost,
  workspace,
  catalog:catalogService,
  storage,
  type,
  routeType,
  selectedEntryId=null,
  accountId,
  deletionImpact=null,
  onOpenStudio=null
}){
  document.body.className='cloud-portal cloud-classes-mode classes-preview library-mode';
  const heading=type[0].toUpperCase()+type.slice(1)+' Library';
  const ui=buildClassesShell({heading,type,routeType,accountHost,activityHost});
  const hostWrap=el('div');hostWrap.id='teaching-library-host';
  hostWrap.append(ui.noticeSection,ui.dashboard);
  main.replaceChildren(hostWrap);
  main.before(ui.header);

  const readOnly=()=>workspace.isReadOnly?.()===true;
  const pending=new Map();
  let entries=[],busy=false,closed=false,organizerReady=false;
  let syncing=false,catalogVersion=-1,first=true;
  const mounted=performance.now();
  let activeRun=Promise.resolve();
  const openClasses=new Set(selectedEntryId?[selectedEntryId]:[]);
  const openUnits=new Set(),searchClasses=new Map(),searchUnits=new Map();
  let organizerPref=null;

  const blocked=id=>id?pending.has(id)&&pending.get(id).attempted!==false:false;
  const canEdit=id=>!busy&&!readOnly()&&!blocked(id);
  const query=()=>ui.searchInput.value.trim();
  const setNotice=msg=>{ui.noticeEl.textContent=msg||'';};
  const setError=msg=>{ui.errorEl.textContent=msg||'';ui.errorEl.hidden=!msg;};

  function pendingSummary(){
    return [...pending.values()].map(rec=>rec.status==='pending'?'Saved locally; sync pending.':rec.status+': '+(rec.error||'Review required.')).join(' ');
  }
  function applyCatalog(snapshot,skipUnchanged=false){
    const unchanged=organizerReady&&snapshot.version!==undefined&&snapshot.version===catalogVersion&&!pending.size&&!snapshot.pending.length&&
      entries.length===snapshot.entries.length&&entries.every((entry,i)=>entry.id===snapshot.entries[i].id);
    if(skipUnchanged&&unchanged)return false;
    catalogVersion=snapshot.version;
    entries=snapshot.entries;
    pending.clear();
    if(!readOnly())for(const rec of snapshot.pending)pending.set(rec.id,rec);
    return true;
  }
  async function readCatalog(sync=false){
    if(workspace.catalog)return sync?workspace.refreshCatalog():workspace.catalog();
    if(sync)await workspace.refresh();
    const rows=readOnly()?[]:await workspace.records();
    return {entries:await workspace.list(),pending:rows.filter(rec=>rec.outbox)};
  }
  async function localCatalog(){
    applyCatalog(await readCatalog());
  }
  const normalizedCourses=()=>entries.map(e=>normalizeEntryAsCourse(e,type));

  async function run(fn,validate=null){
    if(busy||closed)return;
    busy=true;setError('');renderControls();
    const work=(async()=>{
      let refresh=!validate;
      try{
        const result=validate?await validate():null;
        refresh=true;
        await fn(result);
        await localCatalog();
      }
      catch(e){setError(e?.message||'Library request failed.');}
      finally{
        busy=false;
        if(refresh)await refreshOrganizer();
        else{setNotice('');renderControls();}
      }
    })();
    activeRun=work;
    return work;
  }

  async function mutateEntry(entry,command){
    if(readOnly())throw Error('This Library tab is read-only.');
    const next=editLibraryTree(entry,command);
    await workspace.save(next);
    openClasses.add(entry.id);
    if(command.type==='add'&&command.kind==='unit'){
      const added=(next.units||[]).find(u=>!(entry.units||[]).some(prev=>prev.id===u.id));
      if(added)openUnits.add(added.id);
    }
    await localCatalog();
    setNotice(pendingSummary()||'Template updated.');
  }

  const organizer=createClassOrganizer({
    host:ui.organizerHost,
    hideStatuses:true,
    operations:{
      getOrganization(){
        const data=organizerData(normalizedCourses(),organizerPref,'teaching');
        return {...data,selection:organizerPref||data.selection};
      },
      async saveSelection(value){organizerPref=value;},
      async setTags(id,tags){
        const entry=entries.find(e=>e.id===id);
        if(!entry)throw Error('Template no longer exists.');
        await run(()=>mutateEntry(entry,{type:'tags',id:entry.id,tags}));
      },
      async setFavorite(id,favorite){
        const entry=entries.find(e=>e.id===id);
        if(!entry)throw Error('Template no longer exists.');
        await run(()=>mutateEntry(entry,{type:'favorite',id:entry.id,value:favorite}));
        return {favorite};
      }
    },
    onChange:()=>renderRows(),
    onClearSearch:()=>{ui.searchInput.value='';searchClasses.clear();searchUnits.clear();},
    onError:setError
  });

  async function refreshOrganizer(){
    const start=performance.now();
    await organizer.load(accountId,'library-'+type,normalizedCourses());
    libraryTiming('organizer',start);
    if(closed)return;
    organizerReady=true;
    renderControls();
    renderRows();
  }

  const pluralType=(kind,count)=>count===1?kind:(kind==='class'?'classes':kind+'s');
  function renderControls(){
    const ro=readOnly();
    ui.header.toggleAttribute('data-read-only',ro);
    ui.createBtn.disabled=!canEdit();
    ui.refreshBtn.disabled=busy||syncing;
    ui.exportBtn.disabled=busy||!storage;
    ui.importBtn.hidden=ro||!storage;
    ui.importBtn.disabled=busy||ro||!storage;
    ui.managerNote.textContent=ro
      ?'Read-only tab. Browse saved content; close the other editor and reload this tab to edit.'
      :'Create or expand an entry to manage reusable content. Linked children are edited at their source.';
    if(!ui.noticeEl.textContent){
      setNotice(pendingSummary()||`${entries.length} saved ${pluralType(type,entries.length)} in ${heading}.`);
    }
  }

  function openEditDialog({kind,entry=null,node=null,parent=null,renameOnly=false,returnFocus=null}){
    if(!canEdit(entry?.id))return;
    const target=parent?null:(node||entry);
    const hasStudio=Boolean(entry&&target&&libraryStudioUrl(entry,target)&&typeof onOpenStudio==='function');
    openNodeEditor({
      kind,
      item:target,
      renameOnly,
      mode:'library',
      canEdit:()=>canEdit(entry?.id),
      onEditInStudio:hasStudio?()=>void onOpenStudio({entry,node:target,returnFocus}):null,
      onDone:async({name,patch})=>{
        if(!entry&&!parent){
          await run(async()=>{
            const created=exportBranchToLibrary({title:name,...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{comments:[]})},type);
            await workspace.save(created);openClasses.add(created.id);
            await localCatalog();
            setNotice(pendingSummary()||'Template created.');
          });
          return true;
        }
        if(parent&&!target){
          await run(()=>mutateEntry(entry,{type:'add',id:parent.id,kind,title:name}));
          return true;
        }
        if(renameOnly&&name!==target.title){
          await run(()=>mutateEntry(entry,{type:'rename',id:target.id,title:name}));
          return true;
        }
        if(Object.keys(patch).length){
          await run(()=>mutateEntry(entry,{type:'patch',id:target.id,fields:patch}));
          return true;
        }
        return true;
      }
    });
  }

  function makeStudioButton(entry,node,enabled){
    const url=libraryStudioUrl(entry,node);
    if(!url)return null;
    const isReader=readOnly();
    const disabled=!isReader&&!enabled;
    const reason=disabled?libraryStudioDisabledReason({readOnly:false,blocked:true}):'';
    const studioBtn=button(isReader?'View in Studio':'Edit in Studio',async()=>{
      if(studioBtn.disabled||(!isReader&&busy)||typeof onOpenStudio!=='function')return;
      studioBtn.disabled=true;
      try{await onOpenStudio({entry,node,returnFocus:studioBtn});}
      catch(e){setError(e?.message||'Could not open Studio.');}
      finally{if(studioBtn.isConnected)studioBtn.disabled=!readOnly()&&!canEdit(entry.id);}
    },'secondary classes-edit-in-studio');
    studioBtn.disabled=disabled;
    studioBtn.dataset.studioOpen='true';
    if(reason){studioBtn.title=reason;studioBtn.setAttribute('aria-description',reason);}
    return studioBtn;
  }

  function makeAddChildMenu(entry,parent,kind,enabled){
    return createAddNodeMenu({
      kind,
      disabled:!enabled,
      createLabel:'Create new '+kind,
      reuseLabel:'Add from '+kind+' Library',
      createTestId:'add-library-'+kind,
      reuseTestId:'reuse-library-'+kind,
      onCreate:()=>openEditDialog({kind,entry,parent}),
      onReuse:()=>openLibraryPicker({catalog:catalogService,type:kind,onChoose:async(child,mode)=>{
        await run(()=>mutateEntry(entry,{type:'insert',id:parent.id,child,mode}));
      }}),
      run:fn=>fn()
    });
  }

  async function deleteTopEntry(entry){
    if(readOnly())throw Error('This Library tab is read-only.');
    let warning='Deletion impact is unavailable; open Teacher Classes to refresh its local cache first.';
    if(deletionImpact){
      try{
        const impact=await deletionImpact(entry.id);
        warning=`Cached saved classes: ${impact.class_count} affected active classes, ${impact.assignment_occurrence_count} affected assignment occurrences.`;
      }catch{/* Deletion impact cache may be unavailable before Teacher Classes syncs. */}
    }
    if(!confirm(`Delete template "${entry.title}"? Independent classes are not deleted.\n\n${warning}`))return;
    await workspace.remove(entry);
    await localCatalog();
    setNotice(pendingSummary()||'Template deleted.');
  }

  function makeMoreMenu({entry,node,kind,isRoot,index=0,siblingCount=0,enabled}){
    const linked=directLink(node);
    const choices=[];
    if(isRoot){
      choices.push(
        ['Copy '+kind,()=>run(async()=>{
          const duplicate=exportBranchToLibrary({...entry,title:entry.title+' copy'},entry.library_type,{tags:entry.tags,favorite:entry.favorite});
          await workspace.save(duplicate);
          await localCatalog();
          setNotice(pendingSummary()||'Template copied.');
        }),!enabled],
        ['Delete '+kind,()=>run(()=>deleteTopEntry(entry)),!enabled]
      );
    }else{
      if(!linked){
        choices.push(
          ['Copy '+kind,()=>run(()=>mutateEntry(entry,{type:'duplicate',id:node.id})),!enabled],
          ['Add to Library',()=>run(async()=>{
            const result=await catalogService.addCopy(node,kind);
            setNotice(result.status==='saved'?'Copy saved to Library.':result.status==='pending'?'Copy saved locally; sync pending. See Activity.':'Copy needs attention. See Activity.');
          }),!enabled]
        );
      }else{
        choices.push(['Detach',()=>run(async()=>{
          await catalogService.entries(kind);
          const resolved=await catalogService.workspace(kind).get(node.library_id);
          if(!resolved)throw Error('Library source no longer exists.');
          await mutateEntry(entry,{type:'detach',id:node.id,resolved});
        }),!enabled,undefined,'detach-library-node']);
      }
      choices.push(
        ['Move up',()=>run(()=>mutateEntry(entry,{type:'move',id:node.id,direction:-1})),!enabled||index===0],
        ['Move down',()=>run(()=>mutateEntry(entry,{type:'move',id:node.id,direction:1})),!enabled||index>=siblingCount-1],
        [linked?'Remove link':'Delete '+kind,()=>{
          if(confirm('Remove '+node.title+' from this template?'))return run(()=>mutateEntry(entry,{type:'remove',id:node.id}));
        },!enabled]
      );
    }
    const menu=createRowMenu('More options ⌄',choices,{decorate:false});
    if(isRoot){
      const del=menu.querySelector('.row-menu-options button:last-child');
      if(del)del.setAttribute('data-delete','');
    }
    return menu;
  }

  function copyStatus(id){
    const rec=pending.get(id);
    return rec?.outbox?.addCopy?rec.status:null;
  }
  function appendCopyStatus(name,entry){
    const status=copyStatus(entry.id);
    if(!status)return;
    name.append(el('span','content-badge',status==='pending'?'Sync pending':'Needs attention'));
    if(status==='conflict'||status==='rejected'){
      const discard=button('Discard local copy',()=>run(async()=>{
        if(!confirm('Discard the unsynced copy of “'+entry.title+'” and reload any saved version?'))return;
        await workspace.discard(entry.id);
        setNotice('Local copy discarded.');
      }),'secondary');
      discard.setAttribute('data-discard-library-copy',entry.id);
      name.append(discard);
    }
  }

  function appendRootRowMetadata(name,entry,course,enabled){
    if(course){
      const fav=organizer.favorite(course);fav.disabled=!enabled;
      fav.setAttribute('data-testid','favorite-library-entry');
      name.append(fav,organizer.associations(course,null,{clickable:enabled,showEditButton:false}));
    }
    appendCopyStatus(name,entry);
  }

  function renderContentRow({entry,item,isRoot=false,index=0,siblingCount=0,enabled,course=null}){
    const group=cloneHtmlTemplate('hierarchy-content-row-template'),row=group.firstElementChild;
    row.dataset.contentId=item.id;
    if(!isRoot)row.setAttribute('data-library-node-id',item.id);
    const kind=item.kind||item.type||type;
    const linked=directLink(item);
    const targetNode=isRoot?entry:(item._rawNode||item);
    const open=()=>openEditDialog({kind,entry,node:targetNode});
    const name=createNodeNameControl({
      kind,
      title:item.title,
      onOpen:open,
      onRename:()=>openEditDialog({kind,entry,node:targetNode,renameOnly:true}),
      enabled:enabled&&!linked,
      branch:false
    });
    if(isRoot)appendRootRowMetadata(name,entry,course,enabled);
    if(linked)name.append(createLinkedSourceBadge({kind,libraryId:item.library_id}));
    row.querySelector('.content-outline-name').replaceWith(name);
    decorateTeacherContentRow(row,item,name,open,{allowWithoutLifecycle:true});
    const actions=row.querySelector('.hierarchy-row-actions');
    if(!enabled)for(const control of actions.querySelectorAll('button'))control.disabled=true;
    if(actions&&!linked){
      const studioBtn=makeStudioButton(entry,targetNode,enabled);
      if(studioBtn)actions.prepend(studioBtn);
    }
    const more=row.querySelector('.browser-actions .row-menu-options');
    if(more){
      const extra=makeMoreMenu({entry,node:item,kind,isRoot,index,siblingCount,enabled});
      more.append(...extra.querySelector('.row-menu-options').children);
    }
    return group;
  }

  function renderBranchRow({entry,node,course,kind,isRoot,expanded,toggle,enabled,index=0,siblingCount=0}){
    const row=cloneHtmlTemplate('hierarchy-branch-row-template');
    row.classList.add(kind+'-accordion-row');row.dataset.accordionId=node.id;
    const expander=row.querySelector('.accordion-toggle');
    expander.onclick=toggle;
    expander.dataset.classFocusKey=kind+':'+node.id;
    expander.setAttribute('aria-expanded',String(expanded));
    const linked=directLink(node);
    const open=()=>openEditDialog({kind,entry,node});
    const name=createNodeNameControl({
      kind,
      title:node.title,
      onOpen:open,
      onRename:()=>openEditDialog({kind,entry,node,renameOnly:true}),
      enabled:enabled&&!linked,
      branch:true
    });
    if(!enabled||linked){const t=name.querySelector('[data-title]');if(t)t.disabled=true;}
    if(linked)name.append(createLinkedSourceBadge({kind,libraryId:node.library_id}));
    if(isRoot&&!expanded){
      const fav=organizer.favorite(course);fav.disabled=!enabled;
      fav.setAttribute('data-testid','favorite-library-entry');
      name.append(fav);
    }
    if(isRoot)appendCopyStatus(name,entry);
    row.querySelector('.accordion-name').replaceWith(name);
    const actions=row.querySelector('.hierarchy-row-actions');
    const editBtn=button('Edit',open,'primary');editBtn.disabled=!enabled||linked;
    actions.append(editBtn);
    if(kind==='class'&&!linked)actions.append(makeAddChildMenu(entry,node,'unit',enabled));
    if(kind==='unit'&&!linked)actions.append(makeAddChildMenu(entry,node,'assignment',enabled),makeAddChildMenu(entry,node,'lesson',enabled));
    actions.append(makeMoreMenu({entry,node,kind,isRoot,index,siblingCount,enabled}));
    const meta=row.querySelector('.class-row-metadata');
    meta.className=isRoot?'class-row-metadata':'schedule-controls';
    if(isRoot&&!expanded)meta.append(organizer.associations(course,null,{clickable:enabled,showEditButton:false}));
    return row;
  }

  function renderItemsPanel(entry,items,enabled){
    const contents=cloneHtmlTemplate('hierarchy-unit-panel-template');
    const itemsHost=contents.querySelector('.ordered-teaching-content');
    for(const [iIdx,item] of items.entries()){
      itemsHost.append(renderContentRow({entry,item,isRoot:false,index:iIdx,siblingCount:items.length,enabled}));
    }
    if(!items.length)itemsHost.append(el('p','empty-card','No lessons or assignments yet. Use the buttons above to add content.'));
    return contents;
  }

  function renderUnitCard({entry,course,unit,match,searching,enabled,index,siblingCount}){
    const uOpen=branchExpanded(openUnits,searchUnits,unit.id,searching,!!match?.items.size);
    const box=cloneHtmlTemplate('hierarchy-unit-card-template');
    box.setAttribute('data-library-node-id',unit.id);
    const toggleUnit=()=>{setBranchExpanded(openUnits,searchUnits,unit.id,searching,!uOpen);renderRows();};
    box.append(renderBranchRow({entry,node:unit,course,kind:'unit',isRoot:false,expanded:uOpen,toggle:toggleUnit,enabled,index,siblingCount}));
    if(uOpen&&!directLink(unit))box.append(renderItemsPanel(entry,unit.content_items||[],enabled));
    return box;
  }

  function renderEntryCard(match){
    const c=match.course,entry=c._libraryEntry,searching=!!query();
    const enabled=canEdit(entry.id);
    const card=cloneHtmlTemplate('hierarchy-class-card-template');
    card.dataset.libraryEntryId=entry.id;
    if(type==='lesson'||type==='assignment'){
      card.append(renderContentRow({entry,item:c,isRoot:true,enabled,course:c}));
      return card;
    }
    const expanded=branchExpanded(openClasses,searchClasses,entry.id,searching,match.units.size>0);
    const toggle=()=>{setBranchExpanded(openClasses,searchClasses,entry.id,searching,!expanded);renderRows();};
    card.append(renderBranchRow({entry,node:entry,course:c,kind:type,isRoot:true,expanded,toggle,enabled}));
    if(!expanded)return card;
    const panel=cloneHtmlTemplate('hierarchy-class-panel-template');
    const unitsHost=panel.querySelector('.teaching-units');
    if(type==='class'){
      const list=sortBrowserItems(c.units||[],organizer.sortFor('classes'),'units');
      for(const [idx,u] of list.entries()){
        unitsHost.append(renderUnitCard({entry,course:c,unit:u,match:match.units.get(u.id),searching,enabled,index:idx,siblingCount:list.length}));
      }
      if(!list.length)unitsHost.append(el('p','empty-card','No units yet. Add a unit to organize lessons and assignments.'));
    }else{
      unitsHost.append(renderItemsPanel(entry,c.content_items||[],enabled));
    }
    card.append(panel);
    return card;
  }

  function renderRows(){
    if(!organizerReady||closed)return;
    const start=performance.now();
    const term=query(),searching=Boolean(term),sort=organizer.sortFor('classes');
    const results=searchTeachingClasses(organizer.classes(),ALL_PERIODS,term,item=>item.tag_names||[]);
    const computeSignature=match=>{
      const entryCourse=match.course;
      const isExpanded=branchExpanded(openClasses,searchClasses,entryCourse.id,searching,match.units.size>0);
      const ctx=[accountId,type,sort,canEdit(entryCourse.id),copyStatus(entryCourse.id),readOnly(),busy,organizer.rowRenderContext(entryCourse),entryCourse._libraryEntry?.revision??0];
      return classMatchSignature(match,{
        searching,
        expanded:isExpanded,
        unitExpanded:(unitNode,unitMatch)=>branchExpanded(openUnits,searchUnits,unitNode.id,searching,Boolean(unitMatch?.items.size)),
        context:ctx
      });
    };
    renderBrowserRows(ui.grid,results,renderEntryCard,{
      preserveScheduleLabels:false,
      scope:accountId,
      signatureFor:computeSignature,
      renderHeader:()=>browserSortHeader(organizer,'classes',{libraryMode:true}),
      headerKey:renderSignature(sort),
      emptyMessage:term?`No matching ${pluralType(type,0)}.`:`No saved ${pluralType(type,0)} yet. Create one or add teaching material from Classes.`
    });
    libraryTiming('render',start);
    if(first&&results.length){
      first=false;
      libraryTiming('usable',mounted);
      globalThis.requestAnimationFrame?.(()=>libraryTiming('rows',mounted));
    }
    const label=term?`${results.length} matching ${pluralType(type,results.length)}`:'';
    if(ui.searchStatus.textContent!==label)ui.searchStatus.textContent=label;
  }

  async function refresh(){
    if(closed||busy||syncing)return;
    const start=performance.now();
    syncing=true;
    setError('');
    renderControls();
    const offline=navigator.onLine===false;
    try{
      if(!organizerReady||offline){
        await localCatalog();
        if(closed)return;
        if(organizerReady||entries.length||pending.size)await refreshOrganizer();
      }
      if(offline){
        setNotice(organizerReady?'Offline. Showing cached entries. '+pendingSummary():'No cached entries. Connect and refresh to load this Library.');
        return;
      }
      setNotice(organizerReady?'Showing cached entries. Checking for updates… '+pendingSummary():'Loading '+heading+'…');
      const runAtStart=activeRun,updates=updateVersion;
      const snapshot=await readCatalog(true);
      if(closed)return;
      if(busy||runAtStart!==activeRun||updates!==updateVersion){
        await refreshFromLocalChange();
        return;
      }
      if(applyCatalog(snapshot,true))await refreshOrganizer();
      setNotice(pendingSummary()||`${entries.length} saved ${pluralType(type,entries.length)} in ${heading}.`);
    }catch(error){
      if(closed)return;
      setNotice(organizerReady?'Showing cached entries. '+pendingSummary():'Unable to load '+heading+'.');
      setError((error.message||'Sync failed.')+' Check your connection and select Refresh workspace.');
    }finally{
      syncing=false;
      if(!closed)renderControls();
      libraryTiming('refresh',start);
    }
  }
  async function syncLocal(){
    if(closed)return;
    await localCatalog();
    await refreshOrganizer();
  }

  const closeMoreMenu=()=>{if(ui.moreMenu)ui.moreMenu.open=false;};
  ui.createBtn.onclick=()=>openEditDialog({kind:type});
  ui.refreshBtn.onclick=()=>void refreshWithReleaseCheck(refresh);
  ui.exportBtn.onclick=()=>{
    closeMoreMenu();
    void run(async()=>{
      if(!storage)throw Error('Export is unavailable.');
      if(!entries.length){setNotice('There are no saved entries to export.');return;}
      const result=await exportLibraryZip(structuredClone(entries),{
        libraryType:type,storage,
        prepareEntry:entry=>resolveEntryForExport(entry,catalogService),
        onProgress:(i,total)=>setNotice(`Exporting ${i} of ${total}…`)
      });
      setNotice(`Exported ${result.entries} entries, ${result.videos} videos, and ${result.attachments} attachments.`);
    });
  };
  ui.importBtn.onclick=()=>{
    closeMoreMenu();
    if(!busy&&!readOnly())ui.importInput.click();
  };
  async function resolveExistingLocally(entry){
    if(!catalogService?.workspace||(entry.library_type!=='class'&&entry.library_type!=='unit'))return entry;
    const expandItem=async node=>{
      if(!directLink(node)||!node.library_id)return node;
      const kind=node.type==='assignment'?'assignment':'lesson';
      const target=await catalogService.workspace(kind).get(node.library_id).catch(()=>null);
      return target?{...target,type:kind,title:node.title||target.title}:node;
    };
    const expandUnit=async node=>{
      const source=directLink(node)&&node.library_id
        ?(await catalogService.workspace('unit').get(node.library_id).catch(()=>null))||node
        :node;
      const items=[];
      for(const item of source.items||[])items.push(await expandItem(item));
      return {...source,title:node.title||source.title,items};
    };
    if(entry.library_type==='class'){
      const units=[];
      for(const unit of entry.units||[])units.push(await expandUnit(unit));
      return {...entry,units};
    }
    const items=[];
    for(const item of entry.items||[])items.push(await expandItem(item));
    return {...entry,items};
  }
  ui.importInput.onchange=event=>{
    const file=event.target.files?.[0]||null;event.target.value='';
    if(!file)return;
    void (async()=>{
      while(busy&&!closed)await activeRun;
      if(closed)return;
      await run(async preflight=>{
        if(closed||readOnly())throw Error('This Library tab is read-only.');
        await localCatalog();
        const preview=await previewLibraryZip(file,{
          libraryType:type,preflight,
          existingEntries:entries,
          storage,
          resolveExistingEntry:resolveExistingLocally
        });
        if(!preview.entries.length){setNotice('Nothing to import.');return;}
        const decision=await confirmLibraryZipImport({heading,preview,duplicates:preview.duplicates});
        if(!decision.confirmed){setNotice('Import canceled.');return;}
        const {selectedIndices,skippedCount}=selectLibraryImportEntries(preview,decision);
        if(!selectedIndices.length){
          setNotice(`Skipped ${skippedCount} identical ${pluralType(type,skippedCount)}; nothing new to import.`);
          return;
        }
        const imported=await importLibraryZip(file,{
          libraryType:type,preflight,storage,selectedIndices,
          uploadVideo:videoFile=>stageLibraryVideoLocally(storage,videoFile),
          onProgress:(i,total)=>setNotice(`Importing ${i} of ${total}…`)
        });
        for(const raw of imported.entries){
          await workspace.save(exportBranchToLibrary(raw,type,{tags:raw.tags,favorite:raw.favorite}),{backgroundCommit:true});
        }
        await localCatalog();
        const suffix=skippedCount?` (${skippedCount} identical skipped)`:'';
        setNotice((pendingSummary()||`Imported ${imported.entries.length} entries.`)+suffix);
      },async()=>{
        if(readOnly())throw Error('This Library tab is read-only.');
        if(!storage)throw Error('Import is unavailable.');
        setNotice('Reading library archive…');
        return preflightLibraryZip(file,{libraryType:type});
      });
    })();
  };
  ui.searchInput.oninput=()=>{searchClasses.clear();searchUnits.clear();renderRows();};
  document.addEventListener('click',e=>{
    const target=e.target instanceof Node?e.target:null;
    for(const d of document.querySelectorAll('.row-menu[open]'))if(!target||!d.contains(target))d.removeAttribute('open');
  });

  let copyUpdates=Promise.resolve(),updateVersion=0;
  const refreshFromLocalChange=()=>{
    const version=++updateVersion;
    copyUpdates=copyUpdates.then(async()=>{
      // A save or import can finish its last catalog read before the copy arrives.
      let currentRun;
      do{
        while(busy&&!closed)await activeRun;
        currentRun=activeRun;
        if(closed||version!==updateVersion)return;
        await localCatalog();
      }while(currentRun!==activeRun);
      if(closed||version!==updateVersion)return;
      await refreshOrganizer();
      setNotice(pendingSummary()||`${entries.length} saved ${pluralType(type,entries.length)} in ${heading}.`);
    }).catch(error=>{if(!closed)setError(error.message);});
    return copyUpdates;
  };
  const unwatchCopies=workspace.watchCopies?.(refreshFromLocalChange);
  const unwatchUpdates=workspace.watchUpdates?.(refreshFromLocalChange);

  void refresh();
  return {
    isBusy:()=>busy,
    refresh,
    syncLocal,
    dispose(){closed=true;unwatchCopies?.();unwatchUpdates?.();organizer.dispose();}
  };
}
