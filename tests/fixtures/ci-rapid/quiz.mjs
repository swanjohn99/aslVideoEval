// Disposable state and persistence fixture for the rapid pilot.
export function quizJourney({eligible=true, noOp=false, rejectSave=false, partialSave=false, seed={type:'video',questions:[]}}={}) {
  let record=structuredClone(seed);
  let draft=structuredClone(seed);
  let view='assignment';
  let explanation;
  return {
    requestSwitch() {
      if(!eligible) {
        explanation='Submitted responses prevent switching';
        return;
      }
      view='confirm';
    },
    cancel() { if(view==='confirm') view='assignment'; },
    confirm() {
      if(view!=='confirm' || noOp) return;
      draft.type='quiz';
      view='questions';
    },
    addQuestion(question) { if(view==='questions') draft.questions.push(question); },
    save() {
      if(rejectSave) {
        if(partialSave) record.type=draft.type;
        throw Error('Save failed');
      }
      record=structuredClone(draft);
    },
    read:()=>structuredClone(record),
    reopen() { draft=structuredClone(record); view=draft.type==='quiz'?'questions':'assignment'; },
    inspect:()=>({view,type:draft.type,toolbar:view==='questions'?'quiz-controls':'assignment-controls',
      panel:view==='questions'?'shared-questions':null,questions:structuredClone(draft.questions),explanation})
  };
}
