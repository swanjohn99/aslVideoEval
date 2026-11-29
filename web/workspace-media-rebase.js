const copy = value => value === undefined ? undefined : structuredClone(value);
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
// Three-way merge: preserve foreground edits against an async server receipt.
export function rebaseMediaWorkspace({base, local, remote, collections = ['library','submissions','assignments'], preferLocal = true} = {}) {
  if (!local || !remote) throw new TypeError('Local and remote workspaces are required.');
  const merged = {...copy(remote)}, conflicts = [];
  for (const key of collections) {
    if (!Array.isArray(local[key]) || !Array.isArray(remote[key])) continue;
    const old = new Map((base?.[key] || []).map(entry => [entry.id,entry]));
    const localRows = new Map(local[key].map(entry => [entry.id,entry]));
    const remoteRows = new Map(remote[key].map(entry => [entry.id,entry]));
    const ids = new Set([...remoteRows.keys(),...localRows.keys()]);
    const output = [];
    for (const id of ids) {
      const before = old.get(id), foreground = localRows.get(id), server = remoteRows.get(id);
      const changedLocal = !same(foreground,before), changedRemote = !same(server,before);
      if (changedLocal && changedRemote && !same(foreground,server)) conflicts.push({collection:key,id});
      const choice = changedLocal && (preferLocal || !changedRemote) ? foreground : server;
      if (choice !== undefined){const row=copy(choice);if(server)for(const field of ['response_policy','replacement_group_id','replacement_sequence','replaces_assignment_id','replacement_policy','replacement_effective_at','replacement_not_allowed']){if(Object.hasOwn(server,field))row[field]=copy(server[field]);else delete row[field];}output.push(row);}
    }
    merged[key] = output;
  }
  // Session and other view-only client fields must not move beneath the editor.
  for (const [key,value] of Object.entries(local)) if (key === 'session' || (!collections.includes(key) && !same(value,base?.[key]))) merged[key] = copy(value);
  return {state:merged,conflicts};
}
export function mergeMediaWorkflowReceipt({workspace, receipt, expectedRevision, currentRevision, edits} = {}) {
  if (!workspace || !receipt) throw new TypeError('Workspace and workflow receipt are required.');
  if (expectedRevision !== undefined && currentRevision !== expectedRevision)
    return {state:workspace, applied:false, reason:'stale-revision'};
  const target = receipt.target || receipt.destination;
  if (!target?.collection || !target?.id) return {state:workspace,applied:false,reason:'no-target'};
  const collection = workspace[target.collection];
  if (!Array.isArray(collection)) return {state:workspace,applied:false,reason:'unknown-collection'};
  const index = collection.findIndex(item => item.id === target.id);
  if (index < 0) return {state:workspace,applied:false,reason:'target-removed'};
  const current = collection[index], update = receipt.patch || receipt.values || {};
  if (edits?.[target.id] && Object.keys(update).some(key => key in edits[target.id]))
    return {state:workspace,applied:false,reason:'foreground-edit'};
  const next = copy(workspace); next[target.collection][index] = {...next[target.collection][index],...copy(update)};
  return {state:next,applied:true};
}
export async function queueFeedbackMedia({session, file, details, upload} = {}) {
  if (!file) return null;
  if (!session && !upload) throw new Error('A media session or upload function is required.');
  const receipt = session ? await session.enqueue(file,details,{fallback:upload}) : await upload(file,details);
  return {status:receipt?.pending ? 'pending':'ready',receipt,file,details};
}
export async function resolvePendingFeedbackMedia(pending, {session, onResolved} = {}) {
  if (!pending) return null;
  const result = pending.status === 'pending' ? await session.awaitSynced(pending.receipt.job_id) : pending.receipt;
  if (result?.asset && onResolved) await onResolved(result.asset);
  return result;
}
