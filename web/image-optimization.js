import {IMAGE_MAX_BYTES,imageAttachmentMime,inspectAttachmentPicture,blobPictureReader} from './rich-text-attachment.js';

export const SCREEN_IMAGE_LONG_EDGE=2560;
export const SCREEN_JPEG_QUALITY=0.85;
export const FALLBACK_JPEG_QUALITY=SCREEN_JPEG_QUALITY/2;
export function imageFailure(code,message){return Object.assign(new Error(message),{code});}
export function isAttachmentImage(file){
  return String(file?.type||'').toLowerCase().startsWith('image/')||
    Boolean(imageAttachmentMime(file?.name));
}
export async function rejectUnsupportedAnimation(file){
  const mime=String(file.type||'').toLowerCase(),namedMime=imageAttachmentMime(file.name);
  if(['image/svg+xml','image/gif','image/apng'].includes(mime)||['image/svg+xml','image/gif','image/apng'].includes(namedMime))
    throw imageFailure('IMAGE_UNSUPPORTED','Choose a still raster picture instead of GIF, APNG or SVG.');
  const signatureInfo=await inspectAttachmentPicture(file.size,blobPictureReader(file),{scanLargePng:true});
  if(signatureInfo.unsupported)throw imageFailure('IMAGE_UNSUPPORTED','Choose a still picture instead of GIF or animated PNG.');
  if(signatureInfo.invalid)throw imageFailure('IMAGE_INVALID','Choose a valid raster picture.');
}
export function fitImageDimensions(width,height){
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1)
    throw imageFailure('IMAGE_INVALID','Picture has invalid dimensions.');
  const scale=Math.min(1,SCREEN_IMAGE_LONG_EDGE/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
}

// The encoder receives at most two requests; encoding errors are terminal.
export async function encodePictureWithinLimit(encode,{width,height,lossless}){
  const first=await encode({width,height,quality:lossless?undefined:SCREEN_JPEG_QUALITY});
  if(first.size<=IMAGE_MAX_BYTES)return first;
  const second=await encode({
    width:lossless?Math.max(1,Math.floor(width/2)):width,
    height:lossless?Math.max(1,Math.floor(height/2)):height,
    quality:lossless?undefined:FALLBACK_JPEG_QUALITY
  });
  if(second.size<=IMAGE_MAX_BYTES)return second;
  throw imageFailure('IMAGE_TOO_LARGE','Picture is still larger than 10 MiB after compression. Choose a smaller picture.');
}
function imageName(name,extension){
  const base=String(name||'picture').replace(/\.[^.]+$/,'').slice(0,250)||'picture';
  return base+'.'+extension;
}

// Worker-only native preprocessing; no storage, network, DOM or account state.
export async function optimizeAttachmentImage(file){
  if(!(file instanceof File)||!file.size)throw imageFailure('IMAGE_INVALID','Choose a nonempty file.');
  const notices=[];
  await rejectUnsupportedAnimation(file);
  if(!isAttachmentImage(file))return {file,notices};
  const mime=String(file.type||'').toLowerCase();
  const namedMime=imageAttachmentMime(file.name);
  if(typeof createImageBitmap!=='function'||typeof OffscreenCanvas!=='function')
    throw imageFailure('IMAGE_WORKER_UNAVAILABLE','This browser cannot prepare pictures in the background.');
  let bitmap,canvas;
  try{
    try{bitmap=await createImageBitmap(file);}
    catch{throw imageFailure('IMAGE_INVALID','Choose a valid raster picture that this browser can open.');}
    const lossless=['image/png','image/webp'].some(type=>type===mime||type===namedMime);
    const type=lossless?'image/png':'image/jpeg';
    const {width,height}=fitImageDimensions(bitmap.width,bitmap.height);
    canvas=new OffscreenCanvas(width,height);
    const encode=async({width,height,quality})=>{
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d',{alpha:lossless});
      if(!ctx)throw imageFailure('IMAGE_ENCODE_FAILED','The browser could not prepare this picture.');
      if(!lossless){ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);}
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(bitmap,0,0,width,height);
      let blob;
      try{blob=await canvas.convertToBlob({type,quality});}
      catch{throw imageFailure('IMAGE_ENCODE_FAILED','The browser could not encode this picture. Choose another picture.');}
      if(!blob.size||blob.type!==type)
        throw imageFailure('IMAGE_ENCODE_FAILED','The browser could not encode this picture in the required format.');
      return blob;
    };
    const blob=await encodePictureWithinLimit(encode,{width,height,lossless});
    if(mime==='image/webp'||namedMime==='image/webp')
      notices.push('WebP was converted to PNG; animation, if present, was not retained.');
    return {file:new File([blob],imageName(file.name,lossless?'png':'jpg'),{type,lastModified:file.lastModified}),notices};
  }finally{
    if(canvas){canvas.width=0;canvas.height=0;}
    bitmap?.close();
  }
}
