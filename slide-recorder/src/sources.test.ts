import { describe, expect, it, vi } from 'vitest';
import { SourceOwner } from './sources';

function fakeStream(surface?: string, audio = false) {
  const track = { readyState: 'live', stop: vi.fn(), clone: vi.fn(), getSettings: () => ({ displaySurface: surface }), onended: null, onmute: null, onunmute: null };
  const audioTrack = { stop: vi.fn() };
  return { stream: { getVideoTracks: () => [track], getAudioTracks: () => audio ? [audioTrack] : [], getTracks: () => audio ? [track, audioTrack] : [track] } as unknown as MediaStream, track };
}

describe('source ownership', () => {
  it('rejects screen sharing and stops every returned track', async () => {
    const selected = fakeStream('monitor');
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn().mockResolvedValue(selected.stream) } });
    const owner = new SourceOwner('slides', vi.fn());
    await owner.acquire();
    expect(owner.current.status).toBe('error');
    expect(selected.track.stop).toHaveBeenCalledOnce();
  });
  it('requires confirmation and rejects unexpected audio', async () => {
    const selected = fakeStream('browser');
    const getDisplayMedia = vi.fn().mockResolvedValueOnce(selected.stream).mockResolvedValueOnce(fakeStream('browser', true).stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });
    const owner = new SourceOwner('slides', vi.fn());
    await owner.acquire();
    expect(owner.current.status).toBe('preview');
    owner.confirm();
    expect(owner.current.status).toBe('ready');
    await owner.acquire();
    expect(selected.track.stop).toHaveBeenCalledOnce();
    expect(owner.current.status).toBe('error');
    expect(getDisplayMedia.mock.calls[0][0].audio).toBe(false);
  });
  it('releases late camera permission success after stop', async () => {
    let resolve!: (stream: MediaStream) => void;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockReturnValue(new Promise<MediaStream>((done) => { resolve = done; })) } });
    const owner = new SourceOwner('camera', vi.fn());
    const pending = owner.acquire();
    owner.stop();
    const late = fakeStream(); resolve(late.stream); await pending;
    expect(late.track.stop).toHaveBeenCalledOnce();
    expect(owner.current.status).toBe('idle');
  });
});
