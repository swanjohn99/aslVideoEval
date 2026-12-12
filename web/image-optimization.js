import {IMAGE_MAX_BYTES,imageAttachmentMime} from './rich-text-attachment.js';

export const SCREEN_IMAGE_LONG_EDGE=2560;
export const SCREEN_JPEG_QUALITY=0.85;
const qualities=[SCREEN_JPEG_QUALITY,0.75,0.6,0.45,0.3];
const encode=(canvas,type,quality)=>new Promise((resolve,reject)=>{
  canvas.toBlob(blob=>blob?.size&&blob.type===type?resolve(blob):reject(Error('The browser could not encode this picture.')),type,quality);
});
const imageName=(name,extension)=>{
  const base=String(name||'picture').replace(/\.[^.]+$/,'').slice(0,250)||'picture';
  return base+'.'+extension;
};

// Run once, before immutable IDs, hashing and IndexedDB persistence. Non-images
// remain byte-for-byte unchanged. Canvas output is typically tagged at 96 DPI.
export async function optimizeAttachmentImage(file,{onNotice=()=>{}}={}){
  const mime=String(file.type||'').toLowerCase();
  const namedMime=imageAttachmentMime(file.name);
  if(!mime.startsWith('image/')&&!namedMime)return file;
  if(mime==='image/svg+xml'||namedMime==='image/svg+xml')throw Error('Choose a raster picture instead of SVG.');
  let bitmap;
  try{bitmap=await createImageBitmap(file);}
  catch{throw Error('Choose a valid raster picture.');}
  try{
    const header=new Uint8Array(await file.slice(0,6).arrayBuffer());
    const isGif=String.fromCharCode(...header)==='GIF87a'||String.fromCharCode(...header)==='GIF89a';
    // Native canvas cannot encode animation; preserve small GIFs exactly.
    if(isGif&&file.size<=IMAGE_MAX_BYTES)
      return new File([file],imageName(file.name,'gif'),{type:'image/gif',lastModified:file.lastModified});
    const canvas=document.createElement('canvas');
    const ratio=Math.min(1,SCREEN_IMAGE_LONG_EDGE/Math.max(bitmap.width,bitmap.height));
    let width=Math.max(1,Math.round(bitmap.width*ratio));
    let height=Math.max(1,Math.round(bitmap.height*ratio));
    // PNG retains crisp screenshot text and alpha; WebP may also contain alpha.
    const lossless=['image/png','image/webp'].includes(mime)||['image/png','image/webp'].includes(namedMime);
    const type=lossless?'image/png':'image/jpeg';
    try{
      for(;;){
        canvas.width=width;canvas.height=height;
        const ctx=canvas.getContext('2d',{alpha:lossless});
        if(!ctx)throw Error('The browser could not prepare this picture.');
        if(!lossless){ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);}
        ctx.imageSmoothingQuality='high';
        ctx.drawImage(bitmap,0,0,width,height);
        for(const quality of lossless?[undefined]:qualities){
          const blob=await encode(canvas,type,quality);
          if(blob.size<=IMAGE_MAX_BYTES){
            if(isGif)onNotice('This large GIF was saved as a still picture.');
            return new File([blob],imageName(file.name,lossless?'png':'jpg'),{type,lastModified:file.lastModified});
          }
        }
        if(width===1&&height===1)throw Error('The browser could not encode this picture within the upload limit.');
        width=Math.max(1,Math.floor(width*0.8));
        height=Math.max(1,Math.floor(height*0.8));
      }
    }finally{canvas.width=0;canvas.height=0;}
  }finally{bitmap.close();}
}
