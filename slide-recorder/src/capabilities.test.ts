import { describe, expect, it, vi } from 'vitest';
import { inspectCapabilities } from './capabilities';
import type { CapabilityAdapter } from './capabilities';

function adapter(overrides: Partial<CapabilityAdapter> = {}): CapabilityAdapter {
  const encoder = { configure: vi.fn(), close: vi.fn() };
  const VideoEncoder = Object.assign(vi.fn(), { isConfigSupported: vi.fn(async (config) => ({ supported: config.codec === 'avc1.4D4028', config })) });
  return {
    window: { isSecureContext: true, navigator: { userAgent: 'Test Chrome', platform: 'Win32' }, MediaStreamTrackProcessor: undefined, ReadableStream, MessageChannel, VideoEncoder, showSaveFilePicker: vi.fn() },
    navigator: { mediaDevices: { getUserMedia: vi.fn(), getDisplayMedia: vi.fn() }, storage: { getDirectory: vi.fn(), estimate: vi.fn(async () => ({ quota: 1, usage: 0 })) } },
    workerProbe: vi.fn(async () => ({ processor: true, offscreenCanvas: true })),
    documentStreamTransfer: vi.fn(async () => true),
    makeEncoder: vi.fn(() => encoder), ...overrides,
  };
}

describe('capability inspection', () => {
  it('confirms worker frame support and required H.264 profile, then closes probe encoder', async () => {
    const env = adapter(); const report = await inspectCapabilities(env);
    expect(report.supported).toBe(true);
    expect(report.codec?.codec).toBe('avc1.4D4028');
    expect(report.workerPath).toBe('worker');
    expect(env.makeEncoder).toHaveBeenCalledTimes(1);
    expect((env.makeEncoder as ReturnType<typeof vi.fn>).mock.results[0]?.value.close).toHaveBeenCalledOnce();
    expect(env.navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(env.navigator.mediaDevices.getDisplayMedia).not.toHaveBeenCalled();
    expect(env.window.showSaveFilePicker).not.toHaveBeenCalled();
  });

  it.each([
    ['insecure context', { window: { isSecureContext: false, navigator: {}, MediaStreamTrackProcessor: undefined } }, 'Use HTTPS or localhost'],
    ['missing frame path', { workerProbe: async () => ({ processor: false, offscreenCanvas: false }) }, 'MediaStreamTrackProcessor'],
    ['missing storage', { navigator: { mediaDevices: { getUserMedia: vi.fn(), getDisplayMedia: vi.fn() }, storage: {} } }, 'Origin Private File System'],
    ['worker failure', { workerProbe: async () => { throw new Error('worker load failed'); } }, 'worker'],
  ] as const)('blocks Start for %s with a specific reason', async (_label, override, reason) => {
    const report = await inspectCapabilities(adapter(override as Partial<CapabilityAdapter>));
    expect(report.supported).toBe(false);
    expect(report.notes.length).toBeGreaterThan(0);
    expect(JSON.stringify(report)).toContain(reason);
  });

  it('tries constrained baseline when main profile is rejected and marks storage estimate rejection', async () => {
    const env = adapter();
    (env.window.VideoEncoder.isConfigSupported as ReturnType<typeof vi.fn>).mockImplementation(async (config: {codec:string}) => ({ supported: config.codec === 'avc1.42E028', config }));
    env.navigator.storage.estimate = vi.fn(async () => { throw new Error('denied'); });
    const report = await inspectCapabilities(env);
    expect(report.codec?.codec).toBe('avc1.42E028');
    expect(report.storageEstimate.available).toBe(false);
    expect((env.window.VideoEncoder.isConfigSupported as ReturnType<typeof vi.fn>).mock.calls.map(([c]) => c.codec)).toEqual(['avc1.4D4028', 'avc1.42E028']);
  });
});
