export type Feature = { available: boolean; reason: string };
export type CodecChoice = { codec: 'avc1.4D4028' | 'avc1.42E028'; width: 1920; height: 1080; framerate: 30; bitrate: 8_000_000 };
export type CapabilityReport = {
  supported: boolean; environment: string; secureContext: Feature; camera: Feature; tabCapture: Feature;
  frameBridge: Feature; offscreenCanvas: Feature; h264: Feature; codec: CodecChoice | null;
  opfs: Feature; storageEstimate: Feature; savePicker: Feature; workerPath: 'worker' | 'document-stream' | null;
  notes: string[];
};
type Scope = Record<string, any>;
export type CapabilityAdapter = {
  window: Scope; navigator: Scope; workerProbe: () => Promise<{ processor: boolean; offscreenCanvas: boolean }>;
  documentStreamTransfer: () => Promise<boolean>;
  makeEncoder: (init: { output: () => void; error: (error: Error) => void }) => any;
};

export const defaultAdapter = (): CapabilityAdapter => ({
  window: globalThis as unknown as Scope,
  navigator: globalThis.navigator as unknown as Scope,
  workerProbe: () => new Promise((resolve, reject) => {
    const source = `postMessage({processor: typeof self.MediaStreamTrackProcessor === 'function', offscreenCanvas: typeof self.OffscreenCanvas === 'function'})`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    let worker: Worker;
    try { worker = new Worker(url); } catch (error) { URL.revokeObjectURL(url); reject(error); return; }
    const timer = setTimeout(() => { worker.terminate(); URL.revokeObjectURL(url); reject(new Error('Worker probe timed out.')); }, 3000);
    worker.onmessage = (event: MessageEvent) => { clearTimeout(timer); worker.terminate(); URL.revokeObjectURL(url); resolve(event.data); };
    worker.onerror = () => { clearTimeout(timer); worker.terminate(); URL.revokeObjectURL(url); reject(new Error('A temporary worker could not run.')); };
  }),
  documentStreamTransfer: () => new Promise((resolve) => {
    if (typeof MessageChannel !== 'function' || typeof ReadableStream !== 'function') { resolve(false); return; }
    const channel = new MessageChannel();
    const stream = new ReadableStream({ start(controller) { controller.close(); } });
    channel.port1.onmessage = async (event) => { try { await event.data.cancel(); } catch { /* probe stream already closed */ } channel.port1.close(); channel.port2.close(); resolve(true); };
    try { channel.port2.postMessage(stream, [stream as unknown as Transferable]); }
    catch { channel.port1.close(); channel.port2.close(); resolve(false); }
  }),
  makeEncoder: (init) => new (globalThis as any).VideoEncoder(init),
});

const feature = (available: boolean, reason: string): Feature => ({ available, reason });
const secureReason = 'Use HTTPS or localhost to enable browser capture APIs.';

export async function inspectCapabilities(adapter: CapabilityAdapter = defaultAdapter()): Promise<CapabilityReport> {
  const { window: win, navigator: nav } = adapter;
  const secure = win.isSecureContext === true;
  const report: CapabilityReport = {
    supported: false, environment: `${win.navigator?.userAgent ?? 'Unknown browser'}${win.navigator?.platform ? ` · ${win.navigator.platform}` : ''}`,
    secureContext: feature(secure, secure ? 'Secure context is available.' : secureReason),
    camera: feature(secure && typeof nav.mediaDevices?.getUserMedia === 'function', secure ? 'Camera access is requested only when you choose Enable camera.' : secureReason),
    tabCapture: feature(secure && typeof nav.mediaDevices?.getDisplayMedia === 'function', secure ? 'Tab sharing is unavailable in this browser context.' : secureReason),
    frameBridge: feature(false, 'No supported frame-processing path was confirmed.'),
    offscreenCanvas: feature(false, 'OffscreenCanvas is unavailable in a worker.'),
    h264: feature(false, 'This browser cannot configure the required 1080p/30 H.264 profile.'), codec: null, workerPath: null,
    opfs: feature(typeof nav.storage?.getDirectory === 'function', 'Origin Private File System is unavailable; use current desktop Chrome over HTTPS or localhost.'),
    storageEstimate: feature(typeof nav.storage?.estimate === 'function', 'Storage estimates are unavailable; recording cannot safely preflight local space.'),
    savePicker: feature(secure && typeof win.showSaveFilePicker === 'function', secure ? 'Use current desktop Chrome to save through its file picker.' : secureReason),
    notes: ['Camera and tab permissions are not requested or verified by this inspection.', 'Storage persistence and quota sufficiency are not guaranteed by API availability.', 'API support does not establish sustained recording performance.'],
  };
  let worker: { processor: boolean; offscreenCanvas: boolean } | null = null;
  try { worker = await adapter.workerProbe(); } catch { /* inspected below as unavailable */ }
  report.offscreenCanvas = feature(worker?.offscreenCanvas === true, worker?.offscreenCanvas ? 'Worker OffscreenCanvas is available.' : 'A worker could not confirm OffscreenCanvas; use current desktop Chrome.');
  const docProcessor = typeof win.MediaStreamTrackProcessor === 'function';
  if (worker?.processor) { report.frameBridge = feature(true, 'MediaStreamTrackProcessor is exposed in a dedicated worker.'); report.workerPath = 'worker'; }
  else if (docProcessor && await adapter.documentStreamTransfer().catch(() => false)) { report.frameBridge = feature(true, 'Document processor and a transferred ReadableStream bridge were confirmed.'); report.workerPath = 'document-stream'; }
  else report.frameBridge = feature(false, 'MediaStreamTrackProcessor was not found in a usable worker or document stream-transfer path. Use current desktop Chrome.');
  if (typeof win.VideoEncoder === 'function') {
    for (const codec of ['avc1.4D4028', 'avc1.42E028'] as const) {
      let encoder: any;
      try {
        const config = { codec, width: 1920, height: 1080, framerate: 30, bitrate: 8_000_000, latencyMode: 'realtime' };
        const result = await win.VideoEncoder.isConfigSupported(config);
        if (!result.supported) continue;
        encoder = adapter.makeEncoder({ output: () => {}, error: () => {} });
        encoder.configure(result.config ?? config);
        report.codec = { codec, width: 1920, height: 1080, framerate: 30, bitrate: 8_000_000 };
        report.h264 = feature(true, `Required H.264 profile ${codec} configured at 1920×1080, 30 fps.`);
        break;
      } catch { /* rejection means this profile is not usable */ }
      finally { try { encoder?.close(); } catch { /* already closed */ } }
    }
  } else report.h264 = feature(false, 'WebCodecs VideoEncoder is missing; use a current desktop Chrome.');
  try { if (report.storageEstimate.available) await nav.storage.estimate(); }
  catch { report.storageEstimate = feature(false, 'Browser storage estimate was rejected; check site storage access and retry.'); }
  const mandatory = [report.secureContext, report.camera, report.tabCapture, report.frameBridge, report.offscreenCanvas, report.h264, report.opfs, report.storageEstimate, report.savePicker];
  report.supported = mandatory.every((item) => item.available);
  return report;
}
