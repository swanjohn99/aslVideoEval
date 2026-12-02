import {sameTag,tagKey} from './collection-tag-model.js';
export function renderTagRow(host,tags,{disabled=false,onEdit,clickable=false,showEditButton=true}){
  host.replaceChildren();
  for(const value of tags||[]){
    const chip=document.createElement(clickable?'button':'span');chip.className='library-tag-chip';chip.textContent=value;if(clickable){chip.type='button';chip.disabled=disabled;chip.setAttribute('aria-haspopup','dialog');chip.setAttribute('aria-label','Edit tags: '+value);chip.onclick=()=>onEdit(chip);}host.append(chip);
  }
  if(!showEditButton)return;
  const button=document.createElement('button');button.type='button';button.className='quiet library-edit-tags';button.textContent='Edit tags';button.disabled=disabled;
  button.setAttribute('aria-haspopup','dialog');button.onclick=()=>onEdit(button);host.append(button);
}
export function renderTagChoices(host,{known,draft,disabled=false,limit=12,onChange}){
  const unique=new Map();
  for(const tag of [...known,...draft])if(!unique.has(tagKey(tag)))unique.set(tagKey(tag),tag);
  host.replaceChildren();
  for(const tag of [...unique.values()].sort((a,b)=>a.localeCompare(b))){
    const checked=draft.some(value=>sameTag(value,tag)),button=document.createElement('button');
    button.type='button';button.className='secondary';button.textContent=(checked?'✓ ':'')+tag;button.dataset.tagValue=tag;
    button.setAttribute('aria-pressed',String(checked));button.disabled=disabled||(!checked&&draft.length>=limit);
    button.onclick=()=>{onChange(checked?draft.filter(value=>!sameTag(value,tag)):[...draft,tag]);[...host.children].find(el=>el.dataset.tagValue===tag)?.focus();};
    host.append(button);
  }
}
export function positionTagPopover(pop,anchor){
  const rect=anchor.getBoundingClientRect();pop.showPopover();
  const width=pop.offsetWidth,height=pop.offsetHeight;
  pop.style.left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12))+'px';
  pop.style.top=Math.max(12,Math.min(rect.bottom+8,window.innerHeight-height-12))+'px';
  pop.querySelector('button')?.focus({preventScroll:true});
}
export function tagFilterButton({tag,count,key=tagKey(tag),selected,onToggle}){
  const button=document.createElement('button');button.type='button';button.className='secondary';button.dataset.tag=key;
  button.setAttribute('aria-pressed',String(selected));button.setAttribute('aria-label',tag+' ('+count+')');
  button.append(document.createTextNode(tag));const number=document.createElement('span');number.className='tag-count';number.textContent=String(count);button.append(number);
  button.onclick=onToggle;return button;
}
export function configureFavoriteButton(button,{favorite,disabled=false,onToggle,noun='entry'}){
  button.type='button';button.classList.add('secondary','teaching-library-favorite');button.textContent=favorite?'★':'☆';
  button.setAttribute('aria-label',favorite?'Remove favorite':'Favorite '+noun);button.setAttribute('aria-pressed',String(!!favorite));
  button.disabled=disabled;button.onclick=onToggle;return button;
}

// One picker markup and control binding for Classes and all three libraries.
export function tagPickerMarkup(prefix,{noun='entry',placeholder='e.g. greetings',popover='auto',inline=false}={}){
  return `<div id="${prefix}-tag-popover" class="${inline?'library-tag-inline':'library-tag-popover'}" ${inline?'role="group" aria-label="Edit tags"':`popover="${popover}" role="dialog" aria-label="Edit tags"`}><div class="library-tag-popover-heading"><strong>Tags</strong><span id="${prefix}-tag-count"></span></div><div id="${prefix}-existing-tags" class="teaching-library-existing-tags" role="group" aria-label="Assign tags to ${noun}"></div><label for="${prefix}-new-tag-input">New tags</label><div class="teaching-library-new-tag"><input id="${prefix}-new-tag-input" placeholder="${placeholder}" aria-label="New tags, comma separated"><button type="button" id="${prefix}-add-tag" class="secondary">Add</button></div><p id="${prefix}-tag-note" class="form-note" role="status"></p><div class="library-tag-popover-footer"><button id="${prefix}-cancel-tags" class="secondary" type="button">Cancel</button><button id="${prefix}-save-tags" class="primary" type="button">Save tags</button></div></div>`;
}
export function tagPickerElements(root,prefix){
  const element=suffix=>root.querySelector('#'+prefix+'-'+suffix);
  return {pop:element('tag-popover'),existing:element('existing-tags'),input:element('new-tag-input'),count:element('tag-count'),note:element('tag-note'),add:element('add-tag'),cancel:element('cancel-tags'),save:element('save-tags')};
}
export function bindTagPicker(elements,{onAdd,onCancel,onSave}){
  elements.add.addEventListener('click',()=>onAdd(elements.input.value));
  elements.input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();onAdd(elements.input.value);}});
  elements.cancel.addEventListener('click',onCancel);
  elements.save.addEventListener('click',onSave);
}
export function renderTagPickerControls(elements,{known,draft,disabled=false,changed,onChange}){
  renderTagChoices(elements.existing,{known,draft,disabled,onChange});
  elements.count.textContent=draft.length+' / 12';
  elements.input.disabled=disabled;elements.add.disabled=disabled;elements.save.disabled=disabled||!changed;
}
