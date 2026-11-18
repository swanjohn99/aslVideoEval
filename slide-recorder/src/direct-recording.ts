import { CanvasSource, Mp4OutputFormat, Output, StreamTarget } from 'mediabunny';
import { createRecordingEntry, markRecordingReady, markRecordingInterrupted, listSavedRecordings } from './recording-catalog';
import {
  captureRequestSize,
  capturedPageRect,
  fit,
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  panes,
  recordingOutputHeight,
  type Layout,
  type RecordingViewport,
} from './layout';

export type RecordingPhase = 'idle' | 'preparing' | 'armed' | 'recording' | 'paused' | 'finalizing' | 'error';
export type RecordingSnapshot = { phase: RecordingPhase; message: string; downloadUrl: string | null; downloadName: string | null };
export type RecordingOperation = 'START' | 'STOP' | 'PAUSE' | 'RESUME';
export type RecordingOperationResult = { ok: boolean; rejected?: boolean; state: RecordingPhase; message: string };
type RecordingSession = {
  output: Output;
  source: CanvasSource;
  fileHandle: FileSystemFileHandle;
  fileName: string;
  frameTimer: number | null;
  framePending: Promise<void>;
  frameBusy: boolean;
  frameIndex: number;
  startedAt: number;
  pausedAt: number | null;
  pausedTotal: number;
  frameError: unknown;
  paused: boolean;
};
type CompositionResources = { slides: MediaStream | null; slidesVideo: HTMLVideoElement | null; cameraVideo: HTMLVideoElement; canvas: HTMLCanvasElement; frame: number };
type VideoFrameSource = Pick<HTMLVideoElement, 'readyState' | 'videoWidth' | 'videoHeight'>;

const FRAME_RATE = 30;
const FRAME_DURATION = 1 / FRAME_RATE;
export function recordingFrameTimestamp(startedAt: number, elapsedAt: number, pausedTotal: number, minimumFrame: number) {
  return Math.max(minimumFrame, (elapsedAt - startedAt - pausedTotal) / 1000);
}

const initialSnapshot: RecordingSnapshot = { phase: 'idle', message: 'Select Record to choose the arranged page tab.', downloadUrl: null, downloadName: null };
const timestampName = (date = new Date()) => `slide-camera-${date.toISOString().replace(/[:.]/g, '-')}-${(globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).slice(0, 8)}.mp4`;
const stopStream = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

function waitForVideoFrame(video: HTMLVideoElement) {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const finish = (reason?: Error) => {
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('resize', check);
      reason ? reject(reason) : resolve();
    };
    const check = () => {
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) finish();
    };
    const timer = window.setTimeout(() => finish(new Error('The page or camera did not produce a video frame. Realign the page and try again.')), 5000);
    video.addEventListener('loadeddata', check);
    video.addEventListener('resize', check);
  });
}

export function drawCompositionFrame(
  context: Pick<CanvasRenderingContext2D, 'fillStyle' | 'fillRect' | 'drawImage'>,
  slidesVideo: VideoFrameSource | null,
  cameraVideo: VideoFrameSource | null,
  layout: Layout,
  outputWidth = OUTPUT_WIDTH,
  outputHeight = OUTPUT_HEIGHT,
  viewport: RecordingViewport | null = null,
) {
  context.fillStyle = '#101827';
  context.fillRect(0, 0, outputWidth, outputHeight);
  if (!slidesVideo) {
    if (!cameraVideo || cameraVideo.readyState < 2) return;
    const rect = fit(cameraVideo.videoWidth, cameraVideo.videoHeight, 0, outputWidth, outputHeight);
    if (rect.width && rect.height) context.drawImage(cameraVideo as CanvasImageSource, rect.x, rect.y, rect.width, rect.height);
    return;
  }
  const areas = panes(layout, outputWidth);
  if (slidesVideo.readyState >= 2 && areas.slides.width) {
    const source = viewport
      ? capturedPageRect(slidesVideo.videoWidth, slidesVideo.videoHeight, viewport)
      : { x: 0, y: 0, width: slidesVideo.videoWidth, height: slidesVideo.videoHeight };
    if (source.width && source.height) {
      const destination = layout === '100'
        ? fit(source.width, source.height, areas.slides.x, areas.slides.width, outputHeight)
        : {
            x: areas.slides.x,
            y: (outputHeight - areas.slides.width * source.height / source.width) / 2,
            width: areas.slides.width,
            height: areas.slides.width * source.height / source.width,
          };
      context.drawImage(
        slidesVideo as CanvasImageSource,
        source.x, source.y, source.width, source.height,
        destination.x, destination.y, destination.width, destination.height,
      );
    }
  }
  if (cameraVideo && cameraVideo.readyState >= 2 && areas.camera.width) {
    const rect = fit(cameraVideo.videoWidth, cameraVideo.videoHeight, areas.camera.x, areas.camera.width, outputHeight);
    if (rect.width && rect.height) context.drawImage(cameraVideo as CanvasImageSource, rect.x, rect.y, rect.width, rect.height);
  }
}

export class RecordingController {
  private snapshot: RecordingSnapshot = initialSnapshot;
  private listeners = new Set<(snapshot: RecordingSnapshot) => void>();
  private composition: CompositionResources | null = null;
  private cameraStream: MediaStream | null = null;
  private recordingViewport: RecordingViewport | null = null;
  private layout: Layout = '50';
  private session: RecordingSession | null = null;
  private downloadUrl: string | null = null;
  private operation: Promise<void> = Promise.resolve();

  get current() { return this.snapshot; }
  get hasPageCapture() { return this.composition?.slides?.getVideoTracks().some((track) => track.readyState === 'live') === true; }
  subscribe(listener: (snapshot: RecordingSnapshot) => void) { this.listeners.add(listener); listener(this.snapshot); return () => this.listeners.delete(listener); }
  listSavedRecordings() { return listSavedRecordings(); }
  setLayout(layout: Layout) { this.layout = layout; }
  setRecordingViewport(viewport: RecordingViewport) {
    recordingOutputHeight(viewport);
    captureRequestSize(viewport);
    this.recordingViewport = viewport;
  }
  setCameraStream(stream: MediaStream | null) {
    this.cameraStream = stream;
    if (this.composition) {
      this.composition.cameraVideo.srcObject = stream;
      if (stream) void this.composition.cameraVideo.play().catch(() => undefined);
      else if (!this.composition.slides) void this.serialize(async () => {
        if (this.session) await this.stopRecording();
        await this.releaseCapture(false);
        this.publish('idle', 'Enable the camera to start recording.');
      });
    }
  }

  private publish(phase: RecordingPhase, message: string, downloadName = this.snapshot.downloadName) {
    this.snapshot = { phase, message, downloadUrl: this.downloadUrl, downloadName };
    for (const listener of this.listeners) listener(this.snapshot);
    this.updatePageIndicator();
  }
  private updatePageIndicator() {
    document.title = this.snapshot.phase === 'recording' ? '● Recording' : this.snapshot.phase === 'paused' ? 'Ⅱ Paused' : 'Slide Camera Recorder';
    let icon = document.querySelector<HTMLLinkElement>('link[data-recorder-favicon]');
    if (!icon) { icon = document.createElement('link'); icon.rel = 'icon'; icon.dataset.recorderFavicon = ''; document.head.append(icon); }
    const color = this.snapshot.phase === 'recording' ? '#d92d20' : this.snapshot.phase === 'paused' ? '#d68b00' : '#5067e8';
    icon.href = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="13" fill="${color}"/></svg>`)}`;
  }

  prepareTabCapture(streamId: string, viewport: RecordingViewport) {
    return this.serialize(async () => {
      if (!streamId) throw new Error('Chrome did not provide the arranged page stream. Focus the page and use the recording shortcut again.');
      const captureSize = captureRequestSize(viewport);
      this.publish('preparing', 'Connecting to the arranged page tab…');
      let slides: MediaStream;
      try {
        slides = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { mandatory: {
            chromeMediaSource: 'tab', chromeMediaSourceId: streamId,
            minWidth: captureSize.width, maxWidth: captureSize.width,
            minHeight: captureSize.height, maxHeight: captureSize.height,
            maxFrameRate: 30,
          } },
        } as unknown as MediaStreamConstraints);
      } catch (reason) {
        throw new Error(reason instanceof Error ? `Could not capture the arranged page: ${reason.message}` : 'Could not capture the arranged page.');
      }
      await this.adoptPageCapture(slides, viewport);
    });
  }

  prepareBrowserCapture(viewportPromise: Promise<RecordingViewport>) {
    // getDisplayMedia must start in the original button click task. Convert
    // both promises to settled results immediately so a slow picker cannot
    // create an unhandled rejection while another recorder operation finishes.
    const displayResult = navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser', frameRate: { ideal: 30, max: 30 } },
      audio: false,
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
      systemAudio: 'exclude',
    } as DisplayMediaStreamOptions).then(
      (value) => ({ ok: true as const, value }),
      (reason: unknown) => ({ ok: false as const, reason }),
    );
    const viewportResult = viewportPromise.then(
      (value) => ({ ok: true as const, value }),
      (reason: unknown) => ({ ok: false as const, reason }),
    );
    return this.serialize(async () => {
      this.publish('preparing', 'Choose the arranged presentation tab in Chrome’s picker…');
      const [display, measured] = await Promise.all([displayResult, viewportResult]);
      if (!display.ok) {
        const cancelled = display.reason instanceof DOMException && ['NotAllowedError', 'AbortError'].includes(display.reason.name);
        throw new Error(cancelled
          ? 'Tab selection was cancelled. Select Record to try again.'
          : display.reason instanceof Error ? `Could not share the presentation tab: ${display.reason.message}` : 'Could not share the presentation tab.');
      }
      if (!measured.ok) {
        stopStream(display.value);
        throw measured.reason;
      }
      const tracks = display.value.getVideoTracks();
      const surface = tracks[0]?.getSettings().displaySurface;
      if (tracks.length !== 1 || display.value.getAudioTracks().length !== 0 || surface !== 'browser') {
        stopStream(display.value);
        throw new Error('Choose a Chrome tab, not a window or an entire screen. Audio sharing is not used.');
      }
      await this.adoptPageCapture(display.value, measured.value);
    });
  }

  toggleRecording() { return this.serialize(async () => {
    if (this.snapshot.phase === 'idle' || this.snapshot.phase === 'error' || this.snapshot.phase === 'armed') await this.startRecording();
    else if (this.snapshot.phase === 'recording' || this.snapshot.phase === 'paused') await this.stopRecording();
    else throw new Error('Recording is still being prepared. Try again in a moment.');
  }); }
  togglePause() { return this.serialize(async () => {
    if (this.snapshot.phase === 'recording' && this.session) { this.session.paused = true; this.session.pausedAt = performance.now(); this.publish('paused', 'Recording paused. Select Resume or use the keyboard shortcut.'); }
    else if (this.snapshot.phase === 'paused' && this.session) { this.session.pausedTotal += performance.now() - (this.session.pausedAt || performance.now()); this.session.pausedAt = null; this.session.paused = false; this.publish('recording', 'Recording. Select Stop or use the keyboard shortcut.'); }
  }); }
  execute(operation: RecordingOperation, viewport?: RecordingViewport): Promise<RecordingOperationResult> {
    let result: RecordingOperationResult | null = null;
    return this.serialize(async () => {
      const phase = this.snapshot.phase;
      if (operation === 'START') {
        if (!['idle', 'armed', 'error'].includes(phase)) {
          result = { ok: false, rejected: true, state: phase, message: 'Recording has already started or the recorder is busy.' };
          return;
        }
        await this.startRecording(viewport);
      } else if (operation === 'STOP') {
        if (!this.session || !['recording', 'paused'].includes(phase)) {
          result = { ok: false, rejected: true, state: phase, message: 'There is no active recording to stop.' };
          return;
        }
        await this.stopRecording();
      } else if (operation === 'PAUSE') {
        if (!this.session || phase !== 'recording') {
          result = { ok: false, rejected: true, state: phase, message: 'Pause is available only while recording.' };
          return;
        }
        this.session.paused = true;
        this.session.pausedAt = performance.now();
        this.publish('paused', 'Recording paused. Select Resume or use the keyboard shortcut.');
      } else if (operation === 'RESUME') {
        if (!this.session || phase !== 'paused') {
          result = { ok: false, rejected: true, state: phase, message: 'Resume is available only while recording is paused.' };
          return;
        }
        this.session.paused = false;
        this.session.pausedTotal += performance.now() - (this.session.pausedAt || performance.now());
        this.session.pausedAt = null;
        this.publish('recording', 'Recording. Select Stop or use the keyboard shortcut.');
      }
      result = { ok: true, state: this.snapshot.phase, message: this.snapshot.message };
    }).then(() => result ?? { ok: false, state: this.snapshot.phase, message: this.snapshot.message });
  }
  pauseForFocusLoss() { return this.serialize(async () => { if (this.snapshot.phase === 'recording' && this.session) { this.session.paused = true; this.session.pausedAt = performance.now(); this.publish('paused', 'Recording paused because the page lost focus. Select Resume or use the keyboard shortcut.'); } }); }
  finishAndRelease() { return this.serialize(async () => { if (this.session) await this.stopRecording(); await this.releaseCapture(false); this.publish('idle', 'Select Start to arrange another recording.'); }); }

  private serialize(work: () => Promise<void>) {
    this.operation = this.operation.catch(() => undefined).then(work).catch((reason) => { this.publish('error', reason instanceof Error ? reason.message : 'The recording action failed.'); });
    return this.operation;
  }
  private async adoptPageCapture(slides: MediaStream, viewport: RecordingViewport) {
    const tracks = slides.getVideoTracks();
    if (tracks.length !== 1) { stopStream(slides); throw new Error('Chrome did not provide one video track for the arranged page.'); }
    if (this.session) await this.stopRecording();
    await this.releaseCapture(false);
    this.setRecordingViewport(viewport);
    try { await this.createComposition(slides); }
    catch (reason) { stopStream(slides); throw reason; }
    tracks[0].contentHint = 'detail';
    tracks[0].onended = () => { void this.captureEnded(); };
    this.publish('armed', 'Page capture ready. Starting recording…');
  }
  private async createComposition(slides: MediaStream | null) {
    const cameraTrack = this.cameraStream?.getVideoTracks()[0];
    if (!slides && (!cameraTrack || cameraTrack.readyState !== 'live')) throw new Error('Enable the camera before starting a recording.');
    const slidesVideo = slides ? document.createElement('video') : null;
    const cameraVideo = document.createElement('video');
    for (const video of [slidesVideo, cameraVideo]) {
      if (!video) continue;
      video.muted = true; video.playsInline = true; video.autoplay = true;
    }
    if (slidesVideo) slidesVideo.srcObject = slides;
    cameraVideo.srcObject = this.cameraStream;
    await Promise.all([
      slidesVideo?.play().catch(() => undefined) ?? Promise.resolve(),
      cameraVideo.srcObject ? cameraVideo.play().catch(() => undefined) : Promise.resolve(),
    ]);
    await Promise.all([
      slidesVideo ? waitForVideoFrame(slidesVideo) : Promise.resolve(),
      cameraVideo.srcObject ? waitForVideoFrame(cameraVideo) : Promise.resolve(),
    ]);
    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT_WIDTH; canvas.height = OUTPUT_HEIGHT;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot compose the camera into a recording. Use current desktop Chrome.');
    const draw = () => {
      drawCompositionFrame(context, slidesVideo, cameraVideo, this.layout, canvas.width, canvas.height, this.recordingViewport);
      if (this.composition) this.composition.frame = requestAnimationFrame(draw);
    };
    this.composition = { slides, slidesVideo, cameraVideo, canvas, frame: requestAnimationFrame(draw) };
  }
  private async startRecording(viewport?: RecordingViewport) {
    if (!this.composition) await this.createComposition(null);
    const composition = this.composition;
    if (!composition) throw new Error('The camera recording stream is not ready. Turn the camera on and try again.');
    const canvas = composition.canvas;
    if (composition.slides && viewport) this.setRecordingViewport(viewport);
    const outputHeight = composition.slides
      ? recordingOutputHeight(this.recordingViewport ?? {
          fullViewportWidth: Number.NaN, fullViewportHeight: Number.NaN,
          captureViewportWidth: Number.NaN, captureViewportHeight: Number.NaN,
        })
      : OUTPUT_HEIGHT;
    canvas.width = OUTPUT_WIDTH;
    canvas.height = outputHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot compose the page and camera into a recording. Use current desktop Chrome.');
    drawCompositionFrame(context, composition.slidesVideo, composition.cameraVideo, this.layout, canvas.width, canvas.height, this.recordingViewport);
    const root = await navigator.storage.getDirectory();
    // Only release the old object URL; the OPFS file and catalog entry remain.
    if (this.downloadUrl) URL.revokeObjectURL(this.downloadUrl);
    this.downloadUrl = null;
    const fileName = timestampName();
    await createRecordingEntry(fileName, { root });
    const fileHandle = await root.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    const source = new CanvasSource(canvas, {
      codec: 'avc', fullCodecString: 'avc1.42E028', bitrate: 8_000_000, keyFrameInterval: 2,
      transform: { width: canvas.width, height: canvas.height, fit: 'fill', frameRate: 30 },
    });
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(writable as unknown as WritableStream, { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
    output.addVideoTrack(source, { name: 'Page and camera' });
    const session: RecordingSession = {
      output, source, fileHandle, fileName, frameTimer: null, framePending: Promise.resolve(),
      frameBusy: false, frameIndex: 0, startedAt: 0, pausedAt: null, pausedTotal: 0, frameError: null, paused: false,
    };
    this.session = session;
    try {
      await output.start();
      await source.add(0, FRAME_DURATION);
      session.startedAt = performance.now();
      session.frameIndex = 1;
      session.frameTimer = window.setInterval(() => this.queueFrame(session), 1000 / FRAME_RATE);
      this.publish('recording', 'Recording. Select Stop or use the keyboard shortcut.', fileName);
    } catch (reason) {
      this.session = null;
      await output.cancel().catch(() => undefined);
      throw reason;
    }
  }
  private queueFrame(session: RecordingSession) {
    if (this.session !== session || session.paused || session.frameBusy) return;
    session.frameBusy = true;
    const timestamp = recordingFrameTimestamp(session.startedAt, performance.now(), session.pausedTotal, session.frameIndex * FRAME_DURATION);
    session.frameIndex = Math.floor(timestamp * FRAME_RATE) + 1;
    session.framePending = Promise.resolve()
      .then(() => session.source.add(timestamp, FRAME_DURATION))
      .catch((reason) => {
        session.frameError = reason;
        if (this.session === session) void this.failSession(reason);
      })
      .finally(() => { session.frameBusy = false; });
  }
  private async stopRecording() {
    const session = this.session; if (!session) return;
    this.publish('finalizing', 'Finalizing the MP4…', session.fileName);
    this.session = null; session.paused = true;
    if (session.pausedAt !== null) session.pausedTotal += performance.now() - session.pausedAt;
    if (session.frameTimer !== null) window.clearInterval(session.frameTimer);
    try {
      await session.framePending;
      if (session.frameError) throw session.frameError;
      const finalTimestamp = recordingFrameTimestamp(session.startedAt, session.pausedAt ?? performance.now(), session.pausedTotal, session.frameIndex * FRAME_DURATION);
      await session.source.add(finalTimestamp, FRAME_DURATION);
      session.source.close();
      await session.output.finalize();
      await markRecordingReady(session.fileName, { root: await navigator.storage.getDirectory() });
      const file = await session.fileHandle.getFile(); this.downloadUrl = URL.createObjectURL(file);
      this.publish('armed', 'Recording saved. Select Record to start a new file.', session.fileName);
      const link = document.createElement('a'); link.href = this.downloadUrl; link.download = session.fileName; link.click();
    } catch (reason) {
      await markRecordingInterrupted(session.fileName).catch(() => undefined);
      await session.output.cancel().catch(() => undefined); throw reason;
    }
  }
  private async failSession(reason: unknown) {
    const session = this.session; if (!session) return;
    this.session = null; session.paused = true;
    if (session.frameTimer !== null) window.clearInterval(session.frameTimer);
    await session.output.cancel().catch(() => undefined);
    await markRecordingInterrupted(session.fileName).catch(() => undefined);
    this.publish('error', `Recording stopped: ${reason instanceof Error ? reason.message : 'the encoder failed.'}`);
  }
  private async captureEnded() {
    if (this.session) await this.serialize(() => this.stopRecording());
    await this.releaseCapture(true);
    this.publish('error', 'Page sharing ended. The current recording was finalized; select Record to share the page again.');
  }
  private async releaseCapture(alreadyEnded: boolean) {
    const composition = this.composition; this.composition = null; this.recordingViewport = null; if (!composition) return;
    cancelAnimationFrame(composition.frame);
    composition.slides?.getVideoTracks().forEach((track) => { track.onended = null; });
    if (!alreadyEnded) stopStream(composition.slides);
    if (composition.slidesVideo) composition.slidesVideo.srcObject = null; composition.cameraVideo.srcObject = null;
  }
}
