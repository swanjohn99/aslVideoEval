// Shared authorized inline raster rendering for full rich-text surfaces.
export function appendRichTextPicture(chip,node,{mime,load,className,download}){
  if(!mime?.startsWith('image/')||mime==='image/svg+xml'||!load)return;
  const img=document.createElement('img');
  img.className=className;img.alt=typeof node.alt==='string'?node.alt:node.name;img.loading='lazy';chip.append(img);
  void Promise.resolve().then(load).then(data=>{
    if(!chip.isConnected)return;
    const url=URL.createObjectURL(new Blob([data],{type:mime}));
    img.onload=img.onerror=()=>URL.revokeObjectURL(url);img.src=url;
  }).catch(error=>{img.hidden=true;if(download)download.title=error.message;});
}
