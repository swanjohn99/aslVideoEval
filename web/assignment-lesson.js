// A ClipResponse assignment has one lesson: title plus description and/or video.
// The media value is an existing reference or a local-first queued upload.
export function lessonHasVideo({assetId=null, library=null, file=null}={}) {
  return !!(file || assetId || library?.asset_id || library?.job_id || library?.local_id);
}
export function hasAssignmentLessonContent({description='',descriptionNodes=[],assetId=null,library=null,file=null}={}) {
  const containsTextOrImage=nodes=>Array.isArray(nodes)&&nodes.some(node=>
    node?.type==='img'||node?.type==='attachment'||(node?.type==='text'&&!!node.text?.trim())||
    containsTextOrImage(node?.children));
  return !!String(description||'').trim() || containsTextOrImage(descriptionNodes) ||
    lessonHasVideo({assetId,library,file});
}
export function lessonNodeContainsImage(node) {
  return node?.type === 'img' ||
    (Array.isArray(node?.children) && node.children.some(lessonNodeContainsImage));
}
// Library entries can contain structured rich text; the legacy assignment
// instructions field is plain text. Never turn Library markup into HTML.
export function flattenLessonText(nodes) {
  return (Array.isArray(nodes) ? nodes : []).map(node => {
    if(node?.type==='text')return String(node.text||'');
    if(node?.type==='img')return '';
    if(node?.type==='attachment')return '[File: '+node.name+']';
    if(node?.type==='br')return '\n';
    const content=flattenLessonText(node?.children);
    return ['p','li','ul','ol'].includes(node?.type)?content+'\n':content;
  }).join('').trim();
}
