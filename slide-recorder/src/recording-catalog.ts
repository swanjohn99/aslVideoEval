// Durable OPFS catalog for the standalone local-only recorder.
// MP4 files are never deleted implicitly, even when superseded or interrupted.
export type SavedRecording = {
  id: string;
  filename: string;
  status: 'recording' | 'ready' | 'interrupted' | 'recovered';
  createdAt: string;
  completedAt?: string;
  size?: number;
};
type Catalog = { schema_version: 1; recordings: SavedRecording[] };
type Options = { root?: FileSystemDirectoryHandle };

const CATALOG_FILE = '.clipresponse-recordings.json';
const isRecorderFile = (name: string) => name.startsWith('slide-camera-') && name.endsWith('.mp4');
let serial: Promise<unknown> = Promise.resolve();
const directory = (options: Options) => options.root ? Promise.resolve(options.root) : navigator.storage.getDirectory();
const fresh = (): Catalog => ({ schema_version: 1, recordings: [] });

async function read(root: FileSystemDirectoryHandle): Promise<Catalog> {
  try {
    const file = await (await root.getFileHandle(CATALOG_FILE)).getFile();
    const parsed: unknown = JSON.parse(await file.text());
    if (typeof parsed === 'object' && parsed !== null && 'recordings' in parsed &&
        Array.isArray(parsed.recordings)) {
      return { schema_version: 1, recordings: parsed.recordings.filter(
        (entry: unknown): entry is SavedRecording => typeof entry === 'object' && entry !== null &&
        'filename' in entry && typeof entry.filename === 'string' && isRecorderFile(entry.filename),
      ) };
    }
  } catch (error) {
    if (error instanceof DOMException && error.name !== 'NotFoundError') {
      // A corrupt manifest is still recoverable by scanning the OPFS files.
      console.warn('Recorder catalog will be recovered from local files:', error.message);
    }
  }
  return fresh();
}

async function write(root: FileSystemDirectoryHandle, catalog: Catalog) {
  const handle = await root.getFileHandle(CATALOG_FILE, { create: true });
  const stream = await handle.createWritable();
  try {
    await stream.write(JSON.stringify(catalog));
    await stream.close(); // OPFS swaps the file contents on close
  } catch (error) {
    await stream.abort().catch(() => undefined);
    throw error;
  }
}

function mutate<T>(root: FileSystemDirectoryHandle, action: (catalog: Catalog) => Promise<T> | T): Promise<T> {
  // Serialize writes within one tab and use the Web Locks API across tabs.
  const work = async () => {
    const edit = async () => {
      const catalog = await read(root);
      const result = await action(catalog);
      await write(root, catalog);
      return result;
    };
    return navigator.locks?.request ? navigator.locks.request('clipresponse-recorder-catalog', edit) : edit();
  };
  const next = serial.catch(() => undefined).then(work);
  serial = next;
  return next;
}

export async function createRecordingEntry(filename: string, options: Options = {}): Promise<SavedRecording> {
  if (!isRecorderFile(filename)) throw new Error('Invalid standalone recorder MP4 filename.');
  const root = await directory(options);
  return mutate(root, catalog => {
    const existing = catalog.recordings.find(item => item.filename === filename);
    if (existing) return existing;
    const entry: SavedRecording = { id: filename, filename, status: 'recording', createdAt: new Date().toISOString() };
    catalog.recordings.push(entry);
    return entry;
  });
}

export async function markRecordingReady(id: string, options: Options = {}): Promise<SavedRecording> {
  const root = await directory(options);
  const file = await (await root.getFileHandle(id)).getFile();
  if (!file.size) throw new Error('Cannot mark an empty MP4 as ready.');
  return mutate(root, catalog => {
    const entry = catalog.recordings.find(item => item.id === id);
    if (!entry) throw new Error('Recording is not present in the local catalog.');
    entry.status = 'ready'; entry.size = file.size; entry.completedAt = new Date().toISOString();
    return entry;
  });
}

export async function markRecordingInterrupted(id: string, options: Options = {}) {
  const root = await directory(options);
  return mutate(root, catalog => {
    const entry = catalog.recordings.find(item => item.id === id);
    if (entry?.status === 'recording') entry.status = 'interrupted';
    return entry || null;
  });
}

async function scan(root: FileSystemDirectoryHandle, catalog: Catalog, reconcile: boolean) {
  // The OPFS directory is the recovery authority when a manifest update was
  // interrupted after the MP4 had already been finalized.
  const files = new Set<string>();
  // TS DOM declarations omit the Chrome File System Access async iterator.
  const iterable = (root as unknown as { values?: () => AsyncIterable<{ kind: string; name: string }> }).values;
  if (iterable) {
    for await (const handle of iterable.call(root)) {
      if (handle.kind === 'file' && isRecorderFile(handle.name)) files.add(handle.name);
    }
  }
  for (const name of files) {
    if (catalog.recordings.some(entry => entry.filename === name)) continue;
    const size = (await (await root.getFileHandle(name)).getFile()).size;
    catalog.recordings.push({
      id: name, filename: name, status: 'recovered', createdAt: new Date().toISOString(), size,
    });
  }
  if (reconcile) {
    for (const entry of catalog.recordings) if (entry.status === 'recording') entry.status = 'interrupted';
  }
  return catalog.recordings.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function reconcileInterruptedRecordings(options: Options = {}): Promise<SavedRecording[]> {
  const root = await directory(options);
  return mutate(root, catalog => scan(root, catalog, true));
}

export async function listSavedRecordings(options: Options = {}): Promise<SavedRecording[]> {
  const root = await directory(options);
  // Adding recovered, unindexed files is safe; do not change live recording states.
  return mutate(root, catalog => scan(root, catalog, false));
}

export async function downloadSavedRecording(id: string, options: Options = {}): Promise<File> {
  const root = await directory(options);
  const records = await listSavedRecordings({ root });
  const entry = records.find(item => item.id === id);
  if (!entry) throw new Error('Saved recording was not found.');
  const file = await (await root.getFileHandle(entry.filename)).getFile();
  if (!file.size) throw new Error('Saved recording contains no bytes.');
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url; link.download = entry.filename; link.click();
  // A short deferral allows Chrome to start the save before releasing the URL.
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return file;
}

export async function removeSavedRecording(id: string, options: Options = {}): Promise<boolean> {
  const root = await directory(options);
  return mutate(root, async catalog => {
    const index = catalog.recordings.findIndex(item => item.id === id);
    if (index < 0) return false;
    await root.removeEntry(catalog.recordings[index].filename);
    catalog.recordings.splice(index, 1);
    return true;
  });
}
