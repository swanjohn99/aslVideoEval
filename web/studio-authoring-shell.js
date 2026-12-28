import {mountUnitDiscussion} from './unit-discussion.js';
import {mountStudioLayout} from './studio-layout.js';
import {buildEditCheckpointPatch, buildReplaceVideoPatch} from './studio-authoring-mutations.js';
import {bindQuestionCheckpointControls, listQuizVideoCandidates} from './studio-question-controls.js';
import {mountAuthoringQuiz} from './studio-authoring-quiz.js';
import {authoringItemInstructions} from './studio-authoring-instructions.js';
import {workspaceResponses} from './studio-workspace-responses.js';
import {studioMediaIntents} from './studio-media-intents.js';
import {ADD_TO_LIBRARY_LABEL,formatLibraryCopyStatus} from './classes-data/instructional-actions.js';

function instructionEntry(item, source, locked, readOnly) {
  const viewClassSnapshot = readOnly && source.workspace === 'classes';
  const ids = new Set(authoringItemInstructions(item, {viewClassSnapshot}).map(row => row.id));
  return {
    id:item.id, title:item.title, class_id:JSON.stringify([source.workspace, source.documentId]),
    is_assignment:(item.library_type || item.type) === 'assignment' || !!item.is_assignment,
    locked:locked || item.locked || item.student_started,
    publication_state:item.publication_state, created_at:item.created_at,
    description:item.description_rich?.length ? item.description_rich : item.description,
    asset_id:item.asset_id || item.video_asset_id, duration:item.duration,
    comments:(item.comments || []).filter(row => ids.has(row.id))
  };
}

function moveAccountActions(root, signal) {
  const target = root.querySelector('[data-authoring-actions]') || root.querySelector('.authoring-header');
  for (const id of ['background-activity','account-menu-host']) {
    const node = document.getElementById(id);
    if (!node) continue;
    const slot = document.createComment(id);
    node.before(slot);
    target.append(node);
    signal.addEventListener('abort', () => slot.replaceWith(node), {once:true});
  }
}

// Library snapshots store the quiz separately from the Classes assessment.
function normalizeAuthoringItem(item){
  if(!item || typeof item !== 'object')return item;
  if(item.assessment || !Object.hasOwn(item, 'quiz'))return item;
  const {quiz,...saved}=item;
  if(!quiz)return saved;
  return {...saved,assessment:{type:'quiz',written_response_enabled:Boolean(quiz.written_response_enabled),questions:structuredClone(quiz.questions||[])}};
}

function bindAddToLibraryButton(root, {addToLibrary, canWrite, isSyncingMedia, hasPendingMedia, isBusy, report, signal}) {
  const copy = document.createElement('button');
  copy.type = 'button'; copy.className = 'secondary'; copy.textContent = ADD_TO_LIBRARY_LABEL; copy.setAttribute('data-testid', 'add-to-library');
  const actionsHost = root.querySelector('[data-authoring-actions]') || root.querySelector('.authoring-header');
  const firstAccountControl = actionsHost.querySelector('#background-activity, #account-menu-host');
  if (firstAccountControl) firstAccountControl.before(copy);
  else actionsHost.append(copy);
  signal.addEventListener('abort', () => copy.remove(), {once:true});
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
    } catch (error) { if (!signal.aborted) report(error.message); }
    finally { copy.disabled = false; }
  };
}

export function bindStudioShell(root, options, active, signal) {
  const {source, editor, readOnly, isLocked} = options;
  const {mode,storage,initialItem} = readOnly
    ? {mode:'read-only',storage:options.viewerMedia(),initialItem:normalizeAuthoringItem(options.item)}
    : {mode:'edit',storage:editor.media,initialItem:normalizeAuthoringItem(options.item)};
  const status = root.querySelector('[data-authoring-status]');
  const stage = root.querySelector('#unit-discussion');
  const styles = document.querySelectorAll('link[data-studio-style]');
  for (const style of styles) style.setAttribute('media', 'all');
  signal.addEventListener('abort', () => {
    for (const style of styles) style.setAttribute('media', 'not all');
  }, {once:true});
  root.querySelector('.authoring-header').toggleAttribute('data-read-only',Boolean(readOnly));
  root.querySelector('#authoring-title').textContent = readOnly ? 'Studio' : 'Studio · Edit';
  moveAccountActions(root, signal);
  let item = initialItem;
  let saving = false;
  const canWrite = () => !readOnly && active();
  const entry = instructionEntry(item, source, isLocked?.(), readOnly);
  const save = async patch => {
    if (!canWrite() || saving) throw Error('This item is busy or no longer editable.');
    const latest = editor.getItem();
    if (latest.id !== item.id || JSON.stringify(latest.comments) !== JSON.stringify(item.comments)) {
      throw Error('Instructions changed. Reopen Studio before saving.');
    }
    saving = true;
    try {
      item = normalizeAuthoringItem(await editor.savePatch(patch, {signal, active:canWrite}));
      return item;
    } finally { saving = false; }
  };
  const responses = readOnly ? null : workspaceResponses(editor.media, canWrite, status);
  let replacing = false;
  const session=storage?.mediaSession;
  const mediaIntents=readOnly||!session?.userId?null:studioMediaIntents(session,['instructions',source]);
  const retryMedia=document.createElement('button');
  retryMedia.type='button';retryMedia.textContent='Retry pending video';retryMedia.hidden=true;
  status.after(retryMedia);
  signal.addEventListener('abort',()=>retryMedia.remove(),{once:true});
  let recovering=false, syncingMedia=false;
  const updateInstruction = async patch => {
    if (!patch || !canWrite() || isLocked?.()) throw Error('Instructions are no longer editable. The pending video is retained.');
    await save(patch);
    if (signal.aborted) return;
    const next = instructionEntry(item, source, isLocked?.(), readOnly);
    discussion.updateEntry({...next, id:entry.id});
    entry.asset_id = next.asset_id;
    entry.comments = next.comments;
    quizBridge?.refresh();
  };
  async function applyPendingMediaIntent(intent, assetId, reviewChanges) {
    const latest = editor.getItem();
    const existing = latest.comments?.find(comment => comment.id === (intent.record?.commentId || intent.rowId));
    if (existing?.asset_id === assetId) return true;
    if (JSON.stringify(latest) !== JSON.stringify(intent.base)) {
      if (!reviewChanges) throw Error('Instructions changed. Pending video retained on this device. Use Retry pending video to review.');
      if (!intent.record && !existing) throw Error('The original instruction was removed. The pending video remains on this device.');
      if (!confirm('Apply the pending video to this original item using its current instructions?')) return false;
      item = latest;
    }
    if (!intent.record) {
      const built = buildReplaceVideoPatch(latest, intent.rowId, {assetId});
      const patch = built.patch ? {...built.patch} : null;
      if (patch && entry.is_assignment && existing?.asset_id && (latest.asset_id === existing.asset_id || !latest.asset_id)) {
        patch.asset_id = assetId;
      }
      await updateInstruction(patch);
      return true;
    }
    const record = intent.record;
    const comment = {
      id: record.commentId, timestamp: record.timestamp, parent_comment_id: record.parentCommentId || null,
      body: record.body || 'Video comment', rich_text: record.rich_text || [], asset_id: assetId,
      comment_kind: record.commentKind || 'video', ...(record.question ? {question: record.question} : {}),
      status: record.status, created_at: record.createdAt
    };
    const shouldBindPrimary = Boolean(
      entry.is_assignment &&
      !Number.isFinite(record.timestamp) &&
      !latest.asset_id &&
      !latest.video_asset_id &&
      listQuizVideoCandidates(latest).length === 0
    );
    await updateInstruction({
      comments: [...(latest.comments || []), comment],
      ...(shouldBindPrimary ? {asset_id: assetId} : {})
    });
    return true;
  }
  async function resumeMedia(reviewChanges=false){
    if(!mediaIntents||recovering||!canWrite())return;
    recovering=true;
    try{
      const pending=await mediaIntents.pending();
      if(!canWrite())return;
      retryMedia.hidden=!pending.length;
      if(pending.length)syncingMedia=true;
      for(const row of pending){
        status.textContent='Video saved locally. Synchronizing… You may go Back and reopen this item to resume.';
        const assetId=await mediaIntents.resolve(row,{retry:reviewChanges});
        if(!canWrite())return;
        if(!await applyPendingMediaIntent(row.studioIntent,assetId,reviewChanges))return;
        await mediaIntents.complete(row);
        if(!canWrite())return;
        retryMedia.hidden=true;status.textContent='Video saved.';
      }
    }catch(error){if(canWrite()){status.textContent=error.message;retryMedia.hidden=false;}}
    finally{recovering=false;syncingMedia=false;}
  }
  retryMedia.onclick=()=>void resumeMedia(true);
  if(mediaIntents)void resumeMedia();
  const replaceVideo = row => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.onchange = async () => {
      const file = input.files[0];
      if (!file || !canWrite() || replacing || isLocked?.()) return;
      if (!confirm('Replace this video? Check all existing timestamps after replacement.')) return;
      replacing = true;
      status.textContent = 'Uploading replacement…';
      try {
        if((await mediaIntents.pending()).length)throw Error('Finish or retry the pending video replacement first.');
        await mediaIntents.enqueue(file,{title:item.title,rowId:row.id,base:structuredClone(editor.getItem())});
        replacing=false;
        void resumeMedia();
      } catch (error) { status.textContent = error.message; }
      finally { replacing = false; }
    };
    input.click();
  };
  const editQuestion = row => {
    const dialog = stage.querySelector('[data-checkpoint-editor]');
    const fields = stage.querySelector('[data-question-box]').cloneNode(true);
    dialog.querySelector('[data-fields]').replaceChildren(fields);
    const controls = bindQuestionCheckpointControls(dialog);
    controls.setVisible(true);
    controls.setValue({checked:true, choices:row.question?.choices, correctChoice:row.question?.correct_choice});
    controls.toggle.closest('label').hidden = true;
    const prompt = dialog.querySelector('[data-prompt]');
    prompt.value = row.question?.prompt || row.body;
    dialog.querySelector('p').textContent = '';
    const original=JSON.stringify({prompt:prompt.value,choices:row.question?.choices||[],correct:row.question?.correct_choice??''});
    let questionSaving=false;
    const dismiss=()=>{
      if(questionSaving){dialog.querySelector('p').textContent='Saving question… Please wait before closing.';return;}
      const payload=controls.readPayload({prompt:prompt.value});
      if(JSON.stringify({prompt:prompt.value,choices:payload.choices,correct:payload.correct_choice??''})!==original&&!confirm('Discard unsaved question changes?'))return;
      dialog.close();
    };
    dialog.querySelector('[data-cancel]').onclick=dismiss;
    dialog.oncancel=event=>{event.preventDefault();dismiss();};
    dialog.querySelector('[data-save]').onclick = async () => {
      if(questionSaving)return;
      const fields=[...dialog.querySelectorAll('button,input,textarea,select')].map(node=>[node,node.disabled]);
      try {
        const payload = controls.readPayload({prompt:prompt.value});
        questionSaving=true;
        for(const [node] of fields)node.disabled=true;
        dialog.querySelector('p').textContent='Saving question… Please wait before closing.';
        await updateInstruction(buildEditCheckpointPatch(item, row.id, payload).patch);
        dialog.close();
      } catch (error) { dialog.querySelector('p').textContent = error.message; }
      finally{questionSaving=false;for(const [node,disabled] of fields)node.disabled=disabled;}
    };
    dialog.showModal();
  };
  let quizBridge = null;
  const header = root.querySelector('.authoring-header');
  const stageMeta = root.ownerDocument.createElement('div');
  stageMeta.className = 'authoring-stage-meta';
  stageMeta.dataset.authoringStageMeta = '1';
  const headerActions = header?.querySelector('[data-authoring-actions]');
  if (headerActions) headerActions.before(stageMeta);
  else header?.append(stageMeta);
  signal.addEventListener('abort', () => stageMeta.remove(), {once: true});
  const discussion = mountUnitDiscussion(stage, {
    entry, mode, canWrite, onItemUpdated:null, isTeacher:true, userId:source.accountId, storage,
    stageHeaderTarget: header ? stageMeta : null,
    onStageTargetChange: () => quizBridge?.syncVisibility?.(),
    chooseFeedbackLibrary:responses?.choose, saveFeedbackLibrary:responses?.save,
    isQuizMode: () => Boolean(quizBridge?.isQuizMode()),
    onAddQuickQuestion: () => quizBridge?.openAddQuickQuestion(),
    onQueueInstructionVideo:readOnly?null:async(file,record)=>{
      if(!canWrite()||isLocked?.())throw Error('Instructions are locked.');
      if((await mediaIntents.pending()).length)throw Error('Finish or retry the pending instruction video first.');
      await mediaIntents.enqueue(file,{title:item.title,record,base:structuredClone(editor.getItem())});
      void resumeMedia();
    },
    onInstructionAction(row, actions) {
      const question = row.comment_kind === 'question';
      if (!question && !row.asset_id) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'unit-text-button';
      button.dataset.instructionAction = question ? 'edit-question' : 'replace-video';
      button.textContent = question ? 'Edit question' : 'Replace video';
      button.onclick = event => {
        event.stopPropagation();
        if (canWrite() && !discussion.hasPendingWork()) {
          if (question) editQuestion(row);
          else replaceVideo(row);
        } else status.textContent = 'Finish your current edit first.';
      };
      actions.append(button);
    },
    onSaveLibraryComments:readOnly ? null : async comments => {
      const ids = new Set(entry.comments.map(row => row.id));
      const retained = (item.comments || []).filter(row => !ids.has(row.id));
      await save({comments:[...comments, ...retained]});
      entry.comments = comments;
      quizBridge?.refresh();
    }
  });
  signal.addEventListener('abort', () => discussion.destroy(), {once:true});
  mountStudioLayout(root.querySelector('.workspace'), signal);
  const player = stage.querySelector('[data-authoring-player]');
  const report = message => { status.textContent = message; };
  quizBridge = mountAuthoringQuiz({
    root, stage, discussion, player, entry,
    getItem: () => item,
    canWrite, readOnly: Boolean(readOnly), isLocked, active, signal,
    hasPendingVideo: () => Boolean(syncingMedia || !retryMedia.hidden),
    isBusy: () => Boolean(saving || replacing || syncingMedia || !retryMedia.hidden || discussion.isRecording() || discussion.hasPendingWork() || responses?.busy() || quizBridge?.checkpointDialog?.open),
    onSavePatch: save,
    onEntryCommentsChanged: updated => {
      const next = instructionEntry(updated, source, isLocked?.(), readOnly);
      discussion.updateEntry({...next, id: entry.id});
      entry.asset_id = next.asset_id;
      entry.comments = next.comments;
    },
    report
  });
  discussion.syncQuizMode();
  const dialog = quizBridge.checkpointDialog;
  if (!readOnly && options.actions?.addToLibrary) {
    bindAddToLibraryButton(root, {
      addToLibrary:options.actions.addToLibrary,
      canWrite,
      isSyncingMedia:() => syncingMedia,
      hasPendingMedia:() => !retryMedia.hidden,
      isBusy:() => saving || replacing || quizBridge.isSaving() || dialog.open || discussion.hasPendingWork() || quizBridge.isDirty() || responses?.busy(),
      report,
      signal
    });
  }
  return () => ({
    recording:discussion.isRecording(),
    saving:saving || replacing || quizBridge.isSaving(),
    dirty:dialog.open || discussion.hasPendingWork() || quizBridge.isDirty() || responses?.busy()
  });
}
