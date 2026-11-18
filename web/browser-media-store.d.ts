/** Shared browser media store contract; remains strict when imported from recorder TypeScript. */
export type MediaStatus = 'local' | 'downloaded' | 'synced';
export type UploadStatus = 'queued' | 'uploading' | 'failed' | 'synced' | 'discarded';
export interface MediaJob {
  id: string;
  key: string;
  owner: string;
  mediaId: string;
  clientRequestId: string;
  destination: Record<string, unknown>;
  status: UploadStatus;
  workflowId?: string | null;
  uploadId?: string | null;
  partSize?: number | null;
  nextPart?: number;
  attempts?: number;
  nextAttemptAt?: number | null;
  lastError?: string | null;
  outcome?: unknown;
  createdAt: number;
  updatedAt: number;
  [extra: string]: unknown;
}
export interface LocalMedia {
  id: string;
  key: string;
  owner: string;
  blob: Blob;
  size: number;
  kind: string;
  pins: string[];
  status: MediaStatus;
  disposable: boolean;
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}
export interface BrowserMediaStore {
  open(): Promise<IDBDatabase>;
  saveLocal(options: {
    id?: string; blob: Blob; owner?: string; kind?: string;
    pins?: string[]; job?: Partial<MediaJob> & Pick<MediaJob, 'id'>;
    disposable?: boolean; metadata?: Record<string, unknown>;
  }): Promise<{ media: LocalMedia; job?: MediaJob }>;
  readBlob(id: string, owner?: string): Promise<Blob | null>;
  getMedia(id: string, owner?: string): Promise<LocalMedia | undefined>;
  getJob(id: string, owner?: string): Promise<MediaJob | undefined>;
  listJobs(owner?: string): Promise<MediaJob[]>;
  listMedia(owner?: string): Promise<LocalMedia[]>;
  addPin(id: string, reason: string, owner?: string): Promise<LocalMedia>;
  removePin(id: string, reason: string, owner?: string): Promise<LocalMedia>;
  updateJob(id: string, changes: Partial<MediaJob>, owner?: string): Promise<MediaJob>;
  completeJob(id: string, outcome: unknown, owner?: string): Promise<MediaJob>;
  discardJob(id: string, owner?: string): Promise<boolean>;
  acquireQueueLease(owner: string, holder: string, ttlMs?: number): Promise<boolean>;
  releaseQueueLease(owner: string, holder: string): Promise<boolean>;
  importLegacyPending(options?: {
    owner?: string; cacheStorage?: CacheStorage; origin?: string;
  }): Promise<number>;
  evictDisposableMedia(options?: {
    owner?: string; targetBytes?: number; olderThan?: number;
  }): Promise<number>;
  close(): Promise<void>;
}
export function createBrowserMediaStore(options?: {
  indexedDB?: IDBFactory; dbName?: string; accountId?: string;
  now?: () => number;
}): BrowserMediaStore;
