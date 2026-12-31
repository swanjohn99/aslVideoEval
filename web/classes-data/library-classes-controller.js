// Runs the 4 instructional Libraries (Class, Unit, Lesson, Assignment) through the
// exact Classes UI shell, organizer, outline renderer, node editor, and menus.
import {studioConnectivity} from '../studio-connectivity.js';
import {cloneHtmlTemplate,button,el} from './views/controls.js';
import {createRowMenu,createAddNodeMenu} from './hierarchy-ui.js';
import {runAddToLibrary,addToLibraryChoice,detachLibraryNode,detachNodeChoice,duplicateLibraryRootEntry,duplicateNodeChoice,confirmLibraryEntryDelete,deleteNodeChoice,openInstructionalNodeDialog,importPreparedLibraryEntries,finalizeAdditiveInsertion} from './instructional-actions.js';
import {createTreeExpansionState,renderHierarchyBranchRow,renderHierarchyContentRow,renderHierarchyItemsPanel,renderHierarchyUnitCard,renderHierarchyRootPanel} from './instructional-tree.js';
import {isDirectLink,resolveInstructionalPermissions,formatDetachConfirmation} from '../../shared/classes-data/instructional-permissions.js';
import {createClassOrganizer} from '../class-organizer-ui.js';
import {sortBrowserItems} from '../class-organization.js';
import {browserSortHeader,decorateMenuIcons,renderBrowserRows} from '../class-browser.js';
import {searchTeachingClasses} from '../cloud-portal-order.js';
import {classMatchSignature,renderSignature} from '../classes-render-reconcile.js';
import {organizerData} from './render-model.js';
import {editLibraryTree,openLibraryPicker,resolveEntryForExport} from '../class-library-ui.js';
import {prepareLibraryEntryForCreation} from '../../shared/classes-data/library-model.js';
import {libraryStudioUrl} from './library-catalog.js';
import {libraryStudioDisabledReason} from './library-authoring-source.js';
import {libraryTiming} from './library-workspace.js';
import {refreshWithReleaseCheck} from '../release-guard.js';
import {exportLibraryZip,preflightLibraryZip,previewLibraryZip,importLibraryZip,stageLibraryVideoLocally} from '../teaching-library-transfer.js';
import {confirmLibraryZipImport,selectLibraryImportEntries} from '../library-import-duplicates.js';
import {libraryUrl,isLibrary2Page,library2Url,allocateLibrary2Id,inResponseCollection} from '../library-route.js';
import {createWorkspaceHeader} from '../workspace-header.js';
import {libraryDescriptionText} from '../shared-library-operations.js';
import {createResponseInlineEditor} from './response-inline-editor.js';

const ALL_PERIODS=new Set(['current','past','future','archived','draft','inactive']);
const directLink=isDirectLink;

function libraryHeadingFor(type){
  return type==='response'?(isLibrary2Page()?'Library2':'Teacher Response Library'):type[0].toUpperCase()+type.slice(1)+' Library';
}
function createLabelFor(type){
  return type==='response'?'Create feedback':'Create '+type;
}
function buildClassesShell({heading,type,routeType,accountHost,activityHost}){
  const createBtn=button(createLabelFor(type),()=>{},'primary');
  createBtn.id='add-class';createBtn.dataset.createTemplate='';

  const links=[
    ['/classes','Classes'],
    ['/slide-recorder/','Slide Recorder'],
    ['class','Class Library'],
    ['composition','Unit Library'],
    ['unit','Lesson Library'],
    ['assignment','Assignment Library'],
    ['response','Teacher Response Library'],[library2Url,'Library2']
  ];
  const navItems=[];
  for(const [target,label] of links){
    if(target===(isLibrary2Page()?library2Url:routeType))continue;
    const link=el('a','',label);
    link.href=target.startsWith('/')?target:libraryUrl(target);
    navItems.push(link);
  }
  const importBtn=button('Import library (.zip)',()=>{},'secondary');importBtn.setAttribute('data-library-import','');
  const exportBtn=button('Export library (.zip)',()=>{},'secondary');exportBtn.setAttribute('data-library-export','');
  const refreshBtn=button('Refresh workspace',()=>{},'secondary');refreshBtn.id='refresh';refreshBtn.setAttribute('data-refresh','');
  const importInput=el('input');importInput.type='file';importInput.accept='.zip,application/zip';importInput.hidden=true;importInput.setAttribute('data-library-import-file','');

  const {header,searchInput,moreMenuEl:moreMenu}=createWorkspaceHeader({
    workspace:type,
    heading,
    headerClass:'teaching-library-toolbar',
    toolbarId:'classes-header-controls',
    search:{
      id:'class-search',
      ariaLabel:'Search '+heading,
      placeholder:type==='response'?'Search titles, feedback, or tags…':'Search titles, units, or tags…'
    },
    actions:[createBtn],
    moreMenu:{
      summaryText:'More..',
      summaryLabel:'More teaching tools',
      navLabel:'Teaching tools',
      items:[...navItems,importBtn,exportBtn,refreshBtn]
    },
    extraToolbarNodes:[importInput],
    accountId:'account-actions',
    accountNodes:[activityHost,accountHost],
    back:{
      id:'classes-back',
      href:'/classes',
      ariaLabel:'Close '+heading+' and return to Classes',
      title:'Return to Classes'
    }
  });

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
  const heading=libraryHeadingFor(type);
  const ui=buildClassesShell({heading,type,routeType,accountHost,activityHost});
  const hostWrap=el('div');hostWrap.id='teaching-library-host';
  const newResponseHost=el('div');newResponseHost.className='response-new-editor-host';newResponseHost.hidden=true;
  hostWrap.append(ui.noticeSection,newResponseHost,ui.dashboard);
  main.replaceChildren(hostWrap);
  main.before(ui.header);

  const isResponse=type==='response';
  const second=isResponse&&isLibrary2Page();
  const allocate=second?allocateLibrary2Id:undefined;
  const readOnly=()=>workspace.isReadOnly?.()===true;
  const pending=new Map();
  let entries=[],busy=false,closed=false,organizerReady=false;
  let syncing=false,catalogVersion=-1,first=true;
  const mounted=performance.now();
  let activeRun=Promise.resolve();
  const treeState=createTreeExpansionState(selectedEntryId?[selectedEntryId]:[]);
  let organizerPref=null;
  let editingResponseId=isResponse&&selectedEntryId?selectedEntryId:null;
  let activeInlineEditor=null;

  function closeInlineEditor({confirmDirty=true}={}){
    if(confirmDirty&&activeInlineEditor?.isDirty?.()&&!confirm('Discard unsaved feedback changes?'))return false;
    activeInlineEditor?.dispose?.();
    activeInlineEditor=null;
    editingResponseId=null;
    newResponseHost.replaceChildren();
    newResponseHost.hidden=true;
    return true;
  }

  const blocked=id=>id?pending.has(id)&&pending.get(id).attempted!==false:false;
  const canEdit=id=>!busy&&!readOnly()&&!blocked(id);
  const query=()=>ui.searchInput.value.trim();
  const setNotice=msg=>{ui.noticeEl.textContent=msg||'';};
  const setError=msg=>{ui.errorEl.textContent=msg||'';ui.errorEl.hidden=!msg;};

  function pendingSummary(){
    return [...pending.values()].map(rec=>rec.status==='pending'?'Saved locally; sync pending.':rec.status+': '+(rec.error||'Review required.')).join(' ');
  }
  function applyCatalog(snapshot,skipUnchanged=false){
    if(isResponse){
      const visible=row=>inResponseCollection(row,second);
      snapshot={...snapshot,entries:snapshot.entries.filter(visible),pending:snapshot.pending.filter(visible)};
    }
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
    const snapshot=await readCatalog();
    applyCatalog(snapshot);
    return snapshot.initialized;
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

  async function mutateEntry(entry,command,{backgroundCommit=false}={}){
    if(readOnly())throw Error('This Library tab is read-only.');
    const next=editLibraryTree(entry,command);
    await workspace.save(next,backgroundCommit?{backgroundCommit:true}:undefined);
    treeState.openRoots.add(entry.id);
    if((command.type==='add'||command.type==='insert'||command.type==='duplicate')&&entry.library_type==='class'){
      if(command.id!==entry.id)treeState.openUnits.add(command.id);
      const addedUnit=(next.units||[]).find(u=>!(entry.units||[]).some(prev=>prev.id===u.id));
      if(addedUnit)treeState.openUnits.add(addedUnit.id);
    }
    await localCatalog();
    if(['add','insert','duplicate'].includes(command.type)){
      const label=command.type==='insert'?'Item added to template.':command.type==='duplicate'?'Item copied.':'Template updated.';
      await reportAddedEntries([entry.id],pendingSummary()||label);
    }else{
      setNotice(pendingSummary()||'Template updated.');
    }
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
    onClearSearch:()=>{ui.searchInput.value='';treeState.clearSearch();},
    onError:setError
  });

  async function refreshOrganizer(){
    const start=performance.now();
    await organizer.load(accountId,second?'library2-response':'library-'+type,normalizedCourses());
    libraryTiming('organizer',start);
    if(closed)return;
    organizerReady=true;
    renderControls();
    renderRows();
  }

  const pluralType=(kind,count)=>kind==='response'
    ?(count===1?'feedback entry':'feedback entries')
    :(count===1?kind:(kind==='class'?'classes':kind+'s'));
  const searchTermsFor=item=>isResponse?[...(item.tag_names||[]),libraryDescriptionText(item.description)]:(item.tag_names||[]);
  const visibleEntryIds=()=>searchTeachingClasses(organizer.classes(),ALL_PERIODS,query(),searchTermsFor).map(m=>m.course.id);
  async function reportAddedEntries(insertedIds,baseMessage){
    await refreshOrganizer();
    return finalizeAdditiveInsertion({
      insertedIds,
      itemLabel:type,
      pluralLabel:pluralType(type,2),
      baseMessage,
      getVisibleIds:visibleEntryIds,
      onStatus:setNotice
    });
  }
  function renderControls(){
    const ro=readOnly();
    ui.header.toggleAttribute('data-read-only',ro);
    ui.createBtn.disabled=!canEdit()||(syncing&&(!organizerReady||pending.size>0));
    ui.refreshBtn.disabled=busy||syncing;
    ui.exportBtn.disabled=busy||!storage;
    ui.importBtn.hidden=ro||!storage;
    ui.importBtn.disabled=busy||ro||!storage;
    ui.managerNote.textContent=ro
      ?'Read-only tab. Browse saved content; close the other editor and reload this tab to edit.'
      :isResponse
        ?'Create or expand a feedback entry to edit text and video inline.'
        :'Create or expand an entry to manage reusable content. Linked children are edited at their source.';
    if(!ui.noticeEl.textContent){
      setNotice(pendingSummary()||`${entries.length} saved ${pluralType(type,entries.length)} in ${heading}.`);
    }
  }

  function openEditDialog({kind,entry=null,node=null,parent=null,renameOnly=false,returnFocus=null}){
    if(!canEdit(entry?.id))return;
    const target=parent?null:(node||entry);
    const hasStudio=Boolean(entry&&target&&libraryStudioUrl(entry,target)&&typeof onOpenStudio==='function');
    openInstructionalNodeDialog({
      kind,
      item:target,
      renameOnly,
      mode:'library',
      canEdit:()=>canEdit(entry?.id),
      onEditInStudio:hasStudio?()=>void onOpenStudio({entry,node:target,returnFocus}):null,
      onDone:async({name,patch})=>{
        if(!entry&&!parent){
          await run(async()=>{
            const created=prepareLibraryEntryForCreation({title:name,...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{comments:[]})},type);
            await (typeof workspace.create==='function'?workspace.create(created):workspace.save(created));treeState.openRoots.add(created.id);
            await localCatalog();
            await reportAddedEntries([created.id],pendingSummary()||'Template created.');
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

  function libraryNodePermissions({entry,node,kind,isRoot=false,ancestors=[],index=-1,siblingCount=0}){
    return resolveInstructionalPermissions({
      workspace:type,
      kind,
      node,
      ancestors,
      isRoot,
      workspaceReadOnly:readOnly(),
      workspaceEditable:!readOnly(),
      blocked:busy||blocked(entry?.id),
      index,
      siblingCount
    });
  }

  function makeStudioButton(entry,node,perms){
    if(!perms.studio.visible)return null;
    const url=libraryStudioUrl(entry,node);
    if(!url)return null;
    const isReader=perms.studio.mode==='view';
    const disabled=!perms.studio.enabled;
    const reason=disabled?(perms.studio.reason||libraryStudioDisabledReason({readOnly:false,blocked:true})):'';
    const studioBtn=button(perms.studio.label,async()=>{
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
    await confirmLibraryEntryDelete({
      entry,
      deletionImpact,
      onDelete:async()=>{
        await workspace.remove(entry);
        await localCatalog();
        setNotice(pendingSummary()||'Template deleted.');
      }
    });
  }

  function makeMoreMenu({entry,node,kind,isRoot,perms}){
    const linked=perms.directLink;
    const choices=[];
    if(isRoot){
      choices.push(
        duplicateNodeChoice({kind,disabled:!perms.actions.canDuplicate,onDuplicate:()=>run(async()=>{
          const duplicate=await duplicateLibraryRootEntry({entry,workspace,allocate});
          await localCatalog();
          await reportAddedEntries([duplicate.id],pendingSummary()||'Template copied.');
        })}),
        ['Delete '+kind,()=>run(()=>deleteTopEntry(entry)),!perms.actions.canDelete]
      );
    }else{
      if(!perms.effectivelyLinked){
        choices.push(
          duplicateNodeChoice({kind,disabled:!perms.actions.canDuplicate,onDuplicate:()=>run(()=>mutateEntry(entry,{type:'duplicate',id:node.id}))}),
          addToLibraryChoice({disabled:!perms.actions.canAddToLibrary,onAdd:()=>run(()=>runAddToLibrary({
            catalog:catalogService,source:node,kind,onStatus:setNotice
          }))})
        );
      }else if(perms.actions.showDetach){
        choices.push(detachNodeChoice({disabled:!perms.actions.canDetach,testId:'detach-library-node',onDetach:()=>run(async()=>{
          if(!confirm(formatDetachConfirmation(kind,node,{workspace:type})))return;
          await detachLibraryNode({
            catalog:catalogService,kind,libraryId:node.library_id,onDetach:resolved=>mutateEntry(entry,{type:'detach',id:node.id,resolved})
          });
        })}));
      }
      choices.push(
        ['Move up',()=>run(()=>mutateEntry(entry,{type:'move',id:node.id,direction:-1})),!perms.actions.canMoveUp],
        ['Move down',()=>run(()=>mutateEntry(entry,{type:'move',id:node.id,direction:1})),!perms.actions.canMoveDown],
        deleteNodeChoice({
          kind,
          title:node.title,
          linked,
          disabled:!perms.actions.canDelete,
          confirmMessage:'Remove '+node.title+' from this template?',
          onDelete:()=>run(()=>mutateEntry(entry,{type:'remove',id:node.id}))
        })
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
  function copyStatusNodes(entry){
    const status=copyStatus(entry.id);
    if(!status)return [];
    const nodes=[el('span','content-badge',status==='pending'?'Sync pending':'Needs attention')];
    if(status==='conflict'||status==='rejected'){
      const discard=button('Discard local copy',()=>run(async()=>{
        if(!confirm('Discard the unsynced copy of “'+entry.title+'” and reload any saved version?'))return;
        await workspace.discard(entry.id);
        setNotice('Local copy discarded.');
      }),'secondary');
      discard.setAttribute('data-discard-library-copy',entry.id);
      nodes.push(discard);
    }
    return nodes;
  }

  function rootRowMetadataNodes(entry,course,enabled){
    const nodes=[];
    if(course){
      const fav=organizer.favorite(course);fav.disabled=!enabled;
      fav.setAttribute('data-testid','favorite-library-entry');
      nodes.push(fav,organizer.associations(course,null,{clickable:enabled,showEditButton:false}));
    }
    nodes.push(...copyStatusNodes(entry));
    return nodes;
  }

  function toggleResponseEditor(entryId){
    if(editingResponseId===entryId){
      if(!closeInlineEditor())return;
      renderRows();
      return;
    }
    if(!closeInlineEditor())return;
    editingResponseId=entryId;
    renderRows();
  }

  function makeResponseToggleButton(entry,enabled){
    const open=editingResponseId===entry.id;
    const label=open?'Close':(enabled?'Edit':'View');
    const btn=button(label,()=>toggleResponseEditor(entry.id),'secondary');
    btn.dataset.testid='toggle-response-editor';
    btn.setAttribute('aria-expanded',String(open));
    return btn;
  }

  function mountResponseEditorFor(entry,{isNew=false}={}){
    const ro=readOnly()||(entry?blocked(entry.id):false);
    const editor=createResponseInlineEditor({
      entry,
      storage,
      readOnly:ro,
      isNew,
      onNotify:(msg,err)=>err?setError(msg):setNotice(msg),
      onCancel:()=>{
        closeInlineEditor({confirmDirty:false});
        renderRows();
      },
      onSave:async fields=>{
        if(isNew){
          const created=prepareLibraryEntryForCreation(fields,'response',{allocate});
          await (typeof workspace.create==='function'?workspace.create(created,{backgroundCommit:true}):workspace.save(created,{backgroundCommit:true}));
          closeInlineEditor({confirmDirty:false});
          await localCatalog();
          await reportAddedEntries([created.id],pendingSummary()||'Feedback saved on this device.');
        }else{
          await mutateEntry(entry,{type:'patch',id:entry.id,fields},{backgroundCommit:true});
          closeInlineEditor({confirmDirty:false});
          renderRows();
        }
      }
    });
    activeInlineEditor=editor;
    return editor;
  }

  function renderContentRow({entry,item,isRoot=false,ancestors=[],index=0,siblingCount=0,enabled,course=null}){
    const kind=item.kind||item.type||type;
    const targetNode=isRoot?entry:(item._rawNode||item);
    const perms=libraryNodePermissions({entry,node:targetNode,kind,isRoot,ancestors,index,siblingCount});
    const open=isResponse&&isRoot
      ?()=>toggleResponseEditor(entry.id)
      :()=>{if(perms.actions.canOpenMetadataDialog)openEditDialog({kind,entry,node:targetNode});};
    const extra=makeMoreMenu({entry,node:item,kind,isRoot,perms});
    return renderHierarchyContentRow({
      item,
      kind,
      onOpen:open,
      onRename:()=>{if(perms.actions.canRename)openEditDialog({kind,entry,node:targetNode,renameOnly:true});},
      enabled,
      nameEnabled:isResponse&&isRoot?true:perms.actions.canOpenMetadataDialog,
      renameEnabled:perms.actions.canRename,
      linked:perms.activeLinkBoundary,
      linkedSource:perms.activeLinkBoundary?{kind,libraryId:item.library_id}:null,
      inheritedLock:perms.inheritedLock?perms.indicator:null,
      libraryNodeId:isRoot?null:item.id,
      allowWithoutLifecycle:true,
      nameExtras:isRoot?rootRowMetadataNodes(entry,course,enabled):[],
      studioButton:isResponse&&isRoot?makeResponseToggleButton(entry,enabled):makeStudioButton(entry,targetNode,perms),
      moreActions:[...extra.querySelector('.row-menu-options').children]
    });
  }

  function renderBranchRow({entry,node,course,kind,isRoot,ancestors=[],expanded,toggle,enabled,index=0,siblingCount=0}){
    const perms=libraryNodePermissions({entry,node,kind,isRoot,ancestors,index,siblingCount});
    const open=()=>{if(perms.actions.canOpenMetadataDialog)openEditDialog({kind,entry,node});};
    const nameExtras=[],leadingActions=[],metaExtras=[];
    if(isRoot&&!expanded){
      const fav=organizer.favorite(course);fav.disabled=!enabled;
      fav.setAttribute('data-testid','favorite-library-entry');
      nameExtras.push(fav);
      metaExtras.push(organizer.associations(course,null,{clickable:enabled,showEditButton:false}));
    }
    if(isRoot)nameExtras.push(...copyStatusNodes(entry));
    if(kind==='class'&&!perms.effectivelyLinked)leadingActions.push(makeAddChildMenu(entry,node,'unit',perms.actions.canAddChild));
    if(kind==='unit'&&!perms.effectivelyLinked)leadingActions.push(makeAddChildMenu(entry,node,'assignment',perms.actions.canAddChild),makeAddChildMenu(entry,node,'lesson',perms.actions.canAddChild));
    return renderHierarchyBranchRow({
      kind,
      node,
      expanded,
      onToggle:toggle,
      onOpen:open,
      onRename:()=>{if(perms.actions.canRename)openEditDialog({kind,entry,node,renameOnly:true});},
      enabled,
      nameEnabled:perms.actions.canOpenMetadataDialog,
      renameEnabled:perms.actions.canRename,
      editDisabled:!perms.actions.canOpenMetadataDialog,
      linked:perms.activeLinkBoundary,
      linkedSource:perms.activeLinkBoundary?{kind,libraryId:node.library_id}:null,
      inheritedLock:perms.inheritedLock?perms.indicator:null,
      metaClass:isRoot?'class-row-metadata':'schedule-controls',
      nameExtras,
      leadingActions,
      trailingActions:[makeMoreMenu({entry,node,kind,isRoot,perms})],
      metaExtras
    });
  }

  function renderItemsPanel(entry,items,enabled,ancestors=[]){
    return renderHierarchyItemsPanel({
      items,
      renderItem:(item,iIdx,total)=>renderContentRow({entry,item,isRoot:false,ancestors,index:iIdx,siblingCount:total,enabled})
    });
  }

  function renderUnitCard({entry,course,unit,match,searching,enabled,index,siblingCount}){
    const uOpen=treeState.isUnitExpanded(unit.id,searching,!!match?.items.size);
    const toggleUnit=()=>{treeState.toggleUnit(unit.id,searching,uOpen);renderRows();};
    const unitAncestors=[{kind:'class',node:entry}];
    return renderHierarchyUnitCard({
      libraryNodeId:unit.id,
      branchRow:renderBranchRow({entry,node:unit,course,kind:'unit',isRoot:false,ancestors:unitAncestors,expanded:uOpen,toggle:toggleUnit,enabled,index,siblingCount}),
      expanded:uOpen&&!directLink(unit),
      renderPanel:()=>renderItemsPanel(entry,unit.content_items||[],enabled,[...unitAncestors,{kind:'unit',node:unit}])
    });
  }

  function renderEntryCard(match){
    const c=match.course,entry=c._libraryEntry,searching=!!query();
    const enabled=canEdit(entry.id);
    const card=cloneHtmlTemplate('hierarchy-class-card-template');
    card.dataset.libraryEntryId=entry.id;
    if(type==='lesson'||type==='assignment'||type==='response'){
      card.append(renderContentRow({entry,item:c,isRoot:true,enabled,course:c}));
      if(isResponse&&editingResponseId===entry.id){
        if(activeInlineEditor&&activeInlineEditor.entryId===entry.id){
          card.append(activeInlineEditor.element);
        }else{
          activeInlineEditor?.dispose?.();
          card.append(mountResponseEditorFor(entry).element);
        }
      }
      return card;
    }
    const expanded=treeState.isRootExpanded(entry.id,searching,match.units.size>0);
    const toggle=()=>{treeState.toggleRoot(entry.id,searching,expanded);renderRows();};
    card.append(renderBranchRow({entry,node:entry,course:c,kind:type,isRoot:true,expanded,toggle,enabled}));
    if(!expanded)return card;
    if(type==='class'){
      const list=sortBrowserItems(c.units||[],organizer.sortFor('classes'),'units');
      card.append(renderHierarchyRootPanel({
        units:list,
        renderUnit:(u,idx,total)=>renderUnitCard({entry,course:c,unit:u,match:match.units.get(u.id),searching,enabled,index:idx,siblingCount:total})
      }));
    }else{
      card.append(renderHierarchyRootPanel({
        renderCustomBody:()=>renderItemsPanel(entry,c.content_items||[],enabled,[{kind:'unit',node:entry}])
      }));
    }
    return card;
  }

  function renderRows(){
    if(!organizerReady||closed)return;
    const start=performance.now();
    const term=query(),searching=Boolean(term),sort=organizer.sortFor('classes');
    const results=searchTeachingClasses(organizer.classes(),ALL_PERIODS,term,searchTermsFor);
    const computeSignature=match=>{
      const entryCourse=match.course;
      const isExpanded=treeState.isRootExpanded(entryCourse.id,searching,match.units.size>0);
      const isEditingInline=isResponse&&editingResponseId===entryCourse.id;
      const ctx=[accountId,type,sort,canEdit(entryCourse.id),copyStatus(entryCourse.id),readOnly(),busy,organizer.rowRenderContext(entryCourse),entryCourse._libraryEntry?.revision??0,isEditingInline];
      return classMatchSignature(match,{
        searching,
        expanded:isExpanded,
        unitExpanded:(unitNode,unitMatch)=>treeState.isUnitExpanded(unitNode.id,searching,Boolean(unitMatch?.items.size)),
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

  async function hydrateCachedForRefresh(offline){
    if(organizerReady&&!offline)return true;
    const initialized=await localCatalog();
    if(closed)return false;
    if(initialized||organizerReady||entries.length||pending.size)await refreshOrganizer();
    return true;
  }

  async function syncRemoteCatalog(){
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
  }

  let refreshPending=false;
  async function refresh(){
    if(closed||busy)return;
    if(syncing){refreshPending=true;return;}
    const start=performance.now();
    syncing=true;
    setError('');
    renderControls();
    const offline=studioConnectivity.isOffline();
    try{
      if(!await hydrateCachedForRefresh(offline))return;
      if(offline){
        setNotice(organizerReady?'Offline. Showing cached entries. '+pendingSummary():'No cached entries. Connect and refresh to load this Library.');
        return;
      }
      await syncRemoteCatalog();
    }catch(error){
      if(closed)return;
      setNotice(organizerReady?'Showing cached entries. '+pendingSummary():'Unable to load '+heading+'.');
      setError((error.message||'Sync failed.')+' Check your connection and select Refresh workspace.');
    }finally{
      syncing=false;
      if(!closed)renderControls();
      if(refreshPending){refreshPending=false;void refresh();}
      libraryTiming('refresh',start);
    }
  }
  async function syncLocal(){
    if(closed)return;
    await localCatalog();
    await refreshOrganizer();
  }

  const closeMoreMenu=()=>{if(ui.moreMenu)ui.moreMenu.open=false;};
  ui.createBtn.onclick=()=>{
    if(!isResponse){openEditDialog({kind:type});return;}
    if(!canEdit())return;
    if(!closeInlineEditor())return;
    editingResponseId='__new__';
    const editor=mountResponseEditorFor(null,{isNew:true});
    newResponseHost.replaceChildren(editor.element);
    newResponseHost.hidden=false;
    renderRows();
    editor.focusTitle();
  };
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
        await importPreparedLibraryEntries({
          entries:imported.entries,allocate,
          type,
          workspace,
          skippedCount,
          onLocalSync:localCatalog,
          pendingSummary,
          onAdded:reportAddedEntries
        });
      },async()=>{
        if(readOnly())throw Error('This Library tab is read-only.');
        if(!storage)throw Error('Import is unavailable.');
        setNotice('Reading library archive…');
        return preflightLibraryZip(file,{libraryType:type});
      });
    })();
  };
  ui.searchInput.oninput=()=>{treeState.clearSearch();renderRows();};
  const docEvents=new AbortController();
  document.addEventListener('click',e=>{
    const target=e.target instanceof Node?e.target:null;
    for(const d of document.querySelectorAll('.row-menu[open]'))if(!target||!d.contains(target))d.removeAttribute('open');
  },{signal:docEvents.signal});

  let copyUpdates=Promise.resolve(),updateVersion=0;
  const refreshFromLocalChange=()=>{
    const version=++updateVersion;
    copyUpdates=copyUpdates.then(async()=>{
      // A save or import can finish its last catalog read before the copy arrives.
      let currentRun;
      let changed=false;
      do{
        while(busy&&!closed)await activeRun;
        currentRun=activeRun;
        if(closed||version!==updateVersion)return;
        const prevVersion=catalogVersion;
        const prevPending=pendingSummary();
        await localCatalog();
        if(catalogVersion!==prevVersion||pendingSummary()!==prevPending)changed=true;
      }while(currentRun!==activeRun);
      if(closed||version!==updateVersion||!changed)return;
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
    dispose(){closed=true;docEvents.abort();closeInlineEditor({confirmDirty:false});unwatchCopies?.();unwatchUpdates?.();organizer.dispose();}
  };
}
