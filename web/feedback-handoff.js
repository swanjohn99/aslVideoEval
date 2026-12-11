// Coordinate two independent media elements. Only an automatic timestamp
// handoff is allowed to resume the main video when the feedback clip ends.
export function createFeedbackHandoff({main, feedback, resolveSource, onReady = () => {}, onError = () => {}}) {
  let generation = 0;
  let automatic = null;

  function cancel() {
    generation++;
    automatic = null;
    feedback.pause();
  }

  async function start(assetId, isCurrent) {
    cancel();
    const request = generation;
    try {
      const source = await resolveSource(assetId);
      // Fetching a private clip can be slow. Never start a stale selection.
      if (request !== generation || !isCurrent()) return;
      if (!source) throw new Error('The feedback clip is unavailable.');
      if (feedback.dataset.asset !== assetId || feedback.getAttribute('src') !== source) {
        feedback.src = source;
        feedback.dataset.asset = assetId;
        feedback.load();
      }
      feedback.currentTime = 0;
      onReady();
      automatic = {request, isCurrent};
      await feedback.play();
    } catch (error) {
      if (request !== generation) return;
      automatic = null;
      onError(error?.status === 410 || error?.message === 'Video no longer available.'
        ? 'Video not available.' : 'Feedback video could not play: ' + error.message);
      // Keep the main video paused so the student can still read the note.
    }
  }

  const onPlay=()=>main.pause();
  const onPause=()=>{
    // A user-initiated pause does not automatically restart the main video.
    if (!feedback.ended) automatic = null;
  };
  const onEnded=()=>{
    const resume = automatic?.request === generation && automatic.isCurrent();
    automatic = null;
    if (resume && main.paused) {
      main.play().catch(error => onError('Video could not resume: ' + error.message));
    }
  };
  main.addEventListener('play',cancel);
  feedback.addEventListener('play',onPlay);
  feedback.addEventListener('pause',onPause);
  feedback.addEventListener('ended',onEnded);
  function destroy(){
    cancel();
    main.removeEventListener('play',cancel);
    feedback.removeEventListener('play',onPlay);
    feedback.removeEventListener('pause',onPause);
    feedback.removeEventListener('ended',onEnded);
  }
  return {start, cancel, destroy};
}
