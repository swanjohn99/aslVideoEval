// Shared hierarchy UI primitives for Classes and the 4 instructional Libraries.
import {cloneHtmlTemplate,el} from './views/controls.js';
import {openNodeEditor} from './views/node-editor.js';
import {contentKindIcon,decorateMenuIcons} from '../class-browser.js';
import {createTagPicker,tagPickerElements,bindTagPicker,renderTagPickerControls,positionTagPopover} from '../collection-tags.js';
import {sameTag} from '../collection-tag-model.js';

export {openNodeEditor};

const hasTemplate=id=>typeof document!=='undefined'&&Boolean(document.getElementById?.(id));

export function createRowMenu(label,choices,{cls='',run=fn=>fn(),decorate=true}={}){
  let d,summary,options;
  if(hasTemplate('hierarchy-menu-template')){
    d=cloneHtmlTemplate('hierarchy-menu-template');
    summary=d.querySelector('summary');
    options=d.querySelector('.row-menu-options');
  }else{
    d=el('details','row-menu');
    summary=el('summary');
    options=el('div','row-menu-options');
    d.append(summary,options);
  }
  if(cls)d.classList.add(cls);
  summary.textContent=label;
  for(const [text,fn,disabled,reason,testId] of choices){
    const action=hasTemplate('hierarchy-menu-action-template')
      ? cloneHtmlTemplate('hierarchy-menu-action-template')
      : el('button','secondary');
    if(!hasTemplate('hierarchy-menu-action-template'))action.type='button';
    action.textContent=text;
    action.disabled=Boolean(disabled);
    action.onclick=()=>{if(disabled)return;d.open=false;run(fn);};
    if(testId)action.setAttribute('data-testid',testId);
    if(reason)action.title=reason;
    options.append(action);
    if(reason)options.append(el('p','form-note',reason));
  }
  if(decorate&&hasTemplate('hierarchy-menu-icon-edit-template'))decorateMenuIcons(d);
  return d;
}

export function createAddNodeMenu({
  kind,
  disabled=false,
  createLabel='Create new '+kind,
  reuseLabel='Add from '+kind+' Library',
  createTestId='create-'+kind,
  reuseTestId=undefined,
  reuseDisabled=disabled,
  onCreate,
  onReuse,
  run=fn=>fn()
}){
  const choices=[[createLabel,onCreate,disabled,undefined,createTestId]];
  if(onReuse)choices.push([reuseLabel,onReuse,reuseDisabled,undefined,reuseTestId]);
  const control=createRowMenu('+'+kind[0].toUpperCase()+kind.slice(1)+' ⌄',choices,{cls:'hierarchy-add-menu',run});
  control.setAttribute('data-testid','add-'+kind+'-menu');
  return control;
}

export function createNodeNameControl({
  kind,
  title:titleText,
  onOpen,
  onRename=null,
  enabled=true,
  branch=false,
  openTitle='',
  openAriaLabel='',
  renameAriaLabel='',
  showRename=true
}){
  if(hasTemplate('hierarchy-teacher-name-template')){
    const n=cloneHtmlTemplate('hierarchy-teacher-name-template');
    const title=n.querySelector('[data-title]');
    const rename=n.querySelector('[data-rename]');
    n.className=branch?'accordion-name':'content-outline-name';
    if(hasTemplate('hierarchy-icon-'+(kind==='class'||kind==='unit'||kind==='lesson'?kind:'assignment')+'-template')){
      n.prepend(contentKindIcon(kind));
    }
    title.className=branch?'secondary accordion-name-button':'content-title';
    title.textContent=titleText;
    title.onclick=onOpen;
    title.disabled=!enabled&&!branch;
    title.title=openTitle||(enabled?'Edit '+kind:'Read-only '+kind);
    title.setAttribute('aria-label',openAriaLabel||((enabled?'Edit ':'Read-only ')+kind+' '+titleText));
    if(showRename&&onRename){
      rename.onclick=onRename;
      rename.disabled=!enabled;
      rename.setAttribute('aria-label',renameAriaLabel||('Rename '+titleText));
    }else{
      rename.remove();
    }
    return n;
  }
  const wrap=el('div',branch?'accordion-name':'content-outline-name');
  const title=el('button',branch?'secondary accordion-name-button':'content-title',titleText);
  title.type='button';title.setAttribute('data-title','');title.onclick=onOpen;
  wrap.append(title);
  if(showRename&&onRename){
    const rename=el('button','quiet rename-trigger','✎');
    rename.type='button';rename.disabled=!enabled;rename.onclick=onRename;
    rename.setAttribute('aria-label',renameAriaLabel||('Rename '+titleText));
    wrap.append(rename);
  }
  return wrap;
}

export function createLinkedSourceBadge({kind,libraryId,label='Linked · Open source'}){
  const badge=el('a','button secondary',label);
  badge.href='/library?'+new URLSearchParams({type:kind,entry:libraryId});
  return badge;
}

export function createTagPopoverEditor({prefix='library-entry-tags',noun='entry',getKnownTags,onSave}){
  let root=null,elements=null,activeEntry=null,draft=[],initial=[];
  const sameSet=(a,b)=>a.length===b.length&&a.every(tag=>b.some(other=>sameTag(tag,other)));
  const sync=()=>{
    if(!elements)return;
    renderTagPickerControls(elements,{
      known:getKnownTags(),
      draft,
      changed:!sameSet(draft,initial),
      onChange:next=>{draft=next;sync();}
    });
  };
  const ensure=()=>{
    if(root||!hasTemplate('collection-tag-picker-template'))return Boolean(root);
    root=createTagPicker(prefix,{noun});
    elements=tagPickerElements(root,prefix);
    document.body.append(root);
    bindTagPicker(elements,{
      onAdd:raw=>{
        const parts=String(raw||'').split(',').map(s=>s.trim()).filter(Boolean);
        if(!parts.length)return;
        for(const part of parts){
          if(draft.length>=12)break;
          if(!draft.some(t=>sameTag(t,part)))draft=[...draft,part];
        }
        elements.input.value='';
        sync();
      },
      onCancel:()=>{elements.pop.hidePopover?.();},
      onSave:async()=>{
        if(!activeEntry)return;
        const target=activeEntry,next=[...draft];
        elements.pop.hidePopover?.();
        await onSave(target,next);
      }
    });
    return true;
  };
  return {
    open(entry,anchor){
      if(!ensure())return false;
      activeEntry=entry;
      initial=[...(entry.tags||[])];
      draft=[...initial];
      elements.input.value='';
      elements.note.textContent='';
      sync();
      positionTagPopover(elements.pop,anchor);
      return true;
    },
    dispose(){root?.remove();root=null;elements=null;activeEntry=null;}
  };
}
