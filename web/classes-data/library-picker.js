// The host owns filtering, permissions and selection. Both picker types use
// the same viewport, list rows and preview navigation.
import {button, el} from './views/controls.js';

const paths = {
  search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l6 6',
  video:'M2 5h13v14H2z M15 10l7-4v12l-7-4z',
  note:'M5 2h10l4 4v16H5zM9 11h6M9 15h4',
  unit:'M3 7h18v14H3zM5 3h14M9 11h6',
  lesson:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',
  copy:'M9 9h12v12H9z M5 15H3V3h12v2',
  link:'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2',
  eye:'M2 12Q12 -3 22 12Q12 27 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  open:'M14 3h7v7M21 3L10 14 M10 5H4v15h15v-6',
  close:'M5 5l14 14M5 19L19 5'
};
function icon(kind){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(ns,'path');
  path.setAttribute('d',paths[kind]||paths.note);
  svg.append(path);
  return svg;
}

export function createLibraryPicker({dialog,root,heading,url,search,favorites,filters,status,list,close,extra,preview,back}){
  dialog.classList.add('library-picker');
  root.className='lp-shell';
  const header=el('div','lp-header');
  const title=el('h2','','Add from Library');
  const full=el('a','lp-full');
  full.append(icon('open'),el('span','','Open full library'));
  full.href=url;
  full.target='_blank';
  full.rel='noopener';
  full.setAttribute('aria-label','Open full library');
  close.className='lp-close';
  close.title='Close';
  close.replaceChildren(icon('close'));
  header.append(title,el('span','lp-name',heading),full,close);
  const tools=el('div','lp-tools');
  const label=el('label','lp-search');
  search.autofocus=true;
  search.setAttribute('aria-label',search.placeholder||'Search library');
  label.append(icon('search'),search);
  tools.append(label,favorites);
  if(extra)tools.append(extra);
  const bar=el('div','lp-bar');
  filters.className='lp-tags';
  status.className='lp-status';
  bar.append(filters,status);
  list.className='lp-results';
  const body=el('div','lp-body');
  const pane=el('section','lp-pane');
  pane.setAttribute('aria-label','Preview');
  const top=el('div','lp-preview-head');
  const name=el('h3');
  const dismiss=button('Back to list',()=>back(),'lp-back');
  top.append(name,dismiss);
  preview.classList.add('lp-preview');
  const footer=el('div','lp-footer');
  pane.append(top,preview,footer);
  pane.hidden=true;
  body.append(list,pane);
  root.replaceChildren(header,tools,bar,body);
  let selected=null;
  let actionSlot=null;
  // The preview uses the row's actual buttons, including their permission state.
  function restoreActions(){
    if(actionSlot)actionSlot.append(...footer.childNodes);
    actionSlot=null;
  }
  function sync(){
    if(pane.hidden)return;
    const rows=[...list.querySelectorAll('.lp-row')];
    const active=rows.find(row=>row.dataset.entryId===selected);
    if(selected&&!active){back();return;}
    restoreActions();
    for(const row of rows){
      const current=row===active;
      row.classList.toggle('lp-current',current);
      row.querySelector('.lp-view').setAttribute('aria-expanded',String(current));
    }
    actionSlot=active?.querySelector('.lp-actions');
    if(actionSlot)footer.append(...actionSlot.childNodes);
    footer.hidden=!footer.childElementCount;
  }
  function show(id,text){
    selected=id;
    name.textContent=text;
    pane.hidden=false;
    body.classList.add('lp-split');
    preview.scrollTop=0;
    sync();
    dismiss.focus({preventScroll:true});
  }
  function hide(){
    const previous=list.querySelector('.lp-current');
    const returnFocus=pane.contains(document.activeElement);
    pane.hidden=true;
    body.classList.remove('lp-split');
    restoreActions();
    selected=null;
    if(previous){
      previous.classList.remove('lp-current');
      const trigger=previous.querySelector('.lp-view');
      trigger.setAttribute('aria-expanded','false');
      if(returnFocus)trigger.focus({preventScroll:true});
    }
  }
  return {show,hide,sync,title};
}

export function pickerRow({entry,title,summary,kind,disabled,linkPending=false,onChoose,onPreview}){
  const row=el('article','lp-row');
  row.dataset.entryId=entry.id;
  row.dataset.libraryEntryId=entry.id;
  const view=button('',onPreview,'lp-view');
  view.setAttribute('aria-expanded','false');
  view.setAttribute('aria-label','Preview '+title);
  const mark=el('span','lp-mark');
  mark.append(icon(kind));
  const info=el('span','lp-info');
  const name=el('strong','',title);
  if(entry.favorite)name.append(el('span','lp-star',' ★'));
  info.append(name,el('span','lp-summary',summary));
  const peek=el('span','lp-peek','Preview');
  peek.prepend(icon('eye'));
  view.append(mark,info,peek);
  const actions=el('div','lp-actions');
  const synced=entry.revision>0;
  for(const mode of ['copy','link']){
    const link=mode==='link';
    const label=link?'Use as Link':'Use as Copy';
    const action=button('',()=>onChoose(mode),link?'primary':'secondary');
    action.append(icon(mode),label);
    action.dataset[mode]='';
    action.setAttribute('aria-label',label+' · '+title);
    action.disabled=disabled||(link&&(!synced||linkPending));
    action.title=link?(synced?'Follows source updates while active':'Save online before linking'):'Create an independent copy';
    if(link&&entry.library_type==='response')action.dataset.testid='select-response-entry';
    actions.append(action);
  }
  row.append(view,actions);
  return row;
}
