// Embedded Studio Authoring shell for Classes and all four Instructional Libraries.
// Selects canonical instruction Comments and timedInstruction Annotations directly.
import {mountUnitDiscussion} from './unit-discussion.js';
import {mountStudioLayout} from './studio-layout.js';
import {buildAddInstructionPatch, buildReplaceVideoPatch} from './studio-authoring-mutations.js';
import {mountAuthoringQuiz} from './studio-authoring-quiz.js';
import {collectLocalMediaRefs, parseLocalMediaId} from './local-media.js';
import {forgetPendingVideoAcceptance} from './classes-data/local-first-sync.js';
import {
  acceptInstructionVideo,
  acceptInstructionVideoReplacement,
  acceptTimedInstructionVideo,
  buildInstructionOpKey,
  buildInstructionOwner,
  markInstructionIntentPersisted,
  recoverInstructionMediaIntents,
  releaseUnusedInstructionMediaPins,
  resolveInstructionSyncStatus
} from './classes-data/instructional-media-sync.js';
import {ADD_TO_LIBRARY_LABEL, formatLibraryCopyStatus} from './classes-data/instructional-actions.js';
import {showToast} from './clipboard-feedback.js';

function ownerForSource(source, item) {
  return buildInstructionOwner(source, item);
}

function instructionEntry(item, source, locked) {
  const comments = (Array.isArray(item.comments) ? item.comments : [])
    .filter(c => c && c.purpose === 'instruction');
  const annotations = (Array.isArray(item.annotations) ? item.annotations : [])
    .filter(a => a && (a.purpose === 'timedInstruction' || a.purpose === 'quizQuestion'));
  return {
    id: item.id,
    title: item.title,
    owner: ownerForSource(source, item),
    class_id: JSON.stringify([source.workspace, source.documentId]),
    is_assignment: (item.library_type || item.type) === 'assignment' || Boolean(item.is_assignment),
    locked: Boolean(locked || item.locked || item.student_started),
    publication_state: item.publication_state,
    comments,
    annotations
  };
}

function moveAccountActions(root, signal) {
  const target = root.querySelector('[data-authoring-actions]') || root.querySelector('.authoring-header');
  for (const id of ['background-activity', 'account-menu-host']) {
    const node = document.getElementById(id);
    if (!node) continue;
    const slot = document.createComment(id);
    node.before(slot);
    target.append(node);
    signal.addEventListener('abort', () => slot.replaceWith(node), {once: true});
  }
}

function hasUnresolvedLocalMedia(item) {
  const refs = collectLocalMediaRefs(item);
  return refs.localVideos.size > 0 || refs.attachments.size > 0;
}

function bindAddToLibraryButton(root, {addToLibrary, kind = '', canWrite, isSyncingMedia, hasPendingMedia, isBusy, report, notify = showToast, signal}) {
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary';
  copy.textContent = ADD_TO_LIBRARY_LABEL;
  copy.setAttribute('data-testid', 'add-to-library');
  const actionsHost = root.querySelector('[data-authoring-actions]') || root.querySelector('.authoring-header');
  const firstAccountControl = actionsHost.querySelector('#background-activity, #account-menu-host');
  if (firstAccountControl) firstAccountControl.before(copy);
  else actionsHost.append(copy);
  signal.addEventListener('abort', () => copy.remove(), {once: true});
  copy.onclick = async () => {
    if (!canWrite() || copy.disabled) return;
    if (isSyncingMedia() || hasPendingMedia()) {
      const message = isSyncingMedia()
        ? 'Wait for the video to finish synchronizing before copying.'
        : 'Retry pending media before copying.';
      report(message);
      notify?.(message, {error: true});
      return;
    }
    if (isBusy()) {
      const message = 'Finish the current instruction edit before copying. You do not need to save the parent workspace.';
      report(message);
      notify?.(message, {error: true});
      return;
    }
    copy.disabled = true;
    try {
      const result = await addToLibrary();
      if (signal.aborted) return;
      report(formatLibraryCopyStatus(result));
      const isError = result?.status !== 'saved' && result?.status !== 'pending';
      notify?.(formatLibraryCopyStatus(result, kind), {error: isError});
    } catch (error) {
      if (!signal.aborted) {
        const message = error?.message || 'Library copy needs attention. See Activity.';
        report(message);
        notify?.(message, {error: true});
      }
    } finally {
      copy.disabled = false;
    }
  };
}

function syncStatusText(item, {online = globalThis.navigator?.onLine !== false, mediaStatus = null} = {}) {
  const pendingLocal = hasUnresolvedLocalMedia(item);
  return resolveInstructionSyncStatus({
    dirty: pendingLocal,
    pending: pendingLocal,
    mediaStatus: mediaStatus || (pendingLocal ? 'uploading' : null),
    online
  }).label;
}

async function retryFailedItemMedia(session, item) {
  if (!session?.store?.listJobs || !session.userId || typeof session.retry !== 'function') return 0;
  const refs = collectLocalMediaRefs(item);
  const mediaIds = new Set([...refs.localVideos].map(parseLocalMediaId).filter(Boolean));
  if (!mediaIds.size) return 0;
  await session.ready;
  const jobs = await session.store.listJobs(session.userId);
  let retried = 0;
  for (const job of jobs || []) {
    if (job?.mediaId && mediaIds.has(job.mediaId) && job.status === 'failed') {
      await session.retry(job.id);
      retried++;
    }
  }
  return retried;
}

function mountStudioStageHeader(root,signal){
  const header=root.querySelector('.authoring-header');
  const stageMeta=root.ownerDocument.createElement('div');
  stageMeta.className='authoring-stage-meta';
  stageMeta.dataset.authoringStageMeta='1';
  const stageTitle=root.ownerDocument.createElement('span');
  stageTitle.dataset.authoringStageTitle='1';
  stageMeta.append(stageTitle);
  const headerActions=header?header.querySelector('[data-authoring-actions]'):null;
  if(headerActions)headerActions.before(stageMeta);
  else if(header)header.append(stageMeta);
  signal.addEventListener('abort',()=>stageMeta.remove(),{once:true});
  return header?stageTitle:null;
}

function buildInstructionVideoOptions(record){
  const data=record||{};
  return {
    commentId:data.commentId||null,
    videoInstanceId:data.videoInstanceId||null,
    createdAt:data.createdAt||Date.now(),
    status:data.status||'published'
  };
}

function resolveInsertedInstructionVideo(nextItem,accepted){
  const comments=Array.isArray(nextItem.comments)?nextItem.comments:[];
  const savedComment=comments.find(c=>c&&c.id===accepted.commentId)||accepted.comment;
  const videos=savedComment&&savedComment.content?savedComment.content.videos:null;
  return {
    item:nextItem,
    comment:savedComment,
    videoPlacement:videos&&videos[0]?videos[0]:null,
    accepted
  };
}

function mountStudioAddToLibrary({root,options,source,item,getItem,entry,canWrite,isBusy,report,signal}){
  const actions=options.actions;
  if(!actions||!actions.addToLibrary)return;
  const copyKind=source.kind||item.library_type||item.type||(entry.is_assignment?'assignment':'lesson');
  bindAddToLibraryButton(root,{
    addToLibrary:actions.addToLibrary,
    kind:copyKind,
    canWrite,
    isSyncingMedia:()=>hasUnresolvedLocalMedia(getItem?getItem():item),
    hasPendingMedia:()=>false,
    isBusy,
    report,
    signal
  });
}

function appendReplaceVideoAction({row,actions,canWrite,isReplacing,replaceVideo,report}){
  if(!row||!row.content||!row.content.videos||!row.content.videos.length)return;
  const button=document.createElement('button');
  button.type='button';
  button.className='unit-text-button';
  button.dataset.instructionAction='replace-video';
  button.textContent='Replace video';
  button.onclick=event=>{
    event.stopPropagation();
    if(canWrite()&&!isReplacing())replaceVideo(row);
    else report('Finish your current edit first.');
  };
  actions.append(button);
}

export function bindStudioShell(root, options, active, signal) {
  const {source, editor, readOnly, isLocked} = options;
  const {mode, storage, initialItem} = readOnly
    ? {mode: 'read-only', storage: options.viewerMedia(), initialItem: options.item}
    : {mode: 'edit', storage: editor.media, initialItem: options.item};
  const status = root.querySelector('[data-authoring-status]');
  const stage = root.querySelector('#unit-discussion');
  const styles = document.querySelectorAll('link[data-studio-style]');
  for (const style of styles) style.setAttribute('media', 'all');
  signal.addEventListener('abort', () => {
    for (const style of styles) style.setAttribute('media', 'not all');
  }, {once: true});
  root.querySelector('.authoring-header').toggleAttribute('data-read-only', Boolean(readOnly));
  root.querySelector('#authoring-title').textContent = readOnly ? 'Studio' : 'Studio · Edit';
  moveAccountActions(root, signal);

  let item = initialItem;
  let activeSaveCount = 0;
  let saveChain = Promise.resolve();
  let replacing = false;
  const canWrite = () => !readOnly && active();
  const entry = instructionEntry(item, source, isLocked?.());
  const session = storage?.mediaSession;
  const report = message => { if (!signal.aborted && status) status.textContent = message; };

  const save = patch => {
    const run = saveChain.then(async () => {
      if (!canWrite() || signal.aborted) throw Error('This item is no longer editable.');
      const latest = editor.getItem();
      if (latest.id !== item.id) {
        throw Error('Instructions changed. Reopen Studio before saving.');
      }
      activeSaveCount++;
      try {
        const nextItem = await editor.savePatch(patch, {signal, active: canWrite});
        item = nextItem;
        return nextItem;
      } finally {
        activeSaveCount--;
      }
    });
    saveChain = run.catch(() => {});
    return run;
  };

  const retryMedia = document.createElement('button');
  retryMedia.type = 'button';
  retryMedia.textContent = 'Retry pending video';
  retryMedia.hidden = true;
  status.after(retryMedia);
  signal.addEventListener('abort', () => retryMedia.remove(), {once: true});

  const applySavedInstructionState = nextItem => {
    if (signal.aborted || !nextItem) return;
    const next = instructionEntry(nextItem, source, isLocked?.());
    discussion.updateEntry({...next, id: next.id || entry.id});
    entry.id = next.id;
    entry.comments = next.comments;
    entry.annotations = next.annotations;
  };

  const updateInstruction = async patch => {
    if (!patch || !canWrite() || isLocked?.()) {
      throw Error('Instructions are no longer editable. The pending video is retained.');
    }
    const nextItem = await save(patch);
    applySavedInstructionState(nextItem);
    return nextItem;
  };

  const persistIntent = async attachmentToken => {
    if (!session?.userId || !attachmentToken) return;
    try {
      await markInstructionIntentPersisted({
        session,
        ownerId: session.userId,
        source,
        attachmentToken
      });
    } catch { /* Best-effort persisted marker; confirmed asset check also protects pins. */ }
  };

  const releaseUnusedPins = () => {
    if (!session?.userId) return;
    void releaseUnusedInstructionMediaPins({
      session,
      ownerId: session.userId,
      workspace: source.workspace,
      documentId: source.documentId,
      nodeId: source.nodeId,
      activeDocs: [item]
    }).catch(() => { /* Best-effort item-scoped pin cleanup. */ });
  };

  const runRecovery = async () => {
    if (readOnly || !session?.userId || !canWrite()) return;
    try {
      await recoverInstructionMediaIntents({
        storage,
        source,
        getItem: () => {
          try { return editor.getItem(); } catch { return item; }
        },
        applyPatch: async patch => {
          await updateInstruction(patch);
        },
        isActive: canWrite,
        onStatus: ({recovered}) => {
          if (recovered > 0) report(syncStatusText(item));
        }
      });
    } catch (error) {
      if (canWrite()) {
        report(error?.message || 'Could not recover pending media.');
        retryMedia.hidden = false;
      }
    }
  };

  retryMedia.onclick = async () => {
    if (!canWrite()) return;
    try {
      await retryFailedItemMedia(session, item);
      await runRecovery();
      await editor.retrySync?.();
      if (!signal.aborted) {
        retryMedia.hidden = true;
        report(syncStatusText(item));
      }
    } catch (error) {
      if (canWrite()) {
        report(error?.message || 'Retry failed.');
        retryMedia.hidden = false;
      }
    }
  };

  if (!readOnly && session?.userId) {
    void runRecovery();
  }

  const acceptAndInsertInstructionVideo = async (file, record = {}) => {
    if (!canWrite() || isLocked?.()) throw Error('Instructions are locked.');
    const latest = editor.getItem();
    const accepted = await acceptInstructionVideo({
      file,
      storage,
      source,
      item: latest,
      owner: entry.owner,
      ...buildInstructionVideoOptions(record)
    });
    const current = editor.getItem();
    const built = buildAddInstructionPatch(current, {
      id: accepted.commentId,
      videoInstanceId: accepted.videoInstanceId,
      richText: [],
      body: '',
      assetId: accepted.localRef,
      status: accepted.comment.status,
      createdAt: accepted.comment.createdAt
    }, {
      owner: entry.owner,
      authorId: String(source.accountId || 'teacher')
    });
    const nextItem = built.patch ? await updateInstruction(built.patch) : current;
    await persistIntent(accepted.clientRequestId);
    forgetPendingVideoAcceptance(file, buildInstructionOpKey(source, accepted.commentId));
    report(syncStatusText(nextItem));
    return resolveInsertedInstructionVideo(nextItem, accepted);
  };

  const acceptAndInsertTimedInstructionVideo = async ({file, annotation}) => {
    if (!canWrite() || isLocked?.()) throw Error('Instructions are locked.');
    const latest = editor.getItem();
    const accepted = await acceptTimedInstructionVideo({
      file,
      storage,
      source,
      item: latest,
      annotation
    });
    const current = editor.getItem();
    const nextAnnotations = (Array.isArray(current.annotations) ? current.annotations : [])
      .filter(a => a?.id !== accepted.comment.id);
    nextAnnotations.push(accepted.comment);
    const nextItem = await updateInstruction({
      comments: Array.isArray(current.comments) ? current.comments : [],
      annotations: nextAnnotations
    });
    await persistIntent(accepted.clientRequestId);
    forgetPendingVideoAcceptance(file, buildInstructionOpKey(source, `timed:${annotation.id}`));
    report(syncStatusText(nextItem));
    const entries = (nextItem.annotations || []).filter(a => a?.videoInstanceId === annotation.videoInstanceId);
    return {annotation: accepted.comment, entries, item: nextItem};
  };

  const replaceVideo = row => {
    const placement = row?.content?.videos?.[0];
    if (!placement) return;
    const latestBeforeConfirm = editor.getItem();
    const dependentCount = (latestBeforeConfirm.annotations || []).filter(a => a?.videoInstanceId === placement.instanceId).length;
    const message = dependentCount > 0
      ? `Replace this video? This will remove ${dependentCount} timed instruction${dependentCount === 1 ? '' : 's'} attached to it.`
      : 'Replace this video?';
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.onchange = async () => {
      const file = input.files[0];
      if (!file || !canWrite() || replacing || isLocked?.()) return;
      if (!confirm(message)) return;
      replacing = true;
      report('Saving replacement on this device…');
      try {
        const current = editor.getItem();
        const accepted = await acceptInstructionVideoReplacement({
          file,
          storage,
          source,
          item: current,
          rowId: row.id,
          oldVideoInstanceId: placement.instanceId,
          detachAnnotations: dependentCount > 0
        });
        const afterAccept = editor.getItem();
        const built = buildReplaceVideoPatch(afterAccept, row.id, {
          assetId: accepted.localRef,
          videoInstanceId: placement.instanceId,
          newVideoInstanceId: accepted.videoInstanceId,
          detachAnnotations: dependentCount > 0
        });
        const nextItem = await updateInstruction(built.patch);
        await persistIntent(accepted.clientRequestId);
        forgetPendingVideoAcceptance(file, buildInstructionOpKey(source, `${row.id}:replace:${accepted.videoInstanceId}`));
        releaseUnusedPins();
        report(syncStatusText(nextItem));
      } catch (error) {
        report(error?.message || 'Could not replace video.');
        retryMedia.hidden = false;
      } finally {
        replacing = false;
      }
    };
    input.click();
  };

  const stageHeaderTarget = mountStudioStageHeader(root, signal);

  let quizAuthoring = null;
  const discussion = mountUnitDiscussion(stage, {
    entry,
    mode,
    canWrite,
    onItemUpdated: null,
    isTeacher: true,
    userId: source.accountId,
    storage,
    stageHeaderTarget,
    onStageTargetChange: () => quizAuthoring?.syncVisibility?.(),
    isQuizMode: () => Boolean(quizAuthoring?.isQuizMode?.()),
    onAcceptInstructionVideo: readOnly ? null : acceptAndInsertInstructionVideo,
    onAcceptTimedInstructionVideo: readOnly ? null : acceptAndInsertTimedInstructionVideo,
    onQueueInstructionVideo: readOnly ? null : acceptAndInsertInstructionVideo,
    onInstructionAction: readOnly ? null : (row, actions) => {
      appendReplaceVideoAction({row, actions, canWrite, isReplacing: () => replacing, replaceVideo, report});
    },
    onSaveInstructionRecords: readOnly ? null : async ({comments, annotations, isQuizSave = false}) => {
      const patch = isQuizSave
        ? {comments, annotations, quiz_mode: true}
        : {comments, annotations};
      const nextItem = await save(patch);
      entry.comments = nextItem.comments || comments;
      entry.annotations = nextItem.annotations || annotations;
      if (isQuizSave) entry.quiz_mode = true;
      releaseUnusedPins();
    }
  });
  signal.addEventListener('abort', () => discussion.destroy(), {once: true});
  mountStudioLayout(root.querySelector('.workspace'), signal);

  quizAuthoring = mountAuthoringQuiz({
    root,
    stage,
    entry,
    readOnly,
    isLocked,
    getItem: () => {
      try { return editor ? editor.getItem() : item; } catch { return item; }
    },
    updateInstruction: readOnly ? null : updateInstruction,
    releaseUnusedPins: readOnly ? null : releaseUnusedPins,
    discussion,
    report,
    signal
  });
  discussion.syncQuizMode?.();

  if (!readOnly) {
    const getLiveItem = () => {
      try { return editor ? editor.getItem() : item; } catch { return item; }
    };
    mountStudioAddToLibrary({
      root, options, source, item, getItem: getLiveItem, entry, canWrite,
      isBusy: () => activeSaveCount > 0 || replacing || Boolean(quizAuthoring?.isSaving?.()) || hasUnresolvedLocalMedia(getLiveItem()) || !retryMedia.hidden || discussion.hasPendingWork(),
      report, signal
    });
  }
  return () => ({
    recording: discussion.isRecording(),
    saving: activeSaveCount > 0 || replacing || Boolean(quizAuthoring?.isSaving?.()),
    dirty: discussion.hasPendingWork()
  });
}
