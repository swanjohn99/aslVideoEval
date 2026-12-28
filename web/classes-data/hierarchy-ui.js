// Shared hierarchy UI primitives for Classes and the 4 instructional Libraries.
import {cloneHtmlTemplate,el} from './views/controls.js';
import {openNodeEditor} from './views/node-editor.js';
import {contentKindIcon,decorateMenuIcons} from '../class-browser.js';
import {createTagPicker,tagPickerElements,bindTagPicker,renderTagPickerControls,positionTagPopover} from '../collection-tags.js';
import {sameTag} from '../collection-tag-model.js';

export {openNodeEditor};

export const hasHtmlTemplate=(id,selector=null)=>{
  if(typeof document==='undefined')return false;
  const tpl=/** @type {HTMLTemplateElement|null} */(document.getElementById?.(id));
  const root=tpl?.content?.firstElementChild;
  if(!root)return false;
  return selector?Boolean(root.querySelector?.(selector)):true;
};
const realTemplate=hasHtmlTemplate;

export function createRowMenu(label,choices,{cls='',run=fn=>fn(),decorate=true}={}){
  let d,summary,options;
  const useTemplate=realTemplate('hierarchy-menu-template','.row-menu-options');
  if(useTemplate){
    d=cloneHtmlTemplate('hierarchy-menu-template');
    summary=d.querySelector('summary');
    options=d.querySelector('.row-menu-options');
  }else{
    d=el('details','row-menu');
    summary=el('summary');
    options=el('div','row-menu-options');
    d.append(summary,options);
  }
  if(cls){if(d.classList)d.classList.add(cls);else d.className=(d.className?d.className+' ':'')+cls;}
  summary.textContent=label;
  const useActionTemplate=realTemplate('hierarchy-menu-action-template')&&useTemplate;
  for(const [text,fn,disabled,reason,testId] of choices){
    const action=useActionTemplate
      ? cloneHtmlTemplate('hierarchy-menu-action-template')
      : el('button','secondary');
    if(!useActionTemplate)action.type='button';
    action.textContent=text;
    action.disabled=Boolean(disabled);
    action.onclick=()=>{if(disabled)return;d.open=false;run(fn);};
    if(testId)action.setAttribute('data-testid',testId);
    if(reason)action.title=reason;
    options.append(action);
    if(reason)options.append(el('p','form-note',reason));
  }
  if(decorate&&useTemplate&&realTemplate('hierarchy-menu-icon-edit-template'))decorateMenuIcons(d);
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

function configureNameTitle(title,{kind,titleText,onOpen,enabled,branch,openTitle,openAriaLabel}){
  const stateLabel=enabled?'Edit ':'Read-only ';
  title.className=branch?'secondary accordion-name-button':'content-title';
  title.textContent=titleText;
  title.onclick=onOpen;
  title.disabled=!enabled&&!branch;
  title.title=openTitle||(stateLabel+kind);
  title.setAttribute('aria-label',openAriaLabel||(stateLabel+kind+' '+titleText));
}

function configureRenameButton(wrap,rename,{showRename,onRename,enabled,renameAriaLabel,titleText}){
  if(!showRename||!onRename){rename?.remove();return;}
  const btn=rename||el('button','quiet rename-trigger','✎');
  if(!rename){btn.type='button';wrap.append(btn);}
  btn.onclick=onRename;btn.disabled=!enabled;
  btn.setAttribute('aria-label',renameAriaLabel||('Rename '+titleText));
}

export function createNodeNameControl({
  kind,
  title:titleText,
  onOpen,
  onRename=null,
  enabled=true,
  renameEnabled=enabled,
  branch=false,
  openTitle='',
  openAriaLabel='',
  renameAriaLabel='',
  showRename=true
}){
  const iconKind=kind==='class'||kind==='unit'||kind==='lesson'?kind:'assignment';
  const cls=branch?'accordion-name':'content-outline-name';
  const useTemplate=realTemplate('hierarchy-teacher-name-template','[data-title]');
  const wrap=useTemplate?cloneHtmlTemplate('hierarchy-teacher-name-template'):el('div',cls);
  const title=useTemplate?wrap.querySelector('[data-title]'):el('button','',titleText);
  if(useTemplate){
    wrap.className=cls;
    if(realTemplate('hierarchy-icon-'+iconKind+'-template'))wrap.prepend(contentKindIcon(kind));
  }else{
    title.type='button';title.setAttribute('data-title','');wrap.append(title);
  }
  configureNameTitle(title,{kind,titleText,onOpen,enabled,branch,openTitle,openAriaLabel});
  configureRenameButton(wrap,useTemplate?wrap.querySelector('[data-rename]'):null,{showRename,onRename,enabled:renameEnabled,renameAriaLabel,titleText});
  return wrap;
}

export function createLinkedSourceBadge({kind,libraryId,label='Linked · Open source'}){
  const badge=el('a','button secondary',label);
  badge.href='/library?'+new URLSearchParams({type:kind,entry:libraryId});
  return badge;
}

export function createInheritedLockBadge({label='Locked by linked parent',explanation=''}){
  const badge=el('span','content-badge classes-inherited-lock-badge');
  if(realTemplate('hierarchy-icon-lock-template'))badge.append(cloneHtmlTemplate('hierarchy-icon-lock-template'));
  badge.append(document.createTextNode(label));
  if(explanation){
    badge.title=explanation;
    badge.setAttribute('aria-label',explanation);
  }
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
    if(root||!realTemplate('collection-tag-picker-template','[data-tag-part="existing-tags"]'))return Boolean(root);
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
