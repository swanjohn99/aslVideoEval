// Stable, bookmarkable routes for the shared teaching libraries.
const types = {class:'class',unit:'lesson',assignment:'assignment',response:'response',composition:'unit'};
export function libraryUrl(type='unit') {
  return '/library?type='+ (Object.hasOwn(types,type)?types[type]:'lesson');
}
export function libraryType(search='') {
  const type=new URLSearchParams(search).get('type');
  return type==='class'?'class':type==='unit'?'composition':type==='assignment'?'assignment':type==='response'?'response':'unit';
}
export function legacyLibraryType(hash='') {
  return hash==='#unit-lesson-library'?'unit':hash==='#assignment-library'?'assignment':
    hash==='#teacher-response-library'?'response':null;
}

export const library2Url='/library?type=response&collection=library2';
export const isLibrary2Page=()=>['/library2','/library2/'].includes(globalThis.location?.pathname)||
  (['/library','/library/'].includes(globalThis.location?.pathname)&&new URLSearchParams(globalThis.location.search).get('collection')==='library2');
export const allocateLibrary2Id=()=> 'l2-'+crypto.randomUUID();
export const inResponseCollection=(entry,second)=>entry.id.startsWith('l2-')===second;
