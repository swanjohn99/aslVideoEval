import {
  MediaStreamVideoTrackSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  type CropRectangle,
} from 'mediabunny';
import { createRecordingEntry, markRecordingReady, markRecordingInterrupted, listSavedRecordings } from './recording-catalog';

export type RecordingPhase = 'idle' | 'preparing' | 'armed' | 'recording' | 'paused' | 'finalizing' | 'error';
export type RecordingSnapshot = {
  phase: RecordingPhase;
  message: string;
  downloadUrl: string | null;
  downloadName: string | null;
};

export type ScreenGeometry = { left: number; top: number; width: number; height: number; devicePixelRatio?: number };
type RecordingSession = {
  output: Output;
  source: MediaStreamVideoTrackSource;
  track: MediaStreamTrack;
  fileHandle: FileSystemFileHandle;
  fileName: string;
};

const initialSnapshot: RecordingSnapshot = {
  phase: 'idle',
  message: 'Detach Slides to prepare local recording.',
  downloadUrl: null,
  downloadName: null,
};

const evenPosition = (value: number) => Math.floor(value / 2) * 2;
const evenSize = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
const timestampName = (date = new Date()) => {
  const stamp = date.toISOString().replace(/[:.]/g, '-');
  const unique = (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).slice(0, 8);
  return `slide-camera-${stamp}-${unique}.mp4`;
};

export function calculateCaptureCrop(
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  metrics: { screenX: number; screenY: number; outerWidth: number; outerHeight: number; innerWidth: number; innerHeight: number },
  screen: ScreenGeometry,
  capturedWidth: number,
  capturedHeight: number,
): CropRectangle {
  const insetX = Math.max(0, metrics.outerWidth - metrics.innerWidth) / 2;
  const insetY = Math.max(0, metrics.outerHeight - metrics.innerHeight);
  const scaleX = capturedWidth / screen.width;
  const scaleY = capturedHeight / screen.height;
  const rawLeft = Math.round((metrics.screenX + insetX + rect.left - screen.left) * scaleX);
  const rawTop = Math.round((metrics.screenY + insetY + rect.top - screen.top) * scaleY);
  const left = Math.max(0, Math.min(evenPosition(rawLeft), capturedWidth - 2));
  const top = Math.max(0, Math.min(evenPosition(rawTop), capturedHeight - 2));
  const width = evenSize(Math.min(rect.width * scaleX, capturedWidth - left));
  const height = evenSize(Math.min(rect.height * scaleY, capturedHeight - top));
  if (width < 320 || height < 180) throw new Error('The recording area is too small. Enlarge the recorder window and try again.');
  return { left, top, width, height };
}

export class RecordingController {
  private snapshot: RecordingSnapshot = initialSnapshot;
  private listeners = new Set<(snapshot: RecordingSnapshot) => void>();
  private captureStream: MediaStream | null = null;
  private captureTrack: MediaStreamTrack | null = null;
  private screen: ScreenGeometry | null = null;
  private crop: CropRectangle | null = null;
  private session: RecordingSession | null = null;
  private downloadUrl: string | null = null;
  private operation: Promise<void> = Promise.resolve();

  get current() { return this.snapshot; }

  listSavedRecordings() { return listSavedRecordings(); }

  subscribe(listener: (snapshot: RecordingSnapshot) => void) {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  private publish(phase: RecordingPhase, message: string, downloadName = this.snapshot.downloadName) {
    this.snapshot = { phase, message, downloadUrl: this.downloadUrl, downloadName };
    for (const listener of this.listeners) listener(this.snapshot);
    this.updatePageIndicator();
  }

  private updatePageIndicator() {
    const label = this.snapshot.phase === 'recording' ? '● Recording' : this.snapshot.phase === 'paused' ? 'Ⅱ Paused' : 'Slide Camera Recorder';
    document.title = label;
    let icon = document.querySelector<HTMLLinkElement>('link[data-recorder-favicon]');
    if (!icon) {
      icon = document.createElement('link');
      icon.rel = 'icon';
      icon.dataset.recorderFavicon = '';
      document.head.append(icon);
    }
    const color = this.snapshot.phase === 'recording' ? '#d92d20' : this.snapshot.phase === 'paused' ? '#d68b00' : '#5067e8';
    icon.href = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="13" fill="${color}"/></svg>`)}`;
  }

  async prepareCapture(screenPromise: Promise<ScreenGeometry>) {
    if (this.captureTrack?.readyState === 'live') return;
    this.publish('preparing', 'Choose the display containing both Slides and the camera.');
    try {
      // Request capture immediately in the original click task. The extension
      // resolves display geometry independently without adding another prompt.
      const displayPromise = navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30, max: 30 } },
        audio: false,
        monitorTypeSurfaces: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'exclude',
        systemAudio: 'exclude',
      } as DisplayMediaStreamOptions);
      const [screenResult, streamResult] = await Promise.allSettled([screenPromise, displayPromise]);
      if (screenResult.status === 'rejected' || streamResult.status === 'rejected') {
        if (streamResult.status === 'fulfilled') streamResult.value.getTracks().forEach((track) => track.stop());
        if (screenResult.status === 'rejected') throw screenResult.reason;
        if (streamResult.status === 'rejected') throw streamResult.reason;
      }
      const screen = screenResult.value;
      const stream = streamResult.value;
      const tracks = stream.getVideoTracks();
      const settings = tracks[0]?.getSettings();
      if (tracks.length !== 1 || stream.getAudioTracks().length || (settings?.displaySurface && settings.displaySurface !== 'monitor')) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error('Choose an entire display, not a browser tab or window.');
      }
      this.captureStream = stream;
      this.captureTrack = tracks[0];
      this.screen = screen;
      this.captureTrack.contentHint = 'detail';
      this.captureTrack.onended = () => { void this.captureEnded(); };
      this.publish('preparing', 'Display selected. Preparing the recording area…');
    } catch (reason) {
      await this.releaseCapture(false);
      const message = reason instanceof DOMException && ['NotAllowedError', 'AbortError'].includes(reason.name)
        ? 'Display capture or display information permission was cancelled. Click Detach to try again.'
        : reason instanceof Error ? reason.message : 'Display capture could not start.';
      this.publish('error', message);
      throw new Error(message);
    }
  }

  armForElement(element: HTMLElement) {
    const track = this.captureTrack;
    if (!track || track.readyState !== 'live' || !this.screen) throw new Error('Choose a display before arranging Slides.');
    const settings = track.getSettings();
    const width = settings.width;
    const height = settings.height;
    if (!width || !height) throw new Error('Chrome did not report the captured display size.');
    this.crop = calculateCaptureCrop(element.getBoundingClientRect(), {
      screenX: window.screenX,
      screenY: window.screenY,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    }, this.screen, width, height);
    this.publish('armed', 'Ready. Press Ctrl+Shift+Enter to start recording.');
  }

  toggleRecording() {
    return this.serialize(async () => {
      if (this.snapshot.phase === 'armed') await this.startRecording();
      else if (this.snapshot.phase === 'recording' || this.snapshot.phase === 'paused') await this.stopRecording();
    });
  }

  togglePause() {
    return this.serialize(async () => {
      if (this.snapshot.phase === 'recording' && this.session) {
        this.session.source.pause();
        this.publish('paused', 'Recording paused. Press Ctrl+Shift+Space to resume.');
      } else if (this.snapshot.phase === 'paused' && this.session) {
        this.session.source.resume();
        this.publish('recording', 'Recording. Press Ctrl+Shift+Enter to stop.');
      }
    });
  }

  pauseForFocusLoss() {
    return this.serialize(async () => {
      if (this.snapshot.phase === 'recording' && this.session) {
        this.session.source.pause();
        this.publish('paused', 'Recording paused because Slides lost focus. Press Ctrl+Shift+Space from any web tab to resume.');
      }
    });
  }

  finishAndRelease() {
    return this.serialize(async () => {
      if (this.session) await this.stopRecording();
      await this.releaseCapture(false);
      this.publish('idle', 'Detach Slides to prepare another recording.');
    });
  }

  private serialize(work: () => Promise<void>) {
    this.operation = this.operation.catch(() => undefined).then(work).catch((reason) => {
      this.publish('error', reason instanceof Error ? reason.message : 'The recording action failed.');
    });
    return this.operation;
  }

  private async startRecording() {
    if (!this.captureTrack || this.captureTrack.readyState !== 'live' || !this.crop) throw new Error('Display capture is not ready. Detach Slides again.');
    const root = await navigator.storage.getDirectory();
    if (this.downloadUrl) URL.revokeObjectURL(this.downloadUrl);
    this.downloadUrl = null; // Old MP4 remains retained in OPFS.
    const fileName = timestampName();
    await createRecordingEntry(fileName, { root });
    const fileHandle = await root.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    const track = this.captureTrack.clone();
    const crop = { ...this.crop };
    const source = new MediaStreamVideoTrackSource(track as MediaStreamVideoTrack, {
      codec: 'avc',
      fullCodecString: 'avc1.4D4028',
      bitrate: 8_000_000,
      keyFrameInterval: 2,
      hardwareAcceleration: 'prefer-hardware',
      transform: { crop, width: 1920, height: 1080, fit: 'fill', frameRate: 30 },
    }, { frameRate: 30, timestampBase: 'zero' });
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(writable as unknown as WritableStream, { chunked: true, chunkSize: 4 * 1024 * 1024 }),
    });
    output.addVideoTrack(source, { name: 'Slides and camera' });
    this.session = { output, source, track, fileHandle, fileName };
    void source.errorPromise.catch((reason) => { void this.failSession(reason); });
    try {
      await output.start();
      this.publish('recording', 'Recording. Press Ctrl+Shift+Enter to stop.', fileName);
    } catch (reason) {
      this.session = null;
      track.stop();
      await output.cancel().catch(() => undefined);
      await markRecordingInterrupted(session.fileName).catch(() => undefined);
      throw reason;
    }
  }

  private async stopRecording() {
    const session = this.session;
    if (!session) return;
    this.publish('finalizing', 'Finalizing the MP4…', session.fileName);
    this.session = null;
    try {
      await session.output.finalize();
      session.track.stop();
      const file = await session.fileHandle.getFile();
      await markRecordingReady(session.fileName, { root: await navigator.storage.getDirectory() });
      this.downloadUrl = URL.createObjectURL(file);
      this.publish('armed', 'Recording saved. Press Ctrl+Shift+Enter to start a new file.', session.fileName);
      const link = document.createElement('a');
      link.href = this.downloadUrl;
      link.download = session.fileName;
      link.click();
    } catch (reason) {
      session.track.stop();
      await session.output.cancel().catch(() => undefined);
      await markRecordingInterrupted(session.fileName).catch(() => undefined);
      throw reason;
    }
  }

  private async failSession(reason: unknown) {
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.track.stop();
    await session.output.cancel().catch(() => undefined);
    await markRecordingInterrupted(session.fileName).catch(() => undefined);
    this.publish('error', `Recording stopped: ${reason instanceof Error ? reason.message : 'the encoder failed.'}`);
  }

  private async captureEnded() {
    if (this.session) await this.serialize(() => this.stopRecording());
    await this.releaseCapture(true);
    this.publish('error', 'Display sharing ended. The current recording was finalized; detach Slides to record again.');
  }

  private async releaseCapture(alreadyEnded: boolean) {
    if (this.captureTrack) this.captureTrack.onended = null;
    if (!alreadyEnded) this.captureStream?.getTracks().forEach((track) => track.stop());
    this.captureTrack = null;
    this.captureStream = null;
    this.screen = null;
    this.crop = null;
  }
}
