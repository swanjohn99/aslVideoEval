// Shared structured node contract, independent of the file's MIME type.
export const ATTACHMENT_MAX_BYTES=50*1024*1024;
export const IMAGE_MAX_BYTES=10*1024*1024;
const imageTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',apng:'image/apng',webp:'image/webp',gif:'image/gif',bmp:'image/bmp',avif:'image/avif',heic:'image/heic',heif:'image/heif',tif:'image/tiff',tiff:'image/tiff',ico:'image/x-icon',svg:'image/svg+xml'};
export function imageAttachmentMime(name){
  const ext=String(name||'').split('.').pop().toLowerCase();
  return Object.hasOwn(imageTypes,ext)?imageTypes[ext]:null;
}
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

 // Shared filename policy and bounded signature inspection. This is not a
 // general-purpose file decoder. read(offset,length) returns Uint8Array.
export function attachmentNameFailure(name,size){
  const mime=imageAttachmentMime(name);
  if(['image/gif','image/apng','image/svg+xml'].includes(mime))
    return {code:'IMAGE_UNSUPPORTED',message:'GIF, animated PNG and SVG are not supported. Choose a still JPEG or PNG.',status:415};
  if(mime&&size>IMAGE_MAX_BYTES)
    return {code:'IMAGE_TOO_LARGE',message:'Pictures must be no larger than 10 MiB. Choose a smaller picture.',status:413};
  if(!Number.isSafeInteger(size)||size<1||size>ATTACHMENT_MAX_BYTES)
    return {code:'ATTACHMENT_SIZE',message:'Attachments must be between 1 byte and 50 MiB.',status:413};
  return null;
}
const ascii=(bytes,start,end)=>String.fromCharCode(...bytes.subarray(start,end));
export async function inspectAttachmentPicture(size,read,{scanLargePng=false}={}){
  const b=await read(0,Math.min(32,size));
  if(b.length!==Math.min(32,size))throw Error('Attachment bytes unavailable.');
  const png=b.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v);
  const gif=['GIF87a','GIF89a'].includes(ascii(b,0,6));
  const picture=png||gif||(b[0]===255&&b[1]===216&&b[2]===255)||
    (ascii(b,0,4)==='RIFF'&&ascii(b,8,12)==='WEBP')||ascii(b,0,2)==='BM'||
    ['II*\x00','MM\x00*'].includes(ascii(b,0,4))||
    (b[0]===0&&b[1]===0&&b[2]===1&&b[3]===0)||
    (ascii(b,4,8)==='ftyp'&&['avif','avis','heic','heix','hevc','hevx','mif1','msf1'].includes(ascii(b,8,12)));
  if(gif)return {image:true,unsupported:true};
  if(png&&(size<=IMAGE_MAX_BYTES||scanLargePng)){
    // Valid APNG has acTL before the first IDAT. Skip ancillary chunk payloads
    // without allocating them. Invalid/truncated headers cannot pass as PNG.
    let offset=8;
    let headers=0;
    while(offset+12<=size&&headers++<4096){
      const h=await read(offset,8);
      if(h.length!==8)throw Error('Attachment bytes unavailable.');
      const length=new DataView(h.buffer,h.byteOffset,8).getUint32(0);
      const type=ascii(h,4,8);
      if(length>size-offset-12)return {image:true,invalid:true};
      if(type==='acTL')return {image:true,unsupported:true};
      if(type==='IDAT'||type==='IEND')return {image:true,invalid:type==='IEND'};
      offset+=length+12;
    }
    return {image:true,invalid:true};
  }
  return {image:picture};
}
export const blobPictureReader=blob=>(offset,length)=>blob.slice(offset,offset+length).arrayBuffer().then(b=>new Uint8Array(b));
export async function attachmentBytesFailure(name,size,read){
  const named=attachmentNameFailure(name,size);
  if(named)return named;
  const info=await inspectAttachmentPicture(size,read);
  if(info.unsupported)return {code:'IMAGE_UNSUPPORTED',message:'GIF and animated PNG are not supported. Choose a still picture.',status:415};
  if(info.image&&size>IMAGE_MAX_BYTES)return {code:'IMAGE_TOO_LARGE',message:'Pictures must be no larger than 10 MiB.',status:413};
  if(info.invalid)return {code:'IMAGE_INVALID',message:'Choose a valid picture.',status:422};
  return null;
}
