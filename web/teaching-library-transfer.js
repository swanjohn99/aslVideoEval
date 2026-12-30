import {exportLibraryEntries,prepareLibraryImport} from './shared-library-operations.js';
import {createZipWriter,createZipDownloadSink,openZipArchive,MAX_VIDEO_BYTES,MAX_ATTACHMENT_BYTES} from './library-zip.js';
import {analyzeLibraryZipDuplicates} from './library-import-duplicates.js';

export const LIBRARY_ZIP_FORMAT='clipresponse-library-zip';
export const LIBRARY_ZIP_VERSION=1;
const MAX_CATALOG_BYTES=10*1024*1024;
const libraryNames=new Map([
  ['class','Class'],['unit','Unit'],['lesson','Lesson'],['assignment','Assignment'],['response','Teacher Response']
]);
const validatedArchives=new WeakMap();
const MAX_JSON_DEPTH=32;
const SAFE_MEDIA_PATH=/^media\/[a-zA-Z0-9_.-]+$/;
const SAFE_ATTACHMENT_PATH=/^attachments\/[a-zA-Z0-9_.-]+$/;

function videoExtension(blob){
  const mime=String(blob?.type||'').toLowerCase();
  if(mime.includes('mp4'))return 'mp4';
  if(mime.includes('quicktime'))return 'mov';
  return 'webm';
}

function safeFileSegment(name='file'){
  const clean=String(name).replace(/[^a-zA-Z0-9_.-]+/g,'_').replace(/^\.+/, '').slice(0,80);
  return clean||'file';
}

function isAttachmentNode(node){
  return Boolean(node&&typeof node==='object'&&!Array.isArray(node)&&node.type==='attachment'&&typeof node.id==='string'&&node.id);
}

function defaultZipFilename(libraryType){
  const slug=String(libraryType||'library').replace(/[^a-z0-9_-]+/gi,'-').toLowerCase()||'library';
  return 'clipresponse-'+slug+'-library.zip';
}

async function exportAttachment(node,context){
  let archivePath=context.attachments.get(node.id);
  if(!archivePath){
    const blob=await context.readAttachment(node);
    if(!blob?.size)throw new Error('A library attachment is unavailable. Export was not completed.');
    archivePath='attachments/'+crypto.randomUUID()+'-'+safeFileSegment(node.name);
    await context.writer.addEntry(archivePath,blob);
    context.attachments.set(node.id,archivePath);
  }
  return {...node,id:archivePath};
}

async function exportVideoRef(source,context){
  if(!source)return null;
  let videoPath=context.videos.get(source);
  if(!videoPath){
    const blob=await context.readVideo(source);
    if(!blob?.size)throw new Error('A library video is unavailable. Export was not completed.');
    videoPath='media/'+crypto.randomUUID()+'.'+videoExtension(blob);
    await context.writer.addEntry(videoPath,blob);
    context.videos.set(source,videoPath);
  }
  return videoPath;
}

// Generic JSON <-> ZIP translator: walks arbitrary JSON and translates only
// Video references (assetId or asset_id/local_id) and attachment nodes into ZIP files.
// Inline images (data:image/...) and all library-specific fields stay untouched.
async function exportJsonValue(value,context,depth=0){
  if(depth>MAX_JSON_DEPTH)throw new Error('Library data nesting is too deep.');
  if(Array.isArray(value)){
    const out=[];
    for(const item of value)out.push(await exportJsonValue(item,context,depth+1));
    return out;
  }
  if(!value||typeof value!=='object')return value;
  if(isAttachmentNode(value))return exportAttachment(value,context);
  const videoSource=(typeof value.local_id==='string'&&value.local_id)||
    (typeof value.asset_id==='string'&&value.asset_id)||null;
  const videoPath=await exportVideoRef(videoSource,context);
  const out={};
  for(const [key,child] of Object.entries(value)){
    if(key==='local_id'||key==='job_id')continue;
    if(key==='assetId'){out.assetId=await exportVideoRef(child,context);continue;}
    out[key]=key==='asset_id'?videoPath:await exportJsonValue(child,context,depth+1);
  }
  if(videoPath&&!Object.hasOwn(out,'asset_id'))out.asset_id=videoPath;
  return out;
}

export async function exportLibraryZip(entries,{
  libraryType='library',
  filename=defaultZipFilename(libraryType),
  sink=null,
  storage=null,
  readVideo=id=>storage.videoBlob(id),
  readAttachment=node=>storage.attachmentBlob(node),
  prepareEntry=async entry=>entry,
  onProgress=()=>{}
}={}){
  if(!Array.isArray(entries))throw new Error('Library entries must be an array.');
  if(entries.length>1000)throw new Error('Export at most 1,000 entries in one library archive.');
  const targetSink=sink||await createZipDownloadSink(filename);
  const writer=createZipWriter(targetSink);
  const context={writer,readVideo,readAttachment,videos:new Map(),attachments:new Map()};
  try{
    const exported=[];
    for(const [index,rawEntry] of entries.entries()){
      onProgress(index+1,entries.length);
      const prepared=await prepareEntry(rawEntry);
      exported.push(await exportJsonValue(prepared,context));
    }
    const catalog=JSON.stringify({
      format:LIBRARY_ZIP_FORMAT,
      version:LIBRARY_ZIP_VERSION,
      libraryType,
      entries:exported
    },null,2);
    if(new TextEncoder().encode(catalog).byteLength>MAX_CATALOG_BYTES){
      throw new Error('Library catalog must be at most 10 MB.');
    }
    await writer.addEntry('library.json',catalog);
    await writer.finish();
    return {entries:exported.length,videos:context.videos.size,attachments:context.attachments.size};
  }catch(error){
    await writer.abort();
    throw error;
  }
}

function collectArchiveRefs(value,mediaRefs,attachmentRefs,depth=0,requiredVideos=null){
  if(depth>MAX_JSON_DEPTH)throw new Error('Library data nesting is too deep.');
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value)){
    for(const item of value)collectArchiveRefs(item,mediaRefs,attachmentRefs,depth+1,requiredVideos);
    return;
  }
  if(isAttachmentNode(value)){
    if(!SAFE_ATTACHMENT_PATH.test(value.id))throw new Error('Invalid library attachment path.');
    attachmentRefs.add(value.id);
  }
  if(typeof value.asset_id==='string'&&value.asset_id.startsWith('media/')&&!SAFE_MEDIA_PATH.test(value.asset_id)){
    throw new Error('Invalid library video path.');
  }
  if(typeof value.asset_id==='string'&&SAFE_MEDIA_PATH.test(value.asset_id)){
    mediaRefs.add(value.asset_id);
  }
  if(Object.hasOwn(value,'assetId')){
    if(typeof value.assetId!=='string'||!SAFE_MEDIA_PATH.test(value.assetId)){
      throw new Error('Invalid instructional video path.');
    }
    mediaRefs.add(value.assetId);
    requiredVideos?.add(value.assetId);
  }
  for(const child of Object.values(value))collectArchiveRefs(child,mediaRefs,attachmentRefs,depth+1,requiredVideos);
}

function validateCatalog(parsed,libraryType){
  if(parsed?.format!==LIBRARY_ZIP_FORMAT||parsed.version!==LIBRARY_ZIP_VERSION){
    throw new Error('Unsupported library .zip format or version.');
  }
  if(!libraryNames.has(parsed.libraryType))throw new Error('Missing or unsupported library type in library.json.');
  if(!Array.isArray(parsed.entries)||parsed.entries.length>1000){
    throw new Error('Invalid library.json. Expected a list of at most 1,000 entries.');
  }
  for(const entry of parsed.entries){
    if(!entry||typeof entry!=='object'||Array.isArray(entry))throw new Error('Invalid entry in library.json.');
    for(const key of ['library_type','libraryType','type']){
      if(Object.hasOwn(entry,key)&&entry[key]!==parsed.libraryType){
        throw new Error('An entry conflicts with the library type in library.json.');
      }
    }
  }
  if(libraryType!==null&&parsed.libraryType!==libraryType){
    const source=libraryNames.get(parsed.libraryType),destination=libraryNames.get(libraryType);
    throw new Error(`Wrong library type. Import this ${source} Library ZIP from the ${source} Library, not the ${destination} Library. No items were imported.`);
  }
}

async function checkReferences(archive,paths,label,maxBytes,warnings){
  for(const path of paths){
    const meta=archive.getMeta(path);
    if(meta?.uncompressed>maxBytes)throw new Error(label+' exceeds the library size limit.');
    if(!meta?.uncompressed)warnings.push({path,reason:label+' unavailable or exceeds size limit'});
    if(meta)await archive.checkHeader(path);
  }
}

// Only the directory, catalog and referenced headers are needed before confirmation.
async function readZipCatalog(file,libraryType){
  const archive=await openZipArchive(file);
  if(!archive.has('library.json'))throw new Error('Choose an exported library .zip file containing library.json.');
  let text;
  try{text=await archive.readText('library.json',{maxBytes:MAX_CATALOG_BYTES});}
  catch(error){
    if(error instanceof TypeError)throw new Error('Corrupt library.json encoding or compression.',{cause:error});
    throw error;
  }
  let parsed;
  try{parsed=JSON.parse(text);}
  catch{throw new Error('Invalid JSON in library.json.');}
  validateCatalog(parsed,libraryType);
  const mediaRefs=new Set(),attachmentRefs=new Set(),warnings=[];
  const requiredVideos=new Set();
  for(const entry of parsed.entries)collectArchiveRefs(entry,mediaRefs,attachmentRefs,0,requiredVideos);
  for(const path of requiredVideos){
    if(!archive.getMeta(path)?.uncompressed)throw new Error('Missing instructional video in archive: '+path);
  }
  await checkReferences(archive,mediaRefs,'Video',MAX_VIDEO_BYTES,warnings);
  await checkReferences(archive,attachmentRefs,'Attachment',MAX_ATTACHMENT_BYTES,warnings);
  return {archive,parsed,mediaRefs,attachmentRefs,warnings};
}

function checkedCatalog(file,libraryType,preflight){
  if(!libraryNames.has(libraryType))throw new Error('Choose a supported destination library type.');
  const saved=validatedArchives.get(preflight);
  if(saved&&saved.file===file&&saved.parsed.libraryType===libraryType)return saved;
  return readZipCatalog(file,libraryType);
}

// Keep parsed data private. A caller can reuse the token only for this Blob and destination.
export async function preflightLibraryZip(file,{libraryType}={}){
  const catalog=await checkedCatalog(file,libraryType);
  const token={};
  validatedArchives.set(token,{file,...catalog});
  return token;
}

export async function previewLibraryZip(file,{
  libraryType=null,preflight=null,
  existingEntries=null,
  storage=null,
  resolveExistingEntry=async entry=>entry
}={}){
  const inspection=libraryType===null&&!Array.isArray(existingEntries);
  const {archive,parsed,mediaRefs,attachmentRefs,warnings}=await (inspection
    ? readZipCatalog(file,null)
    : checkedCatalog(file,libraryType,preflight));
  const duplicates=Array.isArray(existingEntries)
    ? await analyzeLibraryZipDuplicates({
        archiveEntries:parsed.entries,
        existingEntries,
        archive,
        storage,
        libraryType:parsed.libraryType,
        resolveExistingEntry
      })
    : null;
  return {
    libraryType:parsed.libraryType,
    entries:structuredClone(parsed.entries),
    videos:mediaRefs.size,
    attachments:attachmentRefs.size,
    warnings,
    ...(duplicates?{duplicates}:{})
  };
}

async function importAttachment(node,context){
  let uploaded=context.attachments.get(node.id);
  if(!uploaded){
    const blob=await context.archive.readBlob(node.id,{maxBytes:MAX_ATTACHMENT_BYTES});
    const file=new File([blob],node.name||node.id.slice('attachments/'.length),{type:blob.type||'application/octet-stream'});
    uploaded=await context.uploadAttachment(file,structuredClone(node));
    context.attachments.set(node.id,uploaded);
  }
  return structuredClone(uploaded);
}

async function uploadArchivedVideo(path,context){
  if(!context.videos.has(path)){
    const blob=await context.archive.readBlob(path,{maxBytes:MAX_VIDEO_BYTES});
    const videoType=blob.type&&blob.type.startsWith('video/')?blob.type:path.endsWith('.webm')?'video/webm':'video/mp4';
    const file=new File([blob],path.slice('media/'.length),{type:videoType});
    context.videos.set(path,await context.uploadVideo(file,path));
  }
  return context.videos.get(path);
}

async function applyImportedVideoRef(out,child,context){
  if(typeof child!=='string'||!SAFE_MEDIA_PATH.test(child)||!context.archive.has(child)){
    // Foreign asset IDs from another account are never trusted.
    out.asset_id=null;
    return;
  }
  const uploaded=await uploadArchivedVideo(child,context);
  if(uploaded&&typeof uploaded==='object'){
    out.asset_id=uploaded.asset_id??null;
    if(uploaded.local_id)out.local_id=uploaded.local_id;
    if(uploaded.job_id)out.job_id=uploaded.job_id;
    return;
  }
  out.asset_id=uploaded??null;
}

async function importJsonValue(value,context,depth=0){
  if(depth>MAX_JSON_DEPTH)throw new Error('Library data nesting is too deep.');
  if(Array.isArray(value)){
    const out=[];
    for(const item of value)out.push(await importJsonValue(item,context,depth+1));
    return out;
  }
  if(!value||typeof value!=='object')return value;
  if(isAttachmentNode(value))return importAttachment(value,context);
  const out={};
  for(const [key,child] of Object.entries(value)){
    if(key==='local_id'||key==='job_id')continue;
    if(key==='asset_id'){await applyImportedVideoRef(out,child,context);continue;}
    if(key==='assetId'){
      const uploaded=await uploadArchivedVideo(child,context);
      out.assetId=typeof uploaded==='string'?uploaded:uploaded?.asset_id;
      if(!out.assetId)throw new Error('Instructional video import did not return an asset ID.');
      continue;
    }
    out[key]=await importJsonValue(child,context,depth+1);
  }
  return out;
}

export async function stageLibraryVideoLocally(storage,file){
  const saved=await storage.saveVideo(file,{kind:'reference',filename:file.name});
  if(!saved?.id)throw new Error('Local video storage did not return a local ID.');
  return {asset_id:saved.id,local_id:saved.id,job_id:saved.job_id||null};
}

export async function defaultUploadVideoToR2(storage,file){
  const saved=await storage.saveVideo(file,{kind:'reference',filename:file.name});
  const synced=saved.job_id?await storage.mediaSession.awaitSynced(saved.job_id):saved;
  const assetId=synced?.asset_id||synced?.asset?.id||synced?.receipt?.asset_id||synced?.receipt?.asset?.id||null;
  if(!assetId)throw new Error('Video upload did not return an asset ID.');
  return assetId;
}

export async function importLibraryZip(file,{
  libraryType=null,preflight=null,
  storage=null,
  selectedIndices=null,
  uploadVideo=videoFile=>defaultUploadVideoToR2(storage,videoFile),
  uploadAttachment=(attFile)=>storage.saveAttachment(attFile),
  onProgress=()=>{}
}={}){
  const {archive,parsed,attachmentRefs}=await checkedCatalog(file,libraryType,preflight);
  const context={archive,uploadVideo,uploadAttachment,videos:new Map(),attachments:new Map()};
  const selectedSet=selectedIndices?new Set(selectedIndices):null;
  const targets=selectedSet
    ? parsed.entries.filter((_,index)=>selectedSet.has(index))
    : parsed.entries;
  if([...attachmentRefs].some(path=>!archive.has(path))){
    // Missing attachments warn at preview and block only entries actually selected.
    const attachments=new Set();
    for(const entry of targets)collectArchiveRefs(entry,new Set(),attachments);
    for(const path of attachments){
      if(!archive.has(path))throw new Error('Missing library attachment in archive: '+path);
    }
  }
  const imported=[];
  for(const [index,entry] of targets.entries()){
    onProgress(index+1,targets.length);
    imported.push(await importJsonValue(entry,context));
  }
  return {
    libraryType:parsed.libraryType,
    entries:imported,
    videos:context.videos.size,
    attachments:context.attachments.size
  };
}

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
