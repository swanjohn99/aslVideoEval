// Embedded Studio Authoring shell for Classes and all four Instructional Libraries.
// Selects canonical instruction Comments and timedInstruction Annotations directly.
import {mountUnitDiscussion} from './unit-discussion.js';
import {mountStudioLayout} from './studio-layout.js';
import {buildAddInstructionPatch, buildReplaceVideoPatch} from './studio-authoring-mutations.js';
import {mountAuthoringQuiz} from './studio-authoring-quiz.js';
import {studioMediaIntents} from './studio-media-intents.js';
import {ADD_TO_LIBRARY_LABEL, formatLibraryCopyStatus} from './classes-data/instructional-actions.js';

function ownerForSource(source, item) {
  if (source.workspace === 'classes') {
    return {scope: 'class', classId: source.documentId, itemId: item.id};
  }
  return {
    scope: 'library',
    libraryType: source.workspace,
    entryId: source.documentId,
    itemId: item.id
  };
}

function instructionEntry(item, source, locked) {
  const comments = (Array.isArray(item.comments) ? item.comments : [])
    .filter(c => c && c.purpose === 'instruction');
  const annotations = (Array.isArray(item.annotations) ? item.annotations : [])
    .filter(a => a && a.purpose === 'timedInstruction');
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

function bindAddToLibraryButton(root, {addToLibrary, canWrite, isSyncingMedia, hasPendingMedia, isBusy, report, signal}) {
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
      report(isSyncingMedia() ? 'Wait for the video to finish saving before copying.' : 'Select Retry pending video before copying.');
      return;
    }
    if (isBusy()) {
      report('Finish the current instruction edit before copying. You do not need to save the parent workspace.');
      return;
    }
    copy.disabled = true;
    try {
      const result = await addToLibrary();
      if (signal.aborted) return;
      report(formatLibraryCopyStatus(result));
    } catch (error) {
      if (!signal.aborted) report(error.message);
    } finally {
      copy.disabled = false;
    }
  };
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
  let saving = false;
  const canWrite = () => !readOnly && active();
  const entry = instructionEntry(item, source, isLocked?.());

  const save = async patch => {
    if (!canWrite() || saving) throw Error('This item is busy or no longer editable.');
    const latest = editor.getItem();
    if (latest.id !== item.id ||
        JSON.stringify(latest.comments || []) !== JSON.stringify(item.comments || []) ||
        JSON.stringify(latest.annotations || []) !== JSON.stringify(item.annotations || [])) {
      throw Error('Instructions changed. Reopen Studio before saving.');
    }
    saving = true;
    try {
      item = await editor.savePatch(patch, {signal, active: canWrite});
      return item;
    } finally {
      saving = false;
    }
  };

  let replacing = false;
  const session = storage?.mediaSession;
  const mediaIntents = readOnly || !session?.userId ? null : studioMediaIntents(session, ['instructions', source]);
  const retryMedia = document.createElement('button');
  retryMedia.type = 'button';
  retryMedia.textContent = 'Retry pending video';
  retryMedia.hidden = true;
  status.after(retryMedia);
  signal.addEventListener('abort', () => retryMedia.remove(), {once: true});
  let recovering = false;
  let syncingMedia = false;

  const updateInstruction = async patch => {
    if (!patch || !canWrite() || isLocked?.()) {
      throw Error('Instructions are no longer editable. The pending video is retained.');
    }
    await save(patch);
    if (signal.aborted) return;
    const next = instructionEntry(item, source, isLocked?.());
    discussion.updateEntry({...next, id: entry.id});
    entry.comments = next.comments;
    entry.annotations = next.annotations;
  };

  async function applyPendingMediaIntent(intent, assetId, reviewChanges) {
    const latest = editor.getItem();
    const targetId = intent.record?.commentId || intent.rowId;
    const existing = (latest.comments || []).find(comment => comment.id === targetId);
    if (existing?.content?.videos?.some(v => v.assetId === assetId)) return true;
    if (JSON.stringify(latest) !== JSON.stringify(intent.base)) {
      if (!reviewChanges) {
        throw Error('Instructions changed. Pending video retained on this device. Use Retry pending video to review.');
      }
      if (!intent.record && !existing) {
        throw Error('The original instruction was removed. The pending video remains on this device.');
      }
      if (!confirm('Apply the pending video to this original item using its current instructions?')) return false;
      item = latest;
    }
    if (!intent.record) {
      const built = buildReplaceVideoPatch(latest, intent.rowId, {
        assetId,
        videoInstanceId: intent.videoInstanceId || null,
        detachAnnotations: Boolean(intent.detachAnnotations)
      });
      await updateInstruction(built.patch);
      return true;
    }
    const built = buildAddInstructionPatch(latest, {
      id: intent.record.commentId,
      richText: intent.record.richText || [],
      body: intent.record.body || '',
      assetId,
      status: intent.record.status || 'published',
      createdAt: intent.record.createdAt
    }, {
      owner: entry.owner,
      authorId: source.accountId || 'teacher'
    });
    await updateInstruction(built.patch);
    return true;
  }

  async function resumeMedia(reviewChanges = false) {
    if (!mediaIntents || recovering || !canWrite()) return;
    recovering = true;
    try {
      const pending = await mediaIntents.pending();
      if (!canWrite()) return;
      retryMedia.hidden = !pending.length;
      if (pending.length) syncingMedia = true;
      for (const row of pending) {
        status.textContent = 'Video saved locally. Synchronizing… You may go Back and reopen this item to resume.';
        const assetId = await mediaIntents.resolve(row, {retry: reviewChanges});
        if (!canWrite()) return;
        if (!await applyPendingMediaIntent(row.studioIntent, assetId, reviewChanges)) return;
        await mediaIntents.complete(row);
        if (!canWrite()) return;
        retryMedia.hidden = true;
        status.textContent = 'Video saved.';
      }
    } catch (error) {
      if (canWrite()) {
        status.textContent = error.message;
        retryMedia.hidden = false;
      }
    } finally {
      recovering = false;
      syncingMedia = false;
    }
  }

  retryMedia.onclick = () => void resumeMedia(true);
  if (mediaIntents) void resumeMedia();

  const replaceVideo = row => {
    const placement = row?.content?.videos?.[0];
    if (!placement) return;
    const dependentCount = (item.annotations || []).filter(a => a?.videoInstanceId === placement.instanceId).length;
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
      status.textContent = 'Uploading replacement…';
      try {
        if ((await mediaIntents.pending()).length) {
          throw Error('Finish or retry the pending video replacement first.');
        }
        await mediaIntents.enqueue(file, {
          title: item.title,
          rowId: row.id,
          videoInstanceId: placement.instanceId,
          detachAnnotations: dependentCount > 0,
          base: structuredClone(editor.getItem())
        });
        replacing = false;
        void resumeMedia();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        replacing = false;
      }
    };
    input.click();
  };

  const header = root.querySelector('.authoring-header');
  const stageMeta = root.ownerDocument.createElement('div');
  stageMeta.className = 'authoring-stage-meta';
  stageMeta.dataset.authoringStageMeta = '1';
  const headerActions = header?.querySelector('[data-authoring-actions]');
  if (headerActions) headerActions.before(stageMeta);
  else header?.append(stageMeta);
  signal.addEventListener('abort', () => stageMeta.remove(), {once: true});

  const discussion = mountUnitDiscussion(stage, {
    entry,
    mode,
    canWrite,
    onItemUpdated: null,
    isTeacher: true,
    userId: source.accountId,
    storage,
    stageHeaderTarget: header ? stageMeta : null,
    isQuizMode: () => false,
    onQueueInstructionVideo: readOnly ? null : async (file, record) => {
      if (!canWrite() || isLocked?.()) throw Error('Instructions are locked.');
      if ((await mediaIntents.pending()).length) {
        throw Error('Finish or retry the pending instruction video first.');
      }
      await mediaIntents.enqueue(file, {
        title: item.title,
        record,
        base: structuredClone(editor.getItem())
      });
      void resumeMedia();
    },
    onInstructionAction(row, actions) {
      if (!row?.content?.videos?.length) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'unit-text-button';
      button.dataset.instructionAction = 'replace-video';
      button.textContent = 'Replace video';
      button.onclick = event => {
        event.stopPropagation();
        if (canWrite() && !discussion.hasPendingWork()) replaceVideo(row);
        else status.textContent = 'Finish your current edit first.';
      };
      actions.append(button);
    },
    onSaveInstructionRecords: readOnly ? null : async ({comments, annotations}) => {
      await save({comments, annotations});
      entry.comments = comments;
      entry.annotations = annotations;
    }
  });
  signal.addEventListener('abort', () => discussion.destroy(), {once: true});
  mountStudioLayout(root.querySelector('.workspace'), signal);

  const report = message => { status.textContent = message; };
  // Video quiz authoring is explicitly deferred: preserve approved UI controls disabled.
  mountAuthoringQuiz({root, stage, entry, readOnly: true, report, signal});

  if (!readOnly && options.actions?.addToLibrary) {
    bindAddToLibraryButton(root, {
      addToLibrary: options.actions.addToLibrary,
      canWrite,
      isSyncingMedia: () => syncingMedia,
      hasPendingMedia: () => !retryMedia.hidden,
      isBusy: () => saving || replacing || syncingMedia || !retryMedia.hidden || discussion.hasPendingWork(),
      report,
      signal
    });
  }
  return () => ({
    recording: discussion.isRecording(),
    saving: saving || replacing,
    dirty: discussion.hasPendingWork()
  });
}
