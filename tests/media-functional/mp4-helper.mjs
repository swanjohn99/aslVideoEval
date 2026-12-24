import {readFile} from 'node:fs/promises';

export async function videoPayload(name) {
  const buffer = await readFile(new URL('../fixtures/video/' + name + '.mp4', import.meta.url));
  return {name: name + '.mp4', mimeType: 'video/mp4', buffer};
}

export async function nativePlayback(page, payload, targets) {
  await page.setContent('<input type="file"><video muted playsinline></video>');
  await page.locator('input').setInputFiles(payload);
  return page.evaluate(async times => {
    const file = document.querySelector('input').files[0];
    const video = document.querySelector('video');
    const url = URL.createObjectURL(file);
    let stage = 'metadata';
    let timer;
    let callback;
    let lastFrame;
    const failure = new Promise((_, reject) => {
      video.onerror = () => reject(new Error(file.name + ' ' + stage + ' media error ' +
        video.error.code + ': ' + video.error.message));
      timer = setTimeout(() => reject(new Error(file.name + ' timeout during ' + stage +
        ', currentTime ' + video.currentTime + ', last frame ' + lastFrame)), 15000);
    });
    const event = type => new Promise(resolve => video.addEventListener(type, () => resolve(), {once: true}));
    function matchingFrame(matches) {
      return new Promise(resolve => {
        function presented(_, frame) {
          lastFrame = frame.mediaTime;
          if (matches(frame.mediaTime)) resolve(frame.mediaTime);
          else callback = video.requestVideoFrameCallback(presented);
        }
        callback = video.requestVideoFrameCallback(presented);
      });
    }
    async function run() {
      const ready = event('loadedmetadata');
      video.src = url;
      await ready;
      stage = 'playback';
      const first = matchingFrame(time => time > 0);
      await video.play();
      const presented = await first;
      video.pause();
      const advanced = video.currentTime;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const samples = [];
      for (const target of times) {
        stage = 'seek to ' + target;
        const seeked = event('seeked');
        const frame = matchingFrame(time => Math.abs(time - target) <= 0.25);
        video.currentTime = target;
        await seeked;
        const mediaTime = await frame;
        ctx.drawImage(video, 16, 16, 1, 1, 0, 0, 1, 1);
        const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
        samples.push({target, time: video.currentTime, mediaTime, rgb});
      }
      return {width: video.videoWidth, height: video.videoHeight, duration: video.duration,
        advanced, presented, samples};
    }
    try {
      return await Promise.race([run(), failure]);
    } finally {
      clearTimeout(timer);
      if (callback !== undefined) video.cancelVideoFrameCallback(callback);
      video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }, targets);
}
