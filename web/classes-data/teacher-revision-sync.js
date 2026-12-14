// Shared active/archive revision protocol for Classes and Teacher Studio.
export async function readTeacherRevisionScope(transport,{activeOnly=false,cachedInactiveRevision=null}={}){
  const scoped=activeOnly&&Number.isSafeInteger(cachedInactiveRevision)&&cachedInactiveRevision>=0;
  const first=await transport.readRevisions(scoped?{active:1}:undefined);
  if(!scoped)return {revisions:first,preserveInactive:false};
  const inactiveRevision=first.inactive_classes_revision;
  if(!Number.isSafeInteger(inactiveRevision)||inactiveRevision<0){
    return {revisions:await transport.readRevisions(),preserveInactive:false};
  }
  if(inactiveRevision===cachedInactiveRevision)return {revisions:first,preserveInactive:true};
  const archived=await transport.readRevisions({active:0});
  const merged=new Map(first.map(item=>[item.class_id,item]));
  for(const item of archived)merged.set(item.class_id,item);
  const revisions=[...merged.values()];
  // Keep the FIRST counter so a concurrent change is picked up next sync.
  revisions.library_revision=first.library_revision;
  revisions.assets_revision=first.assets_revision;
  revisions.inactive_classes_revision=inactiveRevision;
  return {revisions,preserveInactive:false};
}
