import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  createRecordingEntry, markRecordingReady, listSavedRecordings,
  reconcileInterruptedRecordings, downloadSavedRecording, removeSavedRecording,
} from './recording-catalog';

function fixture() {
  const files = new Map<string, Blob>();
  const root = {
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!options?.create) throw new DOMException('Missing file', 'NotFoundError');
        files.set(name, new Blob());
      }
      return {
        name, kind: 'file',
        getFile: async () => {
          const file = new File([files.get(name)!], name);
          // jsdom's File omits Blob.text(), unlike Chrome's OPFS files.
          return Object.assign(file, { text: () => new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsText(file);
          }) });
        },
        createWritable: async () => {
          let next = new Blob();
          return {
            write: async (data: string | Blob) => { next = new Blob([data]); },
            close: async () => { files.set(name, next); },
            abort: async () => {},
          };
        },
      };
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) throw new DOMException('Missing file', 'NotFoundError');
    },
    async *values() {
      for (const name of files.keys()) yield { kind: 'file', name };
    },
  } as unknown as FileSystemDirectoryHandle;
  return { root, files };
}

describe('standalone OPFS recording retention', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { ...navigator, locks: undefined });
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  it('retains completed MP4s after another recording and reopening the catalog', async () => {
    const { root, files } = fixture();
    const one = 'slide-camera-first.mp4', two = 'slide-camera-second.mp4';
    await createRecordingEntry(one, { root });
    files.set(one, new Blob(['first-complete']));
    await markRecordingReady(one, { root });
    await createRecordingEntry(two, { root });
    files.set(two, new Blob(['second-complete']));
    await markRecordingReady(two, { root });
    const reopened = await listSavedRecordings({ root });
    expect(reopened.map(item => item.filename)).toContain(one);
    expect(reopened.map(item => item.filename)).toContain(two);
    expect(reopened.every(item => item.status === 'ready')).toBe(true);
    expect(files.get(one)?.size).toBe('first-complete'.length);
    expect(files.get(two)?.size).toBe('second-complete'.length);
    const file = await downloadSavedRecording(one, { root });
    expect(await file.text()).toBe('first-complete');
  });

  it('reconciles interrupted and orphaned files without deleting earlier files', async () => {
    const { root, files } = fixture();
    await createRecordingEntry('slide-camera-interrupted.mp4', { root });
    files.set('slide-camera-interrupted.mp4', new Blob(['partial']));
    files.set('slide-camera-unindexed.mp4', new Blob(['finalized']));
    const records = await reconcileInterruptedRecordings({ root });
    expect(records.find(item => item.filename === 'slide-camera-interrupted.mp4')?.status).toBe('interrupted');
    expect(records.find(item => item.filename === 'slide-camera-unindexed.mp4')?.status).toBe('recovered');
    expect(files.size).toBe(3); // both recordings and catalog JSON
  });

  it('deletes a file only after explicit removeSavedRecording', async () => {
    const { root, files } = fixture();
    await createRecordingEntry('slide-camera-keep.mp4', { root });
    files.set('slide-camera-keep.mp4', new Blob(['keep']));
    await markRecordingReady('slide-camera-keep.mp4', { root });
    expect(await removeSavedRecording('slide-camera-keep.mp4', { root })).toBe(true);
    expect(files.has('slide-camera-keep.mp4')).toBe(false);
    expect(await listSavedRecordings({ root })).toEqual([]);
  });
});
