import {collectAttachmentNodes} from './rich-text-attachment.js';
// Prepare every video a student can reach, without browsing the teacher's
// entire Library or unpublished feedback. The server supplies authorized IDs.
export function collectStudentPrefetchAssets({
  classes = [], submissions = [], unitVideos = [], knownAssetIds = [],
  selectedAssignmentId = null, selectedSubmissionId = null, selectedUnitVideoId = null,
  registerAttachment = () => {},
} = {}) {
  const known = new Set(knownAssetIds);
  const buckets = [[], [], []], seen = new Set();
  function add(value, tier) {
    if (value == null) return;
    const id = String(value).trim();
    if (!id || id.startsWith('local:') || !known.has(id) || seen.has(id)) return;
    seen.add(id);
    buckets[tier].push(id);
  }
  function addCanonicalRecords(records, tier) {
    for (const record of Array.isArray(records) ? records : []) {
      if (!record || record.status === 'draft') continue;
      for (const video of Array.isArray(record.content?.videos) ? record.content.videos : []) {
        add(video?.assetId, tier);
      }
      for (const node of collectAttachmentNodes(record.content?.richText)) {
        if (/\.(?:jpg|jpeg|png|webp|gif)$/i.test(node.name)) {
          registerAttachment(node);
          known.add(node.id);
          add(node.id, tier);
        }
      }
    }
  }
  for (const submission of submissions) {
    const tier = submission.id === selectedSubmissionId ||
      submission.assignment_id === selectedAssignmentId ? 0 : 1;
    addCanonicalRecords(submission.submitted_data?.comments, tier);
    addCanonicalRecords(submission.published_feedback_data?.comments, tier);
    addCanonicalRecords(submission.published_feedback_data?.annotations, tier);
  }
  for (const course of classes) for (const unit of course.units || [])
    for (const assignment of unit.assignments || []) {
      if (assignment.response_policy?.history_only && assignment.id !== selectedAssignmentId) continue;
      const tier = assignment.id === selectedAssignmentId ? 0 : 1;
      addCanonicalRecords(assignment.comments, tier);
      addCanonicalRecords(assignment.annotations, tier);
    }
  for (const entry of unitVideos) {
    const tier = entry.id === selectedUnitVideoId ? 0 : 2;
    addCanonicalRecords(entry.comments, tier);
    addCanonicalRecords(entry.annotations, tier);
  }
  return buckets.flat();
}

// The playback manager owns the versioned IndexedDB cache and coalescing.
// Prefetch only schedules missing IDs and releases temporary URL leases.
export function createStudentMediaPrefetch({
  storage, isOnline = () => true, getAccountId = () => storage.user?.id,
  concurrency = 2, onError = () => {}, onIdle = () => {},
} = {}) {
  if (!storage?.cacheMediaOnDemand || !storage?.hasCachedMedia ||
      !storage?.isAutomaticMediaAllowed) throw new Error('A cloud media cache is required.');
  const accountId = getAccountId();
  let targets = [], running = null, stopped = false;
  const completed = new Set(), skipped = new Set(), failed = new Set(), active = new Set();
  const activeRequests = new Map();
  const available = () => !stopped && !!accountId && getAccountId() === accountId && isOnline();
  const outstanding = () => targets.some(id => !completed.has(id) &&
    !skipped.has(id) && !failed.has(id) && !active.has(id));

  async function worker() {
    while (available()) {
      const id = targets.find(value => !completed.has(value) &&
        !skipped.has(value) && !failed.has(value) && !active.has(value));
      if (!id) return;
      active.add(id);
      const controller = new AbortController();
      activeRequests.set(id, controller);
      try {
        if (!storage.isAutomaticMediaAllowed(id)) {skipped.add(id); continue;}
        if (await storage.hasCachedMedia(id)) {
          // Even previously cached videos need a fresh, server-issued offline
          // grant. Reuse the bytes; this does not download the media again.
          if (!available()) return;
          await storage.cacheMediaOnDemand(id);
          completed.add(id);
          continue;
        }
        // Recheck after the asynchronous cache lookup: settings, account and
        // network state might have changed while awaiting IndexedDB.
        if (!available()) return;
        if (!storage.isAutomaticMediaAllowed(id)) {skipped.add(id); continue;}
        const cached = await storage.cacheMediaOnDemand(id, {automatic:true,signal:controller.signal});
        if (cached) completed.add(id);
        else skipped.add(id);
      } catch (error) {
        failed.add(id); // Retry at reconnection or a subsequent refresh.
        onError(id, error);
      } finally {
        if (activeRequests.get(id) === controller) activeRequests.delete(id);
        active.delete(id);
      }
    }
  }
  function start() {
    if (running) return running;
    if (!available() || !outstanding()) {onIdle(); return Promise.resolve();}
    running = Promise.all(Array.from({length:Math.min(2,Math.max(1,concurrency))}, () => worker()))
      .finally(() => {
        running = null;
        if (available() && outstanding()) void start();
        else onIdle();
      });
    return running;
  }
  function update(ids) {
    targets = [...new Set((ids || []).filter(id => typeof id === 'string' && id && !id.startsWith('local:')))];
    const keep = new Set(targets);
    for (const set of [completed, skipped, failed])
      for (const id of set) if (!keep.has(id)) set.delete(id);
    return start();
  }
  function resume() {failed.clear(); return start();}
  function policyChanged() {
    // Abort already-running prefetches when a newly selected policy excludes
    // them. Without this, Clear storage could race an old large download.
    for (const [id, controller] of activeRequests)
      if (!storage.isAutomaticMediaAllowed(id)) controller.abort();
    skipped.clear(); failed.clear();
    return start();
  }
  function stop() {
    stopped = true;
    for (const controller of activeRequests.values()) controller.abort();
    targets = [];
  }
  return {update, resume, policyChanged, stop};
}
