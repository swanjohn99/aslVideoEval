export type SourceKind = 'camera' | 'slides';
export type SourceStatus = 'idle' | 'requesting' | 'preview' | 'ready' | 'muted' | 'ended' | 'error';
export type SourceSnapshot = { kind: SourceKind; status: SourceStatus; stream: MediaStream | null; settings: MediaTrackSettings | null; message: string };

const stopStream = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export class SourceOwner {
  private generation = 0;
  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private snapshot: SourceSnapshot;
  constructor(readonly kind: SourceKind, private readonly publish: (state: SourceSnapshot) => void) {
    this.snapshot = { kind, status: 'idle', stream: null, settings: null, message: '' };
  }
  get current() { return this.snapshot; }
  private emit(status: SourceStatus, message = '') {
    this.snapshot = { kind: this.kind, status, stream: this.stream, settings: this.track?.getSettings() ?? null, message };
    this.publish(this.snapshot);
  }
  stop() {
    this.generation++;
    if (this.track) { this.track.onended = null; this.track.onmute = null; this.track.onunmute = null; }
    if (this.stream) stopStream(this.stream);
    this.stream = null; this.track = null;
    this.emit('idle');
  }
  async acquire() {
    this.stop();
    const attempt = this.generation;
    this.emit('requesting');
    let candidate: MediaStream;
    try {
      candidate = this.kind === 'camera'
        ? await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false })
        : await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude' } as DisplayMediaStreamOptions);
    } catch (error) {
      if (attempt !== this.generation) return;
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') this.emit('idle', `${this.kind === 'slides' ? 'Tab selection' : 'Camera permission'} was cancelled or denied. Try again when ready.`);
      else if (name === 'NotFoundError') this.emit('error', 'No camera was found. Connect one and try again.');
      else this.emit('error', `Could not start ${this.kind}. ${error instanceof Error ? error.message : 'Try again.'}`);
      return;
    }
    if (attempt !== this.generation) { stopStream(candidate); return; }
    const video = candidate.getVideoTracks();
    if (video.length !== 1 || candidate.getAudioTracks().length ||
        (this.kind === 'slides' && video[0].getSettings().displaySurface !== 'browser')) {
      stopStream(candidate);
      this.emit('error', this.kind === 'slides' ? 'Choose a Chrome tab, not a screen or window. Audio and unknown sharing scopes are rejected.' : 'A video-only camera is required.');
      return;
    }
    this.stream = candidate; this.track = video[0];
    this.track.onended = () => { if (attempt === this.generation) { this.stop(); this.emit('ended', `${this.kind} sharing ended. Choose it again.`); } };
    this.track.onmute = () => { if (attempt === this.generation) this.emit('muted', `${this.kind} is temporarily muted.`); };
    this.track.onunmute = () => { if (attempt === this.generation) this.emit(this.kind === 'slides' && this.snapshot.status !== 'ready' ? 'preview' : 'ready'); };
    this.emit(this.kind === 'slides' ? 'preview' : 'ready');
  }
  confirm() { if (this.kind === 'slides' && this.track?.readyState === 'live' && this.snapshot.status === 'preview') this.emit('ready'); }
  cloneTrack() { if (this.snapshot.status !== 'ready' || !this.track || this.track.readyState !== 'live') throw new Error(`${this.kind} is not ready.`); return this.track.clone(); }
}
