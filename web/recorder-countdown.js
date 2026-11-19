// Shared cancelable countdown. The capture callback fires only after all ticks.
export function createRecordingCountdown({seconds = 3, setTimer = setInterval, clearTimer = clearInterval} = {}) {
  let timer = null, generation = 0;
  const cancel = () => {
    generation++;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  function start({onTick = () => {}, onComplete = () => {}} = {}) {
    cancel();
    const token = generation;
    let remaining = Math.max(0, Math.floor(Number(seconds) || 0));
    if (!remaining) { onComplete(); return; }
    onTick(remaining);
    timer = setTimer(() => {
      if (token !== generation) return;
      remaining--;
      if (remaining > 0) onTick(remaining);
      else {cancel(); onComplete();}
    }, 1000);
  }
  return {start, cancel, get active() {return timer !== null;}};
}
