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
// Picture size from bounded header reads, for decoding within a budget (#366).
// Returns {width,height,rotated} in stored pixel order (rotated: displayed
// width/height are swapped), {unsupported:true} for recognized formats the
// resize pipeline does not handle, or {invalid:true}. Never reads pixel data.
const unavailable=()=>Error('Attachment bytes unavailable.');
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const size2=(width,height,rotated=false)=>width>0&&height>0?{width,height,rotated}:{invalid:true};
function webpDimensions(b,v){
  const chunk=ascii(b,12,16),u24=i=>b[i]|b[i+1]<<8|b[i+2]<<16;
  if(chunk==='VP8X')return size2(u24(24)+1,u24(27)+1);
  if(chunk==='VP8 '&&b[23]===0x9d&&b[24]===1&&b[25]===0x2a)
    return size2(v.getUint16(26,true)&0x3fff,v.getUint16(28,true)&0x3fff);
  if(chunk==='VP8L'&&b[20]===0x2f){const bits=v.getUint32(21,true);return size2((bits&0x3fff)+1,(bits>>>14&0x3fff)+1);}
  return {invalid:true};
}
function isUnsupportedPictureHeader(b){
  if(['GIF87a','GIF89a'].includes(ascii(b,0,6)))return true;
  if(b.length<4)return false;
  return ['II*\x00','MM\x00*'].includes(ascii(b,0,4))||(b[0]===0&&b[1]===0&&b[2]===1&&b[3]===0);
}
export async function readPictureDimensions(size,read){
  const b=await read(0,Math.min(32,size));
  if(b.length!==Math.min(32,size))throw unavailable();
  const v=view(b);
  if(b.length>=24&&[137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x))
    return ascii(b,12,16)==='IHDR'?size2(v.getUint32(16),v.getUint32(20)):{invalid:true};
  if(b.length>=30&&ascii(b,0,4)==='RIFF'&&ascii(b,8,12)==='WEBP')return webpDimensions(b,v);
  if(b.length>=26&&ascii(b,0,2)==='BM'){
    const core=v.getUint32(14,true)===12;
    return core?size2(v.getUint16(18,true),v.getUint16(20,true)):size2(v.getInt32(18,true),Math.abs(v.getInt32(22,true)));
  }
  if(b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255)return jpegDimensions(size,read);
  if(b.length>=12&&ascii(b,4,8)==='ftyp')return isobmffDimensions(size,read,v.getUint32(0));
  return isUnsupportedPictureHeader(b)?{unsupported:true}:{invalid:true};
}
function isJpegSofMarker(marker){
  return marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker);
}
async function readJpegSof(read,offset,length,rotated){
  if(length<7)return {invalid:true};
  const f=await read(offset+5,4);
  if(f.length!==4)throw unavailable();
  return size2(f[2]<<8|f[3],f[0]<<8|f[1],rotated);
}
async function jpegDimensions(size,read){
  let offset=2,rotated=false;
  for(let segments=0;offset+4<=size&&segments<4096;segments++){
    const h=await read(offset,4);
    if(h.length!==4)throw unavailable();
    if(h[0]!==255)return {invalid:true};
    const marker=h[1];
    if(marker===255){offset++;continue;}
    if(marker===1||marker>=0xd0&&marker<=0xd8){offset+=2;continue;}
    if(marker===0xd9||marker===0xda)return {invalid:true};
    const length=h[2]<<8|h[3];
    if(length<2||offset+2+length>size)return {invalid:true};
    if(isJpegSofMarker(marker))return readJpegSof(read,offset,length,rotated);
    if(marker===0xe1&&!rotated)rotated=[5,6,7,8].includes(exifOrientation(await read(offset+4,length-2)));
    offset+=2+length;
  }
  return {invalid:true};
}
function exifOrientation(s){
  if(s.length<14||ascii(s,0,6)!=='Exif\x00\x00')return 1;
  const t=s.subarray(6),v=view(t),le=ascii(t,0,2)==='II';
  if(!le&&ascii(t,0,2)!=='MM')return 1;
  const ifd=v.getUint32(4,le);
  if(ifd+2>t.length)return 1;
  for(let i=0,count=v.getUint16(ifd,le);i<count&&ifd+14+i*12<=t.length;i++){
    const entry=ifd+2+i*12;
    if(v.getUint16(entry,le)===0x0112)return v.getUint16(entry+8,le);
  }
  return 1;
}
// AVIF only (HEIC/HEIF share the container but Chromium cannot decode them).
// Uses the largest ispe property (the full image for grids) and irot.
async function isobmffDimensions(size,read,ftypLength){
  if(ftypLength<16||ftypLength>4096||ftypLength>size)return {invalid:true};
  const ftyp=await read(0,ftypLength);
  if(ftyp.length!==ftypLength)throw unavailable();
  const brands=[ascii(ftyp,8,12)];
  for(let i=16;i+4<=ftypLength;i+=4)brands.push(ascii(ftyp,i,i+4));
  if(!brands.includes('avif')&&!brands.includes('avis'))return {unsupported:true};
  const box=async(offset,end)=>{
    const h=await read(offset,16),hv=view(h);
    if(h.length<8)return null;
    let length=hv.getUint32(0),header=8;
    if(length===1){if(h.length<16)return null;length=hv.getUint32(8)*2**32+hv.getUint32(12);header=16;}
    else if(length===0)length=end-offset;
    return length>=header&&offset+length<=end?{type:ascii(h,4,8),start:offset+header,end:offset+length}:null;
  };
  const children=async(start,end,visit)=>{
    for(let offset=start,count=0;offset<end&&count<1024;count++){
      const child=await box(offset,end);
      if(!child)return false;
      if(await visit(child))return true;
      offset=child.end;
    }
    return false;
  };
  const find=async(start,end,type)=>{let found=null;await children(start,end,c=>c.type===type&&(found=c));return found;};
  const meta=await find(0,size,'meta');
  const iprp=meta&&await find(meta.start+4,meta.end,'iprp');
  const ipco=iprp&&await find(iprp.start,iprp.end,'ipco');
  if(!ipco)return {invalid:true};
  let width=0,height=0,rotated=false;
  await children(ipco.start,ipco.end,async c=>{
    if(c.type==='ispe'&&c.end-c.start>=12){
      const p=view(await read(c.start+4,8));
      if(p.byteLength===8&&p.getUint32(0)*p.getUint32(4)>width*height){width=p.getUint32(0);height=p.getUint32(4);}
    }
    if(c.type==='irot'&&c.end>c.start)rotated=Boolean((await read(c.start,1))[0]&1);
    return false;
  });
  return size2(width,height,rotated);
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
