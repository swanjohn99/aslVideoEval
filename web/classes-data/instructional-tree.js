// Shared native-HTML-template tree renderer for Classes and the 4 instructional Libraries.
// Context-specific controls (lifecycle, schedules, student access, tags, move actions)
// are injected via explicit adapter callbacks.
import {cloneHtmlTemplate,button,el} from './views/controls.js';
import {createNodeNameControl,createLinkedSourceBadge,createInheritedLockBadge} from './hierarchy-ui.js';
import {branchExpanded,setBranchExpanded} from '../cloud-portal-order.js';
import {decorateTeacherContentRow} from '../class-browser.js';

export function createTreeExpansionState(initialOpenRoots=[]){
  const openRoots=new Set(initialOpenRoots);
  const openUnits=new Set();
  const searchRoots=new Map();
  const searchUnits=new Map();
  return {
    openRoots,
    openUnits,
    searchRoots,
    searchUnits,
    isRootExpanded:(id,searching,hasMatches)=>branchExpanded(openRoots,searchRoots,id,searching,hasMatches),
    toggleRoot:(id,searching,expanded)=>setBranchExpanded(openRoots,searchRoots,id,searching,!expanded),
    isUnitExpanded:(id,searching,hasMatches)=>branchExpanded(openUnits,searchUnits,id,searching,hasMatches),
    toggleUnit:(id,searching,expanded)=>setBranchExpanded(openUnits,searchUnits,id,searching,!expanded),
    clearSearch:()=>{searchRoots.clear();searchUnits.clear();}
  };
}

function appendAll(container,nodes){
  if(!container||!nodes)return;
  for(const node of nodes)if(node)container.append(node);
}

function configureBranchExpander(expander,{kind,node,expanded,onToggle,panelId,expanderTitle,expanderAriaLabel}){
  expander.onclick=onToggle;
  expander.dataset.classFocusKey=kind+':'+node.id;
  expander.setAttribute('aria-expanded',String(expanded));
  if(expanded&&panelId)expander.setAttribute('aria-controls',panelId);
  if(expanderTitle)expander.title=expanderTitle;
  if(expanderAriaLabel)expander.setAttribute('aria-label',expanderAriaLabel);
}

const BRANCH_ROW_DEFAULTS={
  enabled:true,
  linked:false,
  linkedSource:null,
  inheritedLock:null,
  panelId:'',
  expanderTitle:'',
  expanderAriaLabel:'',
  metaClass:'class-row-metadata',
  nameExtras:[],
  leadingActions:[],
  trailingActions:[],
  metaExtras:[],
  studentsCell:null
};

export function renderHierarchyBranchRow(options){
  const opts={...BRANCH_ROW_DEFAULTS,...options};
  const {kind,node,expanded,onToggle,onOpen,onRename,enabled,linked,linkedSource,inheritedLock,panelId,expanderTitle,expanderAriaLabel,metaClass,nameExtras,leadingActions,trailingActions,metaExtras,studentsCell}=opts;
  const nameEnabled=opts.nameEnabled??enabled;
  const renameEnabled=opts.renameEnabled??nameEnabled;
  const editDisabled=opts.editDisabled??!enabled;
  const row=cloneHtmlTemplate('hierarchy-branch-row-template');
  row.classList.add(kind+'-accordion-row');
  row.dataset.accordionId=node.id;
  configureBranchExpander(row.querySelector('.accordion-toggle'),{kind,node,expanded,onToggle,panelId,expanderTitle,expanderAriaLabel});

  const name=createNodeNameControl({
    kind,
    title:node.title||node.name,
    onOpen,
    onRename,
    enabled:nameEnabled,
    renameEnabled,
    branch:true
  });
  if(!nameEnabled){
    const titleBtn=name.querySelector('[data-title]');
    if(titleBtn)titleBtn.disabled=true;
  }
  if(linked&&linkedSource){
    name.append(createLinkedSourceBadge({kind:linkedSource.kind||kind,libraryId:linkedSource.libraryId}));
  }else if(inheritedLock){
    name.append(createInheritedLockBadge(inheritedLock));
  }
  appendAll(name,nameExtras);
  row.querySelector('.accordion-name').replaceWith(name);

  const actions=row.querySelector('.hierarchy-row-actions');
  const editBtn=button('Edit',onOpen,'primary');
  editBtn.disabled=editDisabled;
  actions.append(editBtn);
  appendAll(actions,leadingActions);
  appendAll(actions,trailingActions);

  const meta=row.querySelector('.class-row-metadata');
  meta.className=metaClass;
  appendAll(meta,metaExtras);

  if(studentsCell)row.append(studentsCell);
  return row;
}

const CONTENT_ROW_DEFAULTS={
  enabled:true,
  linked:false,
  linkedSource:null,
  inheritedLock:null,
  libraryNodeId:null,
  searchMatch:false,
  allowWithoutLifecycle:false,
  nameExtras:[],
  studentsCell:null,
  lifecycleEl:null,
  studioButton:null,
  moreActions:[]
};

export function renderHierarchyContentRow(options){
  const opts={...CONTENT_ROW_DEFAULTS,...options};
  const {item,kind,onOpen,onRename,enabled,linked,linkedSource,inheritedLock,libraryNodeId,searchMatch,allowWithoutLifecycle,nameExtras,studentsCell,lifecycleEl,studioButton,moreActions}=opts;
  const nameEnabled=opts.nameEnabled??enabled;
  const renameEnabled=opts.renameEnabled??nameEnabled;
  const group=cloneHtmlTemplate('hierarchy-content-row-template');
  const row=group.firstElementChild;
  row.dataset.contentId=item.id;
  if(libraryNodeId)row.setAttribute('data-library-node-id',libraryNodeId);

  const name=createNodeNameControl({
    kind,
    title:item.title||item.name,
    onOpen,
    onRename,
    enabled:nameEnabled,
    renameEnabled,
    branch:false
  });
  appendAll(name,nameExtras);
  if(studentsCell)row.append(studentsCell);
  row.querySelector('.content-outline-name').replaceWith(name);
  if(lifecycleEl)row.append(lifecycleEl);
  if(searchMatch)row.classList.add('class-search-match');

  decorateTeacherContentRow(row,item,name,onOpen,{allowWithoutLifecycle});
  const actions=row.querySelector('.hierarchy-row-actions');
  if(!enabled&&actions){
    for(const control of actions.querySelectorAll('button'))control.disabled=true;
  }
  if(actions&&studioButton)actions.prepend(studioButton);
  if(linked&&linkedSource){
    name.append(createLinkedSourceBadge({kind:linkedSource.kind||kind,libraryId:linkedSource.libraryId}));
  }else if(inheritedLock){
    name.append(createInheritedLockBadge(inheritedLock));
  }
  appendAll(row.querySelector('.browser-actions .row-menu-options'),moreActions);
  return group;
}

export function renderHierarchyItemsPanel({items,panelId='',emptyText='No lessons or assignments yet. Use the buttons above to add content.',renderItem}){
  const contents=cloneHtmlTemplate('hierarchy-unit-panel-template');
  const list=contents.querySelector('.ordered-teaching-content');
  if(panelId)contents.id=panelId;
  for(let index=0;index<items.length;index++){
    list.append(renderItem(items[index],index,items.length));
  }
  if(!items.length)list.append(el('p','empty-card',emptyText));
  return contents;
}

export function renderHierarchyUnitCard({libraryNodeId=null,branchRow,expanded,renderPanel}){
  const box=cloneHtmlTemplate('hierarchy-unit-card-template');
  if(libraryNodeId)box.setAttribute('data-library-node-id',libraryNodeId);
  box.append(branchRow);
  if(expanded&&renderPanel){
    const panel=renderPanel();
    if(panel)box.append(panel);
  }
  return box;
}

export function renderHierarchyRootPanel({panelId='',fullTitle='',units=[],emptyText='No units yet. Add a unit to organize lessons and assignments.',renderUnit=null,renderCustomBody=null}){
  const panel=cloneHtmlTemplate('hierarchy-class-panel-template');
  if(panelId)panel.id=panelId;
  if(fullTitle){
    const titleEl=el('div','hierarchy-full-title',fullTitle);
    titleEl.hidden=true;
    panel.prepend(titleEl);
  }
  const unitsHost=panel.querySelector('.teaching-units');
  if(renderCustomBody){
    unitsHost.append(renderCustomBody());
    return panel;
  }
  for(let index=0;index<units.length;index++){
    unitsHost.append(renderUnit(units[index],index,units.length));
  }
  if(!units.length)unitsHost.append(el('p','empty-card',emptyText));
  return panel;
}
