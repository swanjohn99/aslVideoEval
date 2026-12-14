export const el=(tag,cls='',value='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value)n.textContent=value;return n;};
export function field(label,input){const l=el('label','',label);l.append(input);return l;}
export function button(label,fn,cls='secondary'){const b=el('button',cls,label);b.type='button';b.onclick=fn;return b;}
export function section(key,title){const n=el('section','class-settings-section');n.dataset.editorSection=key;if(title)n.append(el('h3','',title));return n;}

export function cloneHtmlTemplate(id){
  const root=document.getElementById(id)?.content?.firstElementChild;
  if(!root)throw Error('Missing HTML template: '+id);
  return root.cloneNode(true);
}
