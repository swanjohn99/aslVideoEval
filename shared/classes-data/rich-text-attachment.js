// Shared structured node contract, independent of the file's MIME type.
export const ATTACHMENT_MAX_BYTES=50*1024*1024;
export const IMAGE_MAX_BYTES=10*1024*1024;
const imageTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',bmp:'image/bmp',avif:'image/avif',heic:'image/heic',heif:'image/heif',tif:'image/tiff',tiff:'image/tiff',ico:'image/x-icon',svg:'image/svg+xml'};
export function imageAttachmentMime(name){
  const ext=String(name||'').split('.').pop().toLowerCase();
  return Object.hasOwn(imageTypes,ext)?imageTypes[ext]:null;
}
export const attachmentUploadMaxBytes=name=>imageAttachmentMime(name)?IMAGE_MAX_BYTES:ATTACHMENT_MAX_BYTES;
export const isAttachmentId=id=>typeof id==='string'&&/^attachment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
export function validAttachmentNode(node){
  return node?.type==='attachment'&&isAttachmentId(node.id)&&
    typeof node.name==='string'&&node.name.length>0&&node.name.length<=255&&
    !/[\x00-\x1f\x7f]/.test(node.name)&&Number.isSafeInteger(node.size)&&node.size>0&&
    node.size<=ATTACHMENT_MAX_BYTES&&Number.isSafeInteger(node.created_at)&&node.created_at>0;
}
export function collectAttachmentNodes(nodes){
  const found=new Map();
  function walk(list){
    for(const node of Array.isArray(list)?list:[]){
      if(validAttachmentNode(node))found.set(node.id,node);
      else if(node?.children)walk(node.children);
    }
  }
  walk(nodes);
  return [...found.values()];
}
export function attachmentSize(size){
  return size>=1048576?(size/1048576).toFixed(1)+' MB':
    size>=1024?(size/1024).toFixed(1)+' KB':size+' B';
}
