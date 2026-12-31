import {cloneHtmlTemplate,button,el} from './classes-data/views/controls.js';
import {createRowMenu,createAddNodeMenu,createLinkedSourceBadge,createTagPopoverEditor,hasHtmlTemplate as hasTemplate} from './classes-data/hierarchy-ui.js';
import {runAddToLibrary,addToLibraryChoice,detachLibraryNode,duplicateLibraryRootEntry,duplicateNodeChoice,confirmLibraryEntryDelete,deleteNodeChoice,openInstructionalNodeDialog,importPreparedLibraryEntries,finalizeAdditiveInsertion} from './classes-data/instructional-actions.js';
import {contentKindIcon} from './class-browser.js';
import {exportBranchToLibrary,validateLibraryEntry,collectLibraryTreeIds,collisionSafeAllocator,prepareLibraryEntryForCreation,prepareLibraryChildInsertion} from '../shared/classes-data/library-model.js';
import {isDirectLink,formatDetachConfirmation} from '../shared/classes-data/instructional-permissions.js';
import {EXPECTED_RESPONSE_FORMAT_OPTIONS} from '../shared/classes-data/instructional-content.js';
import {libraryUrl} from './library-route.js';
import {createLibraryPicker,pickerRow} from './classes-data/library-picker.js';
import {commentDisplayText,isCanonicalQuizAssignment} from '../shared/classes-data/studio-records.js';
import {libraryStudioUrl} from './classes-data/library-catalog.js';
import {libraryStudioDisabledReason} from './classes-data/library-authoring-source.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {exportLibraryZip,preflightLibraryZip,previewLibraryZip,importLibraryZip,stageLibraryVideoLocally} from './teaching-library-transfer.js';
import {confirmLibraryZipImport,selectLibraryImportEntries} from './library-import-duplicates.js';
import {createWorkspaceHeader,hydrateWorkspaceHeader} from './workspace-header.js';

function openLibraryNodeDialog({kind,item=null,renameOnly=false,canEdit,onEditInStudio=null,onDone}){
  if(!canEdit())return null;
  if(hasTemplate('classes-node-editor-template','[data-name]')){
    return openInstructionalNodeDialog({
      kind,
      item,
      renameOnly,
      mode:'library',
      canEdit,
      onEditInStudio,
      onDone
    });
  }
  const promptLabel=renameOnly||item?('Rename '+kind):('New '+kind+' name');
  const title=prompt(promptLabel,item?.title||'');
  if(title===null)return null;
  const trimmed=title.trim();
  if(!trimmed&&!renameOnly)return null;
  if(item&&trimmed===item.title)return null;
  return onDone({name:trimmed,patch:item?{title:trimmed}:{}});
}

// All tree operations work on an independent Library document, not a class.
const directLink=isDirectLink;
const children=node=>node.units||node.items||[];
function applyLibraryPatch(node,kind,fields){
  if(Object.hasOwn(fields,'title'))node.title=String(fields.title||'').trim();
  if(kind==='assignment'&&!isCanonicalQuizAssignment(node)&&Object.hasOwn(fields,'expected_response_format')){
    node.expected_response_format=fields.expected_response_format;
  }
  if(kind==='response'){
    if(Object.hasOwn(fields,'description'))node.description=fields.description;
    if(Object.hasOwn(fields,'asset_id'))node.asset_id=fields.asset_id??null;
    if(Object.hasOwn(fields,'video_replaced_at'))node.video_replaced_at=fields.video_replaced_at;
  }
}
function insertLibraryChild(node,kind,command,{allocate,excludeIds}){
  const inserted=prepareLibraryChildInsertion(command.child,kind,{mode:command.mode,allocate,excludeIds});
  children(node).push(inserted);
}
function addLibraryChild(node,kind,command,nextId){
  const type=command.kind;
  if(!(kind==='class'&&type==='unit'||kind==='unit'&&['lesson','assignment'].includes(type)))throw Error('Invalid Library child type.');
  const child={id:nextId(),slot_id:nextId(),title:String(command.title||'').trim()};
  if(type==='unit')child.items=[];
  else{child.type=type;child.comments=[];if(type==='assignment')child.expected_response_format='choice';}
  children(node).push(child);
}
export function editLibraryTree(entry,command,{allocate=()=>crypto.randomUUID()}={}){
  const next=structuredClone(entry);
  const existingIds=collectLibraryTreeIds(next);
  const nextId=collisionSafeAllocator(allocate,existingIds);
  function locate(node,parent=null,index=-1){
    if(node.id===command.id)return {node,parent,index};
    if(!directLink(node))for(const [i,child] of children(node).entries()){
      const found=locate(child,node,i);if(found)return found;
    }
    return null;
  }
  const hit=locate(next);
  if(!hit)throw Error('Library item no longer exists.');
  const {node,parent,index}=hit;
  const kind=node.library_type||node.type||(Array.isArray(node.items)?'unit':'class');
  const siblings=parent&&children(parent);
  if(directLink(node)&&!['move','remove','detach'].includes(command.type))throw Error('Edit the original linked Library entry instead.');
  switch(command.type){
    case 'rename':
      node.title=String(command.title||'').trim();break;
    case 'format':
      if(kind!=='assignment'||isCanonicalQuizAssignment(node))throw Error('Only submission assignments have a response format.');
      node.expected_response_format=command.value;break;
    case 'patch':
      applyLibraryPatch(node,kind,command.fields||{});break;
    case 'favorite':
      if(parent)throw Error('Only Library entries can be favorited.');
      node.favorite=Boolean(command.value);break;
    case 'tags':
      if(parent)throw Error('Only Library entries can be tagged.');
      node.tags=command.tags;break;
    case 'add':
      addLibraryChild(node,kind,command,nextId);break;
    case 'insert':
      insertLibraryChild(node,kind,command,{allocate,excludeIds:existingIds});break;
    case 'detach':{
      if(!parent||!directLink(node)||!command.resolved)throw Error('Linked source is unavailable.');
      const parentKind=parent.library_type||(Array.isArray(parent.items)?'unit':'class');
      const detached=prepareLibraryChildInsertion(command.resolved,parentKind,{mode:'copy',allocate,excludeIds:existingIds});
      siblings[index]={...detached,id:node.id,slot_id:node.slot_id};break;
    }
    case 'remove':
      if(!siblings)throw Error('Use Delete to remove a Library entry.');
      siblings.splice(index,1);break;
    case 'move':{
      if(!siblings||![-1,1].includes(command.direction))throw Error('Invalid move.');
      const to=index+command.direction;
      if(to<0||to>=siblings.length)throw Error('Item cannot move further.');
      siblings.splice(to,0,siblings.splice(index,1)[0]);break;
    }
    case 'duplicate':{
      if(!siblings)throw Error('Duplicate requires a nested owned item.');
      const parentKind=parent.library_type||(Array.isArray(parent.items)?'unit':'class');
      const duplicate=prepareLibraryChildInsertion({...node,library_type:kind},parentKind,{mode:'copy',allocate,excludeIds:existingIds});
      duplicate.title=node.title+' copy';siblings.splice(index+1,0,duplicate);break;
    }
    default:throw Error('Unknown Library edit.');
  }
  return validateLibraryEntry(next);
}
function treeControls(entry,host,{mutate,busy,isBlocked=()=>busy,catalog,act,workspace,onOpenStudio=null,onStatus=null,onDuplicateRoot=null,tagPopover=null}){
  const notifyStudio=message=>onStatus?.(message);
  const readOnly=()=>workspace.isReadOnly?.()===true;
  const canEdit=()=>!busy&&!readOnly();
  const editButton=(label,action,style,testId)=>{
    const control=button(label,event=>{
      if(!canEdit())return;
      return action(event);
    },style);
    if(testId)control.setAttribute('data-testid',testId);
    return control;
  };
  const nodeKindOf=node=>node.library_type||node.type||(Array.isArray(node.items)?'unit':'class');
  const openEdit=(node,{renameOnly=false,returnFocus=null}={})=>{
    const kind=nodeKindOf(node);
    const hasStudio=Boolean(libraryStudioUrl(entry,node)&&typeof onOpenStudio==='function');
    return openLibraryNodeDialog({
      kind,
      item:node,
      renameOnly,
      canEdit,
      onEditInStudio:hasStudio?()=>void onOpenStudio({entry,node,returnFocus}):null,
      onDone:async({name,patch})=>{
        if(renameOnly&&name!==node.title){await mutate({type:'rename',id:node.id,title:name});return true;}
        if(Object.keys(patch).length){await mutate({type:'patch',id:node.id,fields:patch});return true;}
        return true;
      }
    });
  };
  const openCreateChild=(parent,kind)=>openLibraryNodeDialog({
    kind,
    canEdit,
    onDone:async({name})=>{await mutate({type:'add',id:parent.id,kind,title:name});return true;}
  });
  const addChildMenu=(parent,kind)=>createAddNodeMenu({
    kind,
    disabled:!canEdit(),
    createLabel:'Create new '+kind,
    reuseLabel:'Add from '+kind+' Library',
    createTestId:'add-library-'+kind,
    reuseTestId:'reuse-library-'+kind,
    onCreate:()=>openCreateChild(parent,kind),
    onReuse:()=>openLibraryPicker({catalog,type:kind,onChoose:async(child,mode)=>{await mutate({type:'insert',id:parent.id,child,mode});}})
  });
  const edit=(node,actions)=>{
    const url=libraryStudioUrl(entry,node);
    if(url){
      const isReader=readOnly();
      const disabled=!isReader&&busy;
      const reason=disabled?libraryStudioDisabledReason({readOnly:false,blocked:true}):'';
      const action=button(isReader?'View in Studio':'Edit in Studio',async()=>{
        if(action.disabled||(!readOnly()&&busy)||typeof onOpenStudio!=='function')return;
        action.disabled=true;
        try{
          await onOpenStudio({entry,node,returnFocus:action});
        }catch(error){
          notifyStudio(error?.message||'Could not open Studio.');
        }finally{
          if(action.isConnected){
            const stillDisabled=!readOnly()&&isBlocked();
            action.disabled=stillDisabled;
            const nextReason=stillDisabled?libraryStudioDisabledReason({readOnly:false,blocked:true}):'';
            if(nextReason){action.title=nextReason;action.setAttribute('aria-description',nextReason);}
            else{action.title='';action.removeAttribute?.('aria-description');}
          }
        }
      },'secondary classes-edit-in-studio');
      action.disabled=disabled;
      action.dataset.studioOpen='true';
      if(reason){action.title=reason;action.setAttribute('aria-description',reason);}
      actions.append(action);
    }
  };
  const kindIcon=kind=>{
    if(hasTemplate('hierarchy-icon-'+(kind==='class'||kind==='unit'||kind==='lesson'?kind:'assignment')+'-template')){
      return contentKindIcon(kind);
    }
    const text=kind==='unit'?'Unit':kind==='assignment'?'Assignment':'Lesson';
    return el('span','class-library-kind-pill class-library-kind-'+kind,text);
  };
  const buildNodeActions=({parent,node,index,isUnit,nodeKind,linked,row})=>{
    const upDisabled=!canEdit()||index===0;
    const downDisabled=!canEdit()||index===children(parent).length-1;
    const moveChoices=[
      ['Move up',()=>mutate({type:'move',id:node.id,direction:-1}),upDisabled],
      ['Move down',()=>mutate({type:'move',id:node.id,direction:1}),downDisabled],
      deleteNodeChoice({
        kind:nodeKind,
        title:node.title,
        linked,
        disabled:!canEdit(),
        confirmMessage:'Remove '+node.title+' from this template?',
        onDelete:()=>mutate({type:'remove',id:node.id})
      })
    ];
    if(linked){
      row.append(editButton('Detach',()=>void act(async()=>{
        if(!confirm(formatDetachConfirmation(nodeKind,node,{workspace:entry.library_type})))return;
        await detachLibraryNode({
          catalog,
          kind:node.type||'unit',
          libraryId:node.library_id,
          onDetach:resolved=>mutate({type:'detach',id:node.id,resolved})
        });
      }),'secondary','detach-library-node'),createRowMenu('More options ⌄',moveChoices));
      return;
    }
    const menuChoices=[
      ['Edit '+nodeKind,()=>openEdit(node),!canEdit()],
      ['Rename',()=>openEdit(node,{renameOnly:true}),!canEdit()],
      duplicateNodeChoice({kind:nodeKind,disabled:!canEdit(),onDuplicate:()=>mutate({type:'duplicate',id:node.id})}),
      addToLibraryChoice({disabled:!canEdit(),onAdd:()=>void act(()=>runAddToLibrary({
        catalog,
        source:node,
        kind:node.type||(node.items?'unit':null),
        onStatus:message=>onStatus?.(message)
      }))}),
      ...moveChoices
    ];
    if(isUnit)row.append(addChildMenu(node,'assignment'),addChildMenu(node,'lesson'));
    else{
      edit(node,row);
      if(nodeKind==='assignment'&&!isCanonicalQuizAssignment(node))row.append(editButton('Edit',event=>openEdit(node,{returnFocus:event.currentTarget}),'primary'));
    }
    row.append(createRowMenu('More options ⌄',menuChoices));
  };
  const walk=(parent,target)=>{
    for(const [index,node] of children(parent).entries()){
      const linked=directLink(node);
      const isUnit=Array.isArray(node.items)||(!node.type&&parent.library_type==='class');
      const nodeKind=isUnit?'unit':(node.type==='assignment'?'assignment':'lesson');
      const li=el('li',isUnit?'teaching-unit class-library-unit':'ordered-content-row class-library-item');
      li.setAttribute('data-library-node-id',node.id);
      const header=isUnit?el('div','unit-accordion-row class-library-unit-row'):li;
      const titleGroup=el('div','class-library-node-title');
      titleGroup.append(kindIcon(nodeKind),el('span','class-library-node-name',node.title));
      if(linked)titleGroup.append(createLinkedSourceBadge({kind:node.type||'unit',libraryId:node.library_id}));
      const row=el('div','hierarchy-row-actions class-library-node-actions');
      header.append(titleGroup,row);
      buildNodeActions({parent,node,index,isUnit,nodeKind,linked,row});
      if(isUnit){
        li.append(header);
        if(!linked&&Array.isArray(node.items)){
          const expandedPanel=el('div','unit-expanded-panel class-library-unit-body');
          const list=el('ul','class-library-items');
          walk(node,list);
          if(!list.childElementCount)list.append(el('li','class-library-empty-child','No lessons or assignments in this unit yet.'));
          expandedPanel.append(list);
          li.append(expandedPanel);
        }
      }
      target.append(li);
    }
  };
  const root=el('li','class-library-root-bar'),actions=el('div','hierarchy-row-actions class-library-root-actions');
  if(entry.library_type==='class')actions.append(addChildMenu(entry,'unit'));
  if(entry.library_type==='unit')actions.append(addChildMenu(entry,'assignment'),addChildMenu(entry,'lesson'));
  edit(entry,actions);
  if(entry.library_type==='assignment'&&!isCanonicalQuizAssignment(entry)){
    actions.append(editButton('Edit settings',event=>openEdit(entry,{returnFocus:event.currentTarget}),'primary','edit-library-settings'));
  }
  actions.append(
    editButton(entry.favorite?'★ Favorite':'☆ Favorite',()=>mutate({type:'favorite',id:entry.id,value:!entry.favorite}),'secondary','favorite-library-entry'),
    editButton('Edit tags',event=>{
      if(tagPopover?.open(entry,event.currentTarget))return;
      const value=prompt('Tags, comma separated',entry.tags.join(', '));
      if(value!==null)mutate({type:'tags',id:entry.id,tags:[...new Set(value.split(',').map(s=>s.trim()).filter(Boolean))]});
    },'secondary'),
    editButton('Copy '+entry.library_type,()=>void act(async()=>{
      const duplicate=await duplicateLibraryRootEntry({entry,workspace});
      await onDuplicateRoot?.(duplicate);
    }),'secondary')
  );
  root.append(actions);host.append(root);walk(entry,host);
  if(busy||readOnly())for(const control of host.querySelectorAll('button,select'))if(!control.dataset?.studioOpen)control.disabled=true;
}

function outlineItem(label,className='class-library-outline-item'){
  const li=document.createElement('li');li.className=className;li.textContent=label;return li;
}
function outlineLabel(node,isUnit){
  const prefix=isUnit?'Unit: ':(node.type==='assignment'?'Assignment: ':'Lesson: ');
  return prefix+node.title+(node.library_id?' (linked)':'');
}
function renderInstructionPreview(entry,host){
  host.replaceChildren();
  if(entry.library_type==='class'||entry.library_type==='unit'){
    const outline=el('ul','lp-outline');
    renderOutline(entry,outline);
    host.append(outline);
    return;
  }
  const comments=entry.comments||[];
  const markers=entry.annotations||[];
  for(const comment of comments){
    const text=commentDisplayText(comment);
    if(text)host.append(el('p','lp-text',text));
    for(const clip of comment.content?.videos||[]){
      host.append(el('div','lp-video',clip.title||'Instruction video'));
    }
  }
  if(markers.length)host.append(el('h4','','Timed instructions'));
  for(const marker of markers){
    const seconds=Math.floor(marker.timestampMs/1000);
    const time=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    const line=el('div','lp-marker');
    line.append(el('span','',time),el('span','',commentDisplayText(marker)||'Video instruction'));
    host.append(line);
  }
  if(!host.childElementCount)host.append(el('p','','No instructions in this template.'));
}
function renderOutline(entry,host){
  const nodes=entry.units||entry.items||[];
  for(const unit of nodes){
    const isUnit=Array.isArray(unit.items)||entry.library_type==='class';
    const li=outlineItem(outlineLabel(unit,isUnit),isUnit?'teaching-unit class-library-preview-unit':'ordered-content-row class-library-preview-item');
    const list=document.createElement('ul');list.className='class-library-items';
    for(const item of unit.items||[])list.append(outlineItem(outlineLabel(item,false),'ordered-content-row class-library-preview-item'));
    if(list.childElementCount)li.append(list);
    host.append(li);
  }
  if(!nodes.length){
    const empty=entry.library_type==='class'?'No units in this template.':entry.library_type==='unit'?'No items in this unit.':'Open in Studio to view or edit content.';
    host.append(outlineItem(empty,'class-library-empty-child'));
  }
}
export async function resolveEntryForExport(entry,catalogService){
  if(!catalogService?.dependencies||(entry.library_type!=='class'&&entry.library_type!=='unit'))return entry;
  const deps=await catalogService.dependencies(entry);
  const expandItem=node=>{
    if(directLink(node)&&node.library_id){
      const target=deps.get(node.library_id);
      if(!target)throw Error('Linked Library entry '+node.library_id+' is unavailable.');
      return {...target,type:node.type||(target.library_type==='assignment'?'assignment':'lesson'),title:node.title||target.title};
    }
    return node;
  };
  const expandUnit=node=>{
    const source=directLink(node)&&node.library_id?deps.get(node.library_id):node;
    if(!source)throw Error('Linked Library unit '+node.library_id+' is unavailable.');
    return {...source,title:node.title||source.title,items:(source.items||[]).map(expandItem)};
  };
  if(entry.library_type==='class'){
    return exportBranchToLibrary({...entry,units:(entry.units||[]).map(expandUnit)},'class',{tags:entry.tags,favorite:entry.favorite});
  }
  return exportBranchToLibrary({...entry,items:(entry.items||[]).map(expandItem)},'unit',{tags:entry.tags,favorite:entry.favorite});
}

function mountLibraryBrowserHeader(page, {type, heading, picker}) {
  const headerSlot = page.querySelector('[data-workspace-header-slot]');
  if (!headerSlot) {
    if (!picker) hydrateWorkspaceHeader(page.querySelector('.portal-topbar'), {workspace: type});
    return;
  }
  const createSlot = el('span', 'class-library-create-slot'); createSlot.setAttribute('data-create-slot', '');
  const navSlot = el('div', 'class-library-nav-links'); navSlot.setAttribute('data-library-nav', '');
  const refreshBtn = button('Refresh', () => {}, 'secondary'); refreshBtn.setAttribute('data-refresh', '');
  const exportBtn = button('Export library (.zip)', () => {}, 'secondary'); exportBtn.setAttribute('data-library-export', ''); exportBtn.hidden = true;
  const importBtn = button('Import library (.zip)', () => {}, 'secondary'); importBtn.setAttribute('data-library-import', ''); importBtn.hidden = true;
  const importFile = el('input'); importFile.type = 'file'; importFile.accept = '.zip,application/zip'; importFile.hidden = true; importFile.setAttribute('data-library-import-file', '');
  const {header} = createWorkspaceHeader({
    workspace: type,
    heading,
    headerClass: 'teaching-library-toolbar class-library-topbar',
    brandClass: 'brand class-library-brand',
    toolbarClass: 'classes-toolbar class-library-toolbar-controls',
    search: {ariaLabel: 'Search templates', placeholder: 'Search titles or tags…'},
    actions: [createSlot],
    moreMenu: {
      className: 'teaching-menu class-library-more-menu',
      summaryText: 'More..',
      summaryLabel: 'More library tools',
      navLabel: 'Library tools',
      items: [navSlot, refreshBtn, exportBtn, importBtn]
    },
    extraToolbarNodes: [importFile],
    accountClass: 'account-actions class-library-account-slot',
    accountDataSlot: true,
    back: {
      isButton: true,
      className: 'secondary class-library-close',
      label: picker ? 'Close' : '×',
      ariaLabel: 'Close ' + heading,
      title: 'Back to Classes'
    },
    includeNav: !picker
  });
  if (typeof headerSlot.replaceWith === 'function') headerSlot.replaceWith(header);
  else headerSlot.append(header);
}

/**
 * @param {any} host
 * @param {{onChoose?: any, onClose?: () => void, onOpenStudio?: any, workspace?: any, deletionImpact?: any, catalog?: any, storage?: any, type?: string, selectedEntryId?: any, accountId?: any}} [options]
 */
export function mountClassLibrary(host,{onChoose,onClose=()=>{},onOpenStudio=null,workspace,deletionImpact,catalog:libraryCatalog,storage=null,type='class',selectedEntryId=null}={}){
  if(!workspace)throw Error('An account-scoped Library workspace is required.');
  const page=cloneHtmlTemplate('class-library-browser-template');
  host.append(page);
  const heading=type[0].toUpperCase()+type.slice(1)+' Library';
  const picker=typeof onChoose==='function';
  mountLibraryBrowserHeader(page,{type,heading,picker});
  const get=part=>page.querySelector('[data-'+part+']');
  const search=get('search'),status=get('status'),entries=get('entries');
  const exportButton=get('library-export'),importButton=get('library-import'),importInput=get('library-import-file');
  const catalogService=libraryCatalog;
  page.querySelector('h1').textContent=heading;page.setAttribute('aria-label',heading);
  if(page.classList)page.classList.toggle('is-picker',picker);
  get('close').textContent=picker?'Close':'×';
  get('close').setAttribute('aria-label','Close '+heading);
  search.placeholder='Search titles or tags…';
  const readOnly=()=>workspace.isReadOnly?.()===true;
  const reader=()=>!picker&&readOnly();
  const manager=()=>!picker&&!reader();
  const controlsDisabled=id=>busy||reader()||blocked(id);
  const emptyMessage=term=>{
    if(busy)return 'Loading templates…';
    if(term||favoritesOnly||activeTag)return 'No matching templates.';
    if(reader())return 'No saved entries.';
    return 'No saved entries. Create one or add teaching material from Classes.';
  };
  get('picker-note').hidden=!picker;get('manager-note').hidden=picker;
  if(workspace&&!picker)get('manager-note').textContent=reader()
    ?'Read-only tab. Browse saved content; close the other editor and reload this tab to edit.'
    :'Create or expand an entry to manage reusable content. Linked children are edited at their source.';
  let catalog=[],busy=false,closed=false,refreshing=false;
  const canDismiss=()=>!busy||(picker&&refreshing);
  const expanded=new Set(selectedEntryId?[selectedEntryId]:[]);
  let favoritesOnly=false;
  let activeTag='';
  const filtersHost=get('library-filters');
  const favoriteFilter=button('☆ Favorites',()=>{favoritesOnly=!favoritesOnly;render();},'secondary');
  favoriteFilter.setAttribute('data-testid','filter-library-favorites');
  favoriteFilter.setAttribute('aria-pressed','false');
  if(!filtersHost)get('refresh').after(favoriteFilter);
  const preview=el('div');
  const routes={class:'class',unit:'composition',lesson:'unit',assignment:'assignment'};
  let previewId=null;
  const layout=picker?createLibraryPicker({
    dialog:host,root:page,heading,url:libraryUrl(routes[type]),search,favorites:favoriteFilter,
    filters:filtersHost,status,list:entries,close:get('close'),extra:get('refresh'),preview,
    back:()=>{previewId=null;layout.hide();}
  }):null;
  if(picker)search.placeholder='Search '+heading+' by title or tag…';
  const tagPopover=createTagPopoverEditor({
    prefix:'class-library-tags-'+type,
    noun:type,
    getKnownTags:()=>[...new Set(catalog.flatMap(item=>item.tags||[]))],
    onSave:async(target,tags)=>{
      await act(async()=>{
        if(reader())throw Error('This Library tab is read-only.');
        const next=editLibraryTree(target,{type:'tags',id:target.id,tags});
        await workspace.save(next);await localCatalog();
        status.textContent=pendingSummary()||'Template updated.';
      });
    }
  });
  const visibleEntryIds=()=>{
    const term=search.value.trim().toLocaleLowerCase();
    return catalog.filter(x=>(!favoritesOnly||x.favorite)&&(!activeTag||(x.tags||[]).includes(activeTag))&&(x.title+' '+x.tags.join(' ')).toLocaleLowerCase().includes(term)).map(x=>x.id);
  };
  const pluralLabel=type==='class'?'classes':type+'s';
  function reportAdded(insertedIds,baseMessage){
    return finalizeAdditiveInsertion({
      insertedIds,
      itemLabel:type,
      pluralLabel,
      baseMessage,
      getVisibleIds:visibleEntryIds,
      onStatus:msg=>{status.textContent=msg;}
    });
  }
  function mountCreateButton(){
    if(!manager())return;
    const create=button('+ Create '+type,()=>void openLibraryNodeDialog({
      kind:type,
      canEdit:()=>!controlsDisabled(),
      onDone:async({name})=>{
        await act(async()=>{
          const entry=prepareLibraryEntryForCreation({title:name,...(type==='class'?{units:[]}:type==='unit'?{items:[]}:{comments:[]})},type);
          await (typeof workspace.create==='function'?workspace.create(entry):workspace.save(entry));expanded.add(entry.id);await localCatalog();reportAdded([entry.id],pendingSummary()||'Template created.');
        });
        return true;
      }
    }),'primary');
    create.dataset.createTemplate='';
    const createSlot=get('create-slot');
    if(createSlot)createSlot.append(create);
    else get('refresh').after(create);
  }
  mountCreateButton();
  const pending=new Map();
  async function localCatalog(){catalog=await workspace.list();pending.clear();if(!readOnly())for(const rec of await workspace.records())if(rec.outbox)pending.set(rec.id,rec);}
  const blocked=id=>pending.has(id)&&pending.get(id).attempted!==false;
  function pendingSummary(){return [...pending.values()].map(rec=>rec.status==='pending'?'Saved locally; sync pending.':rec.status+': '+(rec.error||'Review required.')).join(' ');}
  function entryTitleText(entry){
    const rec=pending.get(entry.id);
    return entry.title+(rec?.outbox?.addCopy?' · '+(rec.status==='pending'?'Sync pending':'Needs attention'):'');
  }
  function entrySummaryText(entry){
    if(entry.library_type==='class'){
      const units=(entry.units||[]).length;
      const items=(entry.units||[]).reduce((sum,unit)=>sum+(unit.items?.length||0),0);
      return units+' '+(units===1?'unit':'units')+(items?' · '+items+' '+(items===1?'item':'items'):'');
    }
    if(entry.library_type==='unit'){
      const items=(entry.items||[]).length;
      return items+' '+(items===1?'item':'items');
    }
    if(entry.library_type==='assignment'){
      if(isCanonicalQuizAssignment(entry))return 'Assignment · Quiz';
      const fmt=EXPECTED_RESPONSE_FORMAT_OPTIONS.find(([val])=>val===(entry.expected_response_format||'choice'))?.[1];
      return fmt?'Assignment · '+fmt:'Assignment';
    }
    return 'Lesson';
  }
  function renderFilters(){
    favoriteFilter.setAttribute('aria-pressed',String(favoritesOnly));
    favoriteFilter.textContent=favoritesOnly?'★ Favorites':'☆ Favorites';
    if(!filtersHost)return;
    const tagCounts=new Map();
    for(const entry of catalog){
      for(const tag of entry.tags||[])tagCounts.set(tag,(tagCounts.get(tag)||0)+1);
    }
    if(activeTag&&!tagCounts.has(activeTag))activeTag='';
    const allBtn=button('All ('+catalog.length+')',()=>{favoritesOnly=false;activeTag='';render();},'secondary');
    allBtn.setAttribute('aria-pressed',String(!favoritesOnly&&!activeTag));
    filtersHost.replaceChildren(allBtn);
    if(!picker)filtersHost.append(favoriteFilter);
    for(const [tag,count] of [...tagCounts.entries()].sort((a,b)=>a[0].localeCompare(b[0]))){
      const pill=button(tag+' ('+count+')',()=>{activeTag=activeTag===tag?'':tag;render();},'secondary');
      pill.setAttribute('aria-pressed',String(activeTag===tag));
      filtersHost.append(pill);
    }
  }
  function reconcileLibraryCards(visible,oldCards,copyId){
    // A background addition keeps existing card nodes (and their controls) in
    // place. Only the affected card is inserted/replaced in sorted order.
    if(!copyId){entries.append(...visible);return;}
    for(const card of oldCards.values())if(!visible.includes(card))card.remove();
    for(const [index,card] of visible.entries()){
      if(entries.children[index]!==card)entries.insertBefore(card,entries.children[index]||null);
    }
  }
  function bindCardDisclosure(card,field,titleEl,entry){
    const toggleBtn=field('entry-toggle'),panel=field('entry-panel'),details=card.querySelector('details');
    if(toggleBtn&&panel){
      const applyOpen=open=>{
        panel.hidden=!open;
        toggleBtn.textContent=open?'▾':'▸';
        toggleBtn.setAttribute('aria-expanded',String(open));
        toggleBtn.setAttribute('aria-label',(open?'Collapse ':'Expand ')+entry.title);
      };
      applyOpen(expanded.has(entry.id));
      const toggle=()=>{
        const next=!expanded.has(entry.id);
        if(next)expanded.add(entry.id);else expanded.delete(entry.id);
        applyOpen(next);
      };
      toggleBtn.onclick=toggle;
      titleEl.onclick=toggle;
    }else if(details){
      details.open=expanded.has(entry.id);
      details.ontoggle=()=>{if(details.open)expanded.add(entry.id);else expanded.delete(entry.id);};
    }
  }
  function renderCardMeta(field,entry){
    const tagsHost=field('entry-tags');
    if(tagsHost){
      tagsHost.replaceChildren();
      for(const tag of entry.tags||[])tagsHost.append(el('span','library-tag-chip',tag));
      tagsHost.hidden=!(entry.tags&&entry.tags.length);
    }
    const metaHost=field('entry-meta');
    if(metaHost){
      metaHost.replaceChildren();
      if(entry.favorite)metaHost.append(el('span','class-library-fav-badge','★'));
      metaHost.append(el('span','class-library-summary-text',entrySummaryText(entry)));
    }
  }
  function renderPickerRow(entry){
    const actions=el('div');
    const choose=mode=>void act(async()=>{
      if(await onChoose(entry,mode)!==false){closed=true;tagPopover.dispose();unwatchCopies?.();onClose();}
    });
    const copy=button('Use as Copy',()=>choose('copy'));
    const link=button('Use as Link',()=>choose('link'));
    copy.dataset.copy='';
    link.dataset.link='';
    copy.disabled=controlsDisabled(entry.id);
    link.disabled=copy.disabled||entry.revision<1||pending.has(entry.id);
    link.title=entry.revision<1?'Save online before linking':'Follows source updates while active';
    copy.title='Create an independent copy';
    actions.append(copy,link);
    const summary=[entrySummaryText(entry),...(entry.tags||[])].join(' · ');
    return pickerRow({entry,title:entryTitleText(entry),summary,kind:type==='class'?'unit':type,actions,
      onPreview:()=>{
        previewId=entry.id;
        renderInstructionPreview(entry,preview);
        layout.show(entry.id,entry.title);
      }});
  }
  function renderCard(entry){
    const card=cloneHtmlTemplate('class-library-entry-template');
    card.dataset.libraryEntryId=entry.id;
    const field=part=>card.querySelector('[data-'+part+']');
    const titleEl=field('title');
    titleEl.textContent=entryTitleText(entry);
    const nameHost=card.querySelector('.class-library-entry-name');
    const iconKind=type==='class'||type==='unit'||type==='lesson'?type:'assignment';
    if(typeof nameHost?.prepend==='function'&&hasTemplate('hierarchy-icon-'+iconKind+'-template','svg')){
      nameHost.prepend(contentKindIcon(type));
    }
    bindCardDisclosure(card,field,titleEl,entry);
    renderCardMeta(field,entry);
    if(workspace&&!picker){
      treeControls(entry,field('outline'),{catalog:catalogService,workspace,act,busy:controlsDisabled(entry.id),isBlocked:()=>controlsDisabled(entry.id),onOpenStudio,onStatus:message=>{status.textContent=message;},onDuplicateRoot:async duplicate=>{await localCatalog();reportAdded([duplicate.id],pendingSummary()||'Template copied.');},tagPopover,mutate:async command=>{
        const change=async()=>{
        if(reader())throw Error('This Library tab is read-only.');
        const next=editLibraryTree(entry,command);
        await workspace.save(next);expanded.add(entry.id);await localCatalog();
        if(['add','insert','duplicate'].includes(command.type)){
          reportAdded([entry.id],pendingSummary()||(command.type==='insert'?'Item added to template.':command.type==='duplicate'?'Item copied.':'Template updated.'));
        }else{
          status.textContent=pendingSummary()||'Template updated.';
        }
        };
        if(busy)return change();
        return act(change);
      }});
    }else renderOutline(entry,field('outline'));
    field('copy').hidden=field('link').hidden=!picker;
    field('rename').hidden=field('delete').hidden=!manager();
    field('rename').onclick=()=>{
      if(reader()){void act(async()=>{throw Error('This Library tab is read-only.');});return;}
      void openLibraryNodeDialog({
        kind:type,
        item:entry,
        renameOnly:true,
        canEdit:()=>!controlsDisabled(entry.id),
        onDone:async({name})=>{
          await act(async()=>{
            if(reader())throw Error('This Library tab is read-only.');
            if(!name)throw Error('Template title is required.');
            if(workspace){await workspace.save({...entry,title:name});await localCatalog();status.textContent=pendingSummary()||'Template renamed.';}
          });
          return true;
        }
      });
    };
    field('delete').onclick=()=>void act(async()=>{
      if(reader())throw Error('This Library tab is read-only.');
      await confirmLibraryEntryDelete({
        entry,
        deletionImpact,
        onDelete:async()=>{
          if(workspace){await workspace.remove(entry);await localCatalog();status.textContent=pendingSummary()||'Template deleted.';}
        }
      });
    });
    for(const b of card.querySelectorAll('button')){
      if(!b.dataset?.studioOpen&&!b.hasAttribute?.('data-entry-toggle')&&!b.hasAttribute?.('data-title')){
        b.disabled=b.disabled||controlsDisabled(entry.id);
      }
    }
    return card;
  }
  function updateTransferControls(){
    const canExportZip=!picker&&Boolean(storage);
    const canImportZip=manager()&&Boolean(storage);
    if(exportButton){exportButton.hidden=!canExportZip;exportButton.disabled=busy||!canExportZip;}
    if(importButton){importButton.hidden=!canImportZip;importButton.disabled=busy||!canImportZip;}
  }
  function render(copyId=null){
    if(closed)return;
    const term=search.value.trim().toLocaleLowerCase();
    page.querySelector('.teaching-library-toolbar')?.toggleAttribute?.('data-read-only',reader());
    renderFilters();
    const oldCards=new Map([...entries.querySelectorAll(':scope > [data-library-entry-id]')].map(card=>[card.dataset.libraryEntryId,card]));
    const visible=[];
    if(!copyId)entries.replaceChildren();
    else for(const child of [...entries.children])if(!child.dataset.libraryEntryId)child.remove();
    for(const entry of catalog.filter(x=>(!favoritesOnly||x.favorite)&&(!activeTag||(x.tags||[]).includes(activeTag))&&(x.title+' '+x.tags.join(' ')).toLocaleLowerCase().includes(term))){
      if(copyId&&entry.id!==copyId&&oldCards.has(entry.id)){
        visible.push(oldCards.get(entry.id));continue;
      }
      visible.push(picker?renderPickerRow(entry):renderCard(entry));
    }
    reconcileLibraryCards(visible,oldCards,copyId);
    if(layout){
      const current=catalog.find(entry=>entry.id===previewId);
      if(current)renderInstructionPreview(current,preview);
      layout.sync();
    }
    if(!entries.childElementCount){
      const empty=document.createElement('p');empty.className='empty-card class-library-empty';empty.textContent=emptyMessage(term);
      entries.append(empty);
    }
    if(manager())for(const rec of pending.values())if(['conflict','rejected'].includes(rec.status)){
      const button=document.createElement('button');button.textContent='Discard local change: '+rec.id;button.disabled=busy;
      button.onclick=()=>void act(async()=>{if(confirm('Discard this local change and reload the saved entry?')){await workspace.discard(rec.id);await localCatalog();status.textContent=pendingSummary();}});entries.append(button);
    }
    get('refresh').disabled=busy;
    const create=page.querySelector('[data-create-template]');if(create)create.disabled=controlsDisabled();
    updateTransferControls();
    get('close').disabled=!canDismiss();
  }
  let activeAct=Promise.resolve();
  async function act(fn,isRefresh=false){
    if(busy||closed)return;
    refreshing=isRefresh;busy=true;status.textContent='';render();
    const work=(async()=>{
      try{await fn();if(workspace)await localCatalog();}catch(error){status.textContent=error.message||'Class Library request failed.';}
      finally{busy=refreshing=false;render();}
    })();
    activeAct=work;
    return work;
  }
  function exportZip(){
    return act(async()=>{
      if(!storage)throw Error('Export is unavailable.');
      if(!catalog.length){status.textContent='There are no saved entries to export.';return;}
      const result=await exportLibraryZip(structuredClone(catalog),{
        libraryType:type,storage,
        prepareEntry:entry=>resolveEntryForExport(entry,catalogService),
        onProgress:(index,total)=>{status.textContent='Exporting '+index+' of '+total+'…';}
      });
      status.textContent='Exported '+result.entries+' entries, '+result.videos+' videos, and '+result.attachments+' attachments.';
    });
  }
  function importZip(file){
    if(!file)return;
    return (async()=>{
      while(busy&&!closed)await activeAct;
      if(closed)return;
      return act(async()=>{
        if(reader())throw Error('This Library tab is read-only.');
        if(!storage)throw Error('Import is unavailable.');
        status.textContent='Reading library archive…';
        const preflight=await preflightLibraryZip(file,{libraryType:type});
        if(closed||reader())throw Error('This Library tab is read-only.');
        await localCatalog();
        const preview=await previewLibraryZip(file,{libraryType:type,preflight,existingEntries:catalog,storage});
        if(!preview.entries.length){status.textContent='Nothing to import.';return;}
        const decision=await confirmLibraryZipImport({heading,preview,duplicates:preview.duplicates});
        if(!decision.confirmed){status.textContent='Import canceled.';return;}
        const {selectedIndices,skippedCount}=selectLibraryImportEntries(preview,decision);
        if(!selectedIndices.length){
          status.textContent='Skipped '+skippedCount+' identical entries; nothing new to import.';
          return;
        }
        const imported=await importLibraryZip(file,{
          libraryType:type,preflight,storage,selectedIndices,
          uploadVideo:videoFile=>stageLibraryVideoLocally(storage,videoFile),
          onProgress:(index,total)=>{status.textContent='Importing '+index+' of '+total+'…';}
        });
        await importPreparedLibraryEntries({
          entries:imported.entries,
          type,
          workspace,
          skippedCount,
          onLocalSync:localCatalog,
          pendingSummary,
          onAdded:reportAdded
        });
      });
    })();
  }
  function refresh(){
    return act(async()=>{
      if(workspace){await localCatalog();render();await workspace.refresh();await localCatalog();status.textContent=pendingSummary()||catalog.length+' saved '+(catalog.length===1?type:pluralLabel);return;}
    },true);
  }
  async function syncLocal(){
    if(closed||!workspace)return;
    await localCatalog();
    render();
  }
  let copyUpdates=Promise.resolve();
  const unwatchCopies=workspace.watchCopies?.(id=>{
    copyUpdates=copyUpdates.catch(()=>{}).then(async()=>{
      if(closed)return;
      await localCatalog();
      if(closed)return;
      if(!busy){
        render(id);
        status.textContent=pendingSummary()||catalog.length+' cached templates.';
      }
    });
  });
  get('refresh').onclick=()=>void refreshWithReleaseCheck(refresh);
  if(exportButton)exportButton.onclick=()=>void exportZip();
  if(importButton&&importInput){
    importButton.onclick=()=>{if(!busy&&manager())importInput.click();};
    importInput.onchange=event=>{
      const file=event.target.files?.[0]||null;event.target.value='';
      if(file)void importZip(file);
    };
  }
  get('close').onclick=()=>{if(canDismiss()){closed=true;tagPopover.dispose();unwatchCopies?.();onClose();}};
  search.oninput=()=>render();
  void refresh();
  return {isBusy:()=>busy,refresh,syncLocal,dismiss:get('close').onclick};
}
export function openLibraryPicker({catalog,type,onChoose}){
  const dialog=document.createElement('dialog');dialog.className='unit-library-dialog';
  dialog.setAttribute('aria-label',(type?type[0].toUpperCase()+type.slice(1)+' ':'')+'Library picker');
  document.body.append(dialog);
  const browser=mountClassLibrary(dialog,{type,workspace:catalog.workspace(type),catalog,onChoose,onClose:()=>dialog.close()});
  dialog.addEventListener('cancel',e=>{e.preventDefault();browser.dismiss();});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
}
