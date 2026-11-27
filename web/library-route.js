// Stable, bookmarkable routes for the three shared teaching libraries.
const types = {unit:'lesson',assignment:'assignment',response:'response',composition:'unit'};
export function libraryUrl(type='unit') {
  return '/library?type='+ (Object.hasOwn(types,type)?types[type]:'lesson');
}
export function libraryType(search='') {
  const type=new URLSearchParams(search).get('type');
  return type==='unit'?'composition':type==='assignment'?'assignment':type==='response'?'response':'unit';
}
export function legacyLibraryType(hash='') {
  return hash==='#unit-lesson-library'?'unit':hash==='#assignment-library'?'assignment':
    hash==='#teacher-response-library'?'response':null;
}
