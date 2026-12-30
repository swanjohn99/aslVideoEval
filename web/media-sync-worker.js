import {createBrowserMediaStore} from './browser-media-store.js';
import {createUploadManager} from './upload-manager.js';
import {createCloudflareMediaTransport} from './cloudflare-media-transport.js';
import {inspectVideoBlob} from './media-inspection.js';
import {studioConnectivity} from './studio-connectivity.js';
import {extractConfirmedAssetId} from './local-media.js';

let manager,stopped=false;
const reported=new Map();
const errorData=error=>({message:error?.message||String(error),code:error?.code,status:error?.status});
function report(job){
  if(stopped||!job?.id)return;
  // Keep manifests and receipts out of per-part status notifications.
  const assetId=job.status==='synced'?extractConfirmedAssetId(job):null;
  const view={id:job.id,filename:job.filename,status:job.status,stage:job.stage,lastError:job.lastError,updatedAt:job.updatedAt,
    destination:job.destination,mediaId:job.mediaId,
    ...(assetId?{assetId}:{})};
  const signature=JSON.stringify([view.status,view.stage,view.lastError,assetId]);
  if(reported.get(job.id)===signature)return;
  reported.set(job.id,signature);
  self.postMessage({type:'job',job:view});
}
const methods={
  async init({accountId:owner,protocolVersion}){
    if(manager)throw Error('Worker already initialized');
    const accountId=String(owner);
    const store=createBrowserMediaStore({accountId});
    await store.open();
    manager=createUploadManager({store,accountId,protocolVersion,autoStart:false,transport:createCloudflareMediaTransport(),
      inspectMetadata:blob=>inspectVideoBlob(blob,async({input,track})=>{
        if(!track)throw Error('Choose a file containing a video track.');
        return {duration:await input.computeDuration(),width:await track.getDisplayWidth(),height:await track.getDisplayHeight()};
      }),onChange:report});
    return true;
  },
  start(){manager.start();},
  wake(){manager.wake();},
  setOnline(value){
    if(value){studioConnectivity.reportSuccess();manager.wake();}
    else{studioConnectivity.reportFailure({name:'TypeError'});self.dispatchEvent(new Event('offline'));}
  },
  async stop(){stopped=true;await manager.stop();}
};
for(const name of ['enqueue','acceptMedia','retry','discard','awaitSynced','pumpQueue','ensureWorkflow'])
  methods[name]=(...args)=>manager[name](...args);
self.addEventListener('online',()=>{studioConnectivity.reportSuccess();manager?.wake();});
self.addEventListener('offline',()=>studioConnectivity.reportFailure({name:'TypeError'}));
self.onmessage=async({data})=>{
  const {id,method,args=[]}=data;
  try{
    if(!Object.hasOwn(methods,method)||(!manager&&method!=='init')||(stopped&&method!=='stop'))throw Error('Invalid media worker command');
    const result=await methods[method](...args);self.postMessage({id,result});
  }catch(error){self.postMessage({id,error:errorData(error)});}
};
