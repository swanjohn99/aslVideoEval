import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const media = vi.hoisted(() => ({
  sources: [] as Array<{ add: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; canvas: HTMLCanvasElement; config: { transform: { width: number; height: number } } }>,
  outputs: [] as Array<{ start: ReturnType<typeof vi.fn>; finalize: ReturnType<typeof vi.fn> }>,
}));
let tabTrack: { readyState: string; kind: string; onended: (() => void) | null; stop: ReturnType<typeof vi.fn>; getSettings: () => object };

vi.mock('mediabunny', () => ({
  CanvasSource: class {
    add = vi.fn().mockResolvedValue(undefined);
    close = vi.fn();
    canvas: HTMLCanvasElement;
    config: { transform: { width: number; height: number } };
    constructor(canvas: HTMLCanvasElement, config: { transform: { width: number; height: number } }) {
      this.canvas = canvas;
      this.config = config;
      media.sources.push(this);
    }
  },
  Mp4OutputFormat: class {},
  StreamTarget: class {},
  Output: class {
    start = vi.fn().mockResolvedValue(undefined);
    finalize = vi.fn().mockResolvedValue(undefined);
    cancel = vi.fn().mockResolvedValue(undefined);
    addVideoTrack = vi.fn();
    constructor() { media.outputs.push(this); }
  },
}));

import { RecordingController } from './direct-recording';
import type { RecordingViewport } from './layout';

const viewport = (values: Partial<RecordingViewport> = {}): RecordingViewport => ({
  fullViewportWidth: 1200,
  fullViewportHeight: 595,
  captureViewportWidth: 580,
  captureViewportHeight: 595,
  ...values,
});

describe('recording controller', () => {
  beforeEach(() => {
    media.sources.length = 0;
    media.outputs.length = 0;
    tabTrack = {
      readyState: 'live', kind: 'video', onended: null, stop: vi.fn(),
      getSettings: () => ({ width: 1920, height: 1080, displaySurface: 'browser' }),
    };
    const tabStream = { getTracks: () => [tabTrack], getVideoTracks: () => [tabTrack], getAudioTracks: () => [] };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(tabStream),
      getDisplayMedia: vi.fn().mockResolvedValue(tabStream),
    } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4);
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1920);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1080);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    const fileHandle = { createWritable: vi.fn().mockResolvedValue({ write: vi.fn(), close: vi.fn(), abort: vi.fn() }), getFile: vi.fn().mockResolvedValue(new Blob(['mp4'])) };
    // Separate the actual MP4 handle from the persistent OPFS catalog handle.
    // The fake manifest must survive writes even when this test uses fake timers.
    let catalog: string | null = null;
    const catalogHandle = {
      getFile: vi.fn(async () => ({ size: catalog?.length || 0, text: async () => catalog || '' })),
      createWritable: vi.fn(async () => {
        let pending = '';
        return {
          write: vi.fn(async (text: string) => { pending = text; }),
          close: vi.fn(async () => { catalog = pending; }),
          abort: vi.fn(async () => {}),
        };
      }),
    };
    const root = {
      getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
        if (name !== '.clipresponse-recordings.json') return fileHandle;
        if (catalog === null && !options?.create) throw new DOMException('Not found', 'NotFoundError');
        return catalogHandle;
      }),
      removeEntry: vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: vi.fn().mockResolvedValue(root) } });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:recording') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  afterEach(() => { vi.useRealTimers(); });

  it('keeps timestamps monotonic while pausing, resuming, and auto-pausing on focus loss', async () => {
    vi.useFakeTimers();
    const controller = new RecordingController();
    await controller.prepareTabCapture('tab-stream-id', viewport());
    expect(controller.current.phase).toBe('armed');
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({
      audio: false,
      video: expect.objectContaining({ mandatory: expect.objectContaining({
        chromeMediaSource: 'tab', chromeMediaSourceId: 'tab-stream-id',
        minWidth: 1872, maxWidth: 1872, minHeight: 1920, maxHeight: 1920,
      }) }),
    }));

    await controller.execute('START', viewport());
    expect(controller.current.phase).toBe('recording');
    expect(media.outputs).toHaveLength(1);
    expect(media.outputs[0].start).toHaveBeenCalledOnce();
    expect(media.sources[0].add).toHaveBeenNthCalledWith(1, 0, 1 / 30);
    expect(media.sources[0].config.transform).toMatchObject({ width: 1920, height: 952 });
    expect(media.sources[0].canvas).toMatchObject({ width: 1920, height: 952 });
    await vi.advanceTimersByTimeAsync(100);
    const callsBeforePause = media.sources[0].add.mock.calls.map(([timestamp]) => timestamp as number);

    await controller.pauseForFocusLoss();
    expect(controller.current.phase).toBe('paused');
    await vi.advanceTimersByTimeAsync(1000);
    expect(media.sources[0].add).toHaveBeenCalledTimes(callsBeforePause.length);

    await controller.togglePause();
    expect(controller.current.phase).toBe('recording');
    await vi.advanceTimersByTimeAsync(100);
    const timestamps = media.sources[0].add.mock.calls.map(([timestamp]) => timestamp as number);
    expect(timestamps.length).toBeGreaterThan(callsBeforePause.length);
    expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
    expect(new Set(timestamps).size).toBe(timestamps.length);

    controller.setLayout('75');
    controller.setRecordingViewport(viewport({ captureViewportWidth: 880 }));
    await vi.advanceTimersByTimeAsync(100);
    controller.setLayout('100');
    controller.setRecordingViewport(viewport({ captureViewportWidth: 1200 }));
    await vi.advanceTimersByTimeAsync(100);
    controller.setLayout('65');
    controller.setRecordingViewport(viewport({ captureViewportWidth: 760 }));
    await controller.execute('STOP');
    expect(controller.current.phase).toBe('armed');
    expect(media.outputs[0].finalize).toHaveBeenCalledOnce();
    expect(media.sources[0].close).toHaveBeenCalledOnce();
    expect(controller.current.downloadUrl).toBe('blob:recording');
    expect(media.outputs).toHaveLength(1);
  });

  it('surfaces tab-capture acquisition failures', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockRejectedValue(new Error('stream id expired')) } });
    const controller = new RecordingController();
    await controller.prepareTabCapture('expired-id', viewport());
    expect(controller.current.phase).toBe('error');
    expect(controller.current.message).toMatch(/stream id expired/);
  });

  it('accepts a picker-selected browser tab and reuses it for later recordings', async () => {
    const controller = new RecordingController();
    await controller.prepareBrowserCapture(Promise.resolve(viewport()));
    expect(controller.current.phase).toBe('armed');
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledOnce();
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
      audio: false,
      selfBrowserSurface: 'exclude',
      video: expect.objectContaining({ displaySurface: 'browser' }),
    }));
    expect(tabTrack.getSettings()).toMatchObject({ displaySurface: 'browser' });

    await controller.execute('START');
    await controller.execute('STOP');
    await controller.execute('START', viewport());
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledOnce();
    expect(media.outputs).toHaveLength(2);
    await controller.execute('STOP');
  });

  it('rejects non-tab picker selections and releases the selected stream', async () => {
    const monitorTrack = {
      readyState: 'live', kind: 'video', onended: null, stop: vi.fn(),
      getSettings: () => ({ width: 1920, height: 1080, displaySurface: 'monitor' }),
    };
    const monitorStream = { getTracks: () => [monitorTrack], getVideoTracks: () => [monitorTrack], getAudioTracks: () => [] };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn(), getDisplayMedia: vi.fn().mockResolvedValue(monitorStream),
    } });
    const controller = new RecordingController();
    await controller.prepareBrowserCapture(Promise.resolve(viewport()));
    expect(controller.current.phase).toBe('error');
    expect(controller.current.message).toMatch(/Chrome tab/i);
    expect(monitorTrack.stop).toHaveBeenCalledOnce();
  });

  it('explains why recording cannot start before tab capture is armed', async () => {
    const controller = new RecordingController();
    await controller.toggleRecording();
    expect(controller.current.phase).toBe('error');
    expect(controller.current.message).toMatch(/Enable the camera/i);
  });

  it('finalizes an active recording when the captured tab ends', async () => {
    const controller = new RecordingController();
    await controller.prepareTabCapture('tab-stream-id', viewport());
    await controller.execute('START', viewport());
    tabTrack.onended?.();
    await vi.waitFor(() => expect(controller.current.phase).toBe('error'));
    expect(media.outputs[0].finalize).toHaveBeenCalledOnce();
    expect(controller.current.message).toMatch(/Page sharing ended/);
  });

  it('rejects invalid page dimensions and recalculates the dynamic height for each new recording', async () => {
    const controller = new RecordingController();
    await controller.prepareTabCapture('tab-stream-id', viewport({ fullViewportWidth: Number.NaN }));
    expect(controller.current.phase).toBe('error');
    expect(controller.current.message).toMatch(/valid page viewport/i);

    await controller.prepareTabCapture('tab-stream-id', viewport({
      fullViewportWidth: 1600, fullViewportHeight: 900,
      captureViewportWidth: 780, captureViewportHeight: 900,
    }));
    await controller.execute('START', viewport({
      fullViewportWidth: 1600, fullViewportHeight: 900,
      captureViewportWidth: 780, captureViewportHeight: 900,
    }));
    expect(media.sources.at(-1)?.config.transform).toMatchObject({ width: 1920, height: 1080 });
    await controller.execute('STOP');
    await controller.execute('START', viewport());
    expect(media.sources.at(-1)?.config.transform).toMatchObject({ width: 1920, height: 952 });
    await controller.execute('STOP');
  });
});
