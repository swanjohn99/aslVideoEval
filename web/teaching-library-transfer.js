import {exportLibraryEntries,prepareLibraryImport} from './shared-library-operations.js';

// Files are written one at a time, so exporting a library does not hold every
// video in memory. Publish the catalog only after all media writes succeed.
export async function exportTeachingLibraryFolder(entries,{libraryType,directory,videoBlob,onProgress=()=>{}}){
  const folder=await directory.getDirectoryHandle(
    'clipresponse-'+(libraryType==='unit'?'lessons':libraryType==='response'?'responses':'assignments')+'-'+crypto.randomUUID(),{create:true});
  const media=await folder.getDirectoryHandle('media',{create:true});
  const sources=new Map(),records=[];
  const write=async(handle,data)=>{
    const writer=await handle.createWritable();
    try {await writer.write(data);await writer.close();}
    catch(error){await writer.abort().catch(()=>{});throw error;}
  };
  for(const [index,entry] of entries.entries()){
    onProgress(index+1,entries.length);
    const source=entry.local_id||entry.asset_id;
    if((entry.job_id||entry.local_id||entry.asset_id)&&!source)
      throw new Error('A pending video is unavailable locally. Wait for synchronization and retry.');
    let mediaFile=null;
    if(source){
      mediaFile=sources.get(source);
      if(!mediaFile){
        const blob=await videoBlob(source);
        if(!blob?.size)throw new Error('A library video is unavailable. Export was not completed.');
        const extension=blob.type.includes('mp4')?'mp4':blob.type.includes('quicktime')?'mov':'webm';
        mediaFile='media/'+crypto.randomUUID()+'.'+extension;
        await write(await media.getFileHandle(mediaFile.slice(6),{create:true}),blob);
        sources.set(source,mediaFile);
      }
    }
    records.push({...entry,media_file:mediaFile});
  }
  const catalog=exportLibraryEntries(records,{libraryType});
  await write(await folder.getFileHandle('library.json',{create:true}),catalog);
  return {entries:records.length,videos:sources.size};
}

export async function previewTeachingLibraryFolder(files,existingEntries,{libraryType}={}){
  const paths=files.map(file=>({file,path:(file.webkitRelativePath||file.name).replaceAll('\\','/')}));
  const catalogs=paths.filter(item=>/(?:^|\/)library\.json$/i.test(item.path));
  if(catalogs.length!==1)throw new Error('Choose an exported library folder containing one library.json file.');
  const catalog=catalogs[0];
  if(catalog.file.size>10*1024*1024)throw new Error('Library catalog must be at most 10 MB.');
  const prefix=catalog.path.slice(0,catalog.path.lastIndexOf('/')+1);
  const media=new Map(paths.filter(item=>item.path.startsWith(prefix+'media/'))
    .map(item=>[item.path.slice(prefix.length),item.file]));
  const ownAssets=new Set(existingEntries.map(entry=>entry.asset_id).filter(Boolean));
  const preview=prepareLibraryImport(await catalog.file.text(),existingEntries.filter(entry=>entry.library_type===libraryType),{
    libraryType,resolveAsset:id=>ownAssets.has(id),resolveMedia:path=>{
      const file=media.get(path);return !!file?.size && file.size<=2*1024**3;
    }
  });
  return {...preview,media};
}
