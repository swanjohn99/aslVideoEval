import {mountUnitDiscussion} from './unit-discussion.js';
import {mountStudioLayout} from './studio-layout.js';
import {buildEditCheckpointPatch, buildReplaceVideoPatch} from './studio-authoring-mutations.js';
import {bindAssessmentQuizPanel, bindQuestionCheckpointControls} from './studio-question-controls.js';
import {authoringItemInstructions} from './studio-authoring-instructions.js';
import {workspaceResponses} from './studio-workspace-responses.js';

function instructionEntry(item, source, locked) {
  const ids = new Set(authoringItemInstructions(item).map(row => row.id));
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
  const header = root.querySelector('.authoring-header');
  for (const id of ['background-activity','account-menu-host']) {
    const node = document.getElementById(id);
    if (!node) continue;
    const slot = document.createComment(id);
    node.before(slot);
    header.append(node);
    signal.addEventListener('abort', () => slot.replaceWith(node), {once:true});
  }
}

export function bindStudioShell(root, options, active, signal) {
  const {source, editor, readOnly, isLocked} = options;
  const mode = readOnly ? 'read-only' : 'edit';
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
  let item = options.item;
  let saving = false;
  const canWrite = () => !readOnly && active();
  const entry = instructionEntry(item, source, isLocked?.());
  const save = async patch => {
    if (!canWrite() || saving) throw Error('This item is busy or no longer editable.');
    const latest = editor.getItem();
    if (latest.id !== item.id || JSON.stringify(latest.comments) !== JSON.stringify(item.comments)) {
      throw Error('Instructions changed. Reopen Studio before saving.');
    }
    saving = true;
    try {
      item = await editor.savePatch(patch, {signal, active:canWrite});
      return item;
    } finally { saving = false; }
  };
  const responses = readOnly ? null : workspaceResponses(editor.media, canWrite, status);
  let replacing = false;
  const updateInstruction = async patch => {
    if (!patch || !canWrite() || isLocked?.()) return;
    await save(patch);
    if (signal.aborted) return;
    const next = instructionEntry(item, source, isLocked?.());
    entry.comments = next.comments;
    discussion.updateEntry({...next, id:entry.id});
  };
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
        const receipt = await editor.media.saveVideo(file, {kind:'reference', filename:file.name});
        const result = receipt.job_id ? await editor.media.mediaSession.awaitSynced(receipt.job_id) : receipt;
        if (!canWrite()) return;
        const assetId = result.asset_id || result.asset?.id;
        await updateInstruction(buildReplaceVideoPatch(item, row.id, {assetId}).patch);
        status.textContent = 'Video replaced.';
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
    dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
    dialog.querySelector('[data-save]').onclick = async () => {
      try {
        const payload = controls.readPayload({prompt:prompt.value});
        await updateInstruction(buildEditCheckpointPatch(item, row.id, payload).patch);
        dialog.close();
      } catch (error) { dialog.querySelector('p').textContent = error.message; }
    };
    dialog.showModal();
  };
  const discussion = mountUnitDiscussion(stage, {
    entry, mode, canWrite, onItemUpdated:null, isTeacher:true, userId:source.accountId, storage:editor.media,
    chooseFeedbackLibrary:responses?.choose, saveFeedbackLibrary:responses?.save,
    onInstructionAction(row, actions) {
      const question = row.comment_kind === 'question';
      if (!question && !row.asset_id) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'unit-text-button';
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
    }
  });
  signal.addEventListener('abort', () => discussion.destroy(), {once:true});
  mountStudioLayout(root.querySelector('.workspace'), signal);
  const player = stage.querySelector('[data-authoring-player]');
  stage.querySelector('.unit-watch').append(root.querySelector('[data-quiz-panel]').content.cloneNode(true));
  const report = message => { status.textContent = message; };
  const quiz = bindAssessmentQuizPanel(root, {
    getItem:() => item, getPlayerSeconds:() => player.currentTime || 0,
    canEdit:() => canWrite() && !entry.locked, active, signal,
    onSavePatch:save, onError:report, onStatus:report
  });
  quiz.refresh(item);
  const dialog = stage.querySelector('[data-checkpoint-editor]');
  stage.querySelector('[data-quiz-preview]').onclick = () => {
    const questions = item.assessment?.questions || [];
    if (!questions.length) return report('Add a quiz question first.');
    discussion.previewQuiz(questions.map(q => ({
      prompt:q.question, choices:q.choices || [], at_seconds:q.timestamp_ms / 1000
    })));
  };
  return () => ({
    recording:discussion.isRecording(),
    saving:saving || replacing || quiz.isSaving(),
    dirty:dialog.open || discussion.hasPendingWork() || quiz.isDirty() || responses?.busy()
  });
}
