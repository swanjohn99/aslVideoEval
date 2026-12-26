/** Shared browser media store contract; remains strict when imported from recorder TypeScript. */
export type MediaStatus = 'local' | 'downloaded' | 'synced';
export type UploadStatus = 'queued' | 'uploading' | 'failed' | 'synced' | 'discarded';
export type UploadStage = 'local_persisted' | 'manifest_preparing' | 'manifest_ready' |
  'workflow_registering' | 'workflow_registered' | 'uploading' | 'retry_wait' |
  'media_committed' | 'authentication_required' | 'terminal_failure';
export interface UploadPartDigest {
  part_number: number;
  size: number;
  sha256: string;
}
export interface UploadPartReceipt {
  number: number;
  size: number;
  sha256: string;
  etag?: string | null;
}
export interface UploadLease {
  holder: string;
  token: string;
  expiresAt?: number;
}

export interface MediaJob {
  id: string;
  key: string;
  owner: string;
  mediaId: string;
  clientRequestId: string;
  destination: Record<string, unknown>;
  status: UploadStatus;
  stage?: UploadStage;
  protocolVersion?:1|2;
  workflowGeneration?:number|null;
  manifestFrozen?:boolean;
  manifest?: ({version:1; part_size:10485760; total_size:number; sha256_parts:string[]} | {part_size:number;parts:UploadPartDigest[]}) | null;
  acknowledgedParts?: UploadPartReceipt[];
  attemptMetadata?: Record<string, unknown> | null;
  recordingSource?: string | null;
  submitIntent?: { accepted?: boolean; [key: string]: unknown } | null;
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
  blobKey: [string, string, string];
  digestAlg?: 'sha256-chunks-10m-v1';
  digest?: string;
  mime: string;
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
    attemptMetadata?: Record<string, unknown> | null; recordingSource?: string | null;
    submitIntent?: { accepted?: boolean; [key: string]: unknown } | null;
  }): Promise<{ media: LocalMedia; job?: MediaJob }>;
  replaceRecoveryRecording(assignmentId:string,blob:Blob,metadata?:Record<string,unknown>,owner?:string):Promise<LocalMedia>;
  readRecoveryRecording(assignmentId:string,owner?:string):Promise<{blob:Blob;metadata:Record<string,unknown>}|null>;
  clearRecoveryRecording(assignmentId:string,owner?:string):Promise<boolean>;
  markAttachmentSynced(id:string,owner?:string):Promise<LocalMedia>;
  markAttachmentFailed(id:string,owner:string,failure:{code:string,message:string,status?:number|null,reported?:boolean}):Promise<LocalMedia>;
  discardUnclaimedAttachment(id:string,owner:string):Promise<boolean>;
  acceptMedia(options: {mediaId:string;destination:Record<string,unknown>;target:Record<string,unknown>;
    mutation:Record<string,unknown>;owner?:string}):Promise<{mediaId:string;jobId:string;localRevision:number}>;
  saveDraft(identity:Record<string,unknown>,value:unknown):Promise<unknown>;
  readDraft(identity:Record<string,unknown>):Promise<unknown|null>;
  getDraft(target:Record<string,unknown>|string,owner?:string):Promise<unknown>;
  listDrafts(owner?:string):Promise<unknown[]>;
  stageFinalIntent(selected:Record<string,unknown>):Promise<Record<string,unknown>>;
  pinOrdinaryPayload(identity:Record<string,unknown>,requestId:string,payload:Record<string,unknown>):Promise<Record<string,unknown>>;
  markOrdinaryRejected(identity:Record<string,unknown>,requestId:string,code:string):Promise<boolean>;
  readFinalIntent(identity:Record<string,unknown>):Promise<Record<string,unknown>|null>;
  clearResetFinalIntent(identity:Record<string,unknown>,requestId:string):Promise<boolean>;
  markFinalAcknowledged(identity:Record<string,unknown>,confirmed:Record<string,unknown>):Promise<Record<string,unknown>>;
  requestDone(target:Record<string,unknown>):Promise<{requestId:string;localRevision:number;state:string;action:string}>;
  requestSubmit(target:Record<string,unknown>):Promise<{requestId:string;localRevision:number;state:string;action:string}>;
  requestPublish(target:Record<string,unknown>):Promise<{requestId:string;localRevision:number;state:string;action:string}>;
  acknowledgeAction(action:string,target:Record<string,unknown>,requestId:string,receipt:unknown):Promise<unknown>;
  getAssetAlias(assetId:string,owner?:string):Promise<unknown>;
  readBlob(id: string, owner?: string): Promise<Blob | null>;
  fingerprintMedia(id: string, owner?: string, options?: {partHashes?: string[]; lease?: UploadLease}): Promise<LocalMedia>;
  attachCachedFingerprint(options: {id:string; owner?:string; digestAlg:'sha256-chunks-10m-v1'; digest:string; size:number; mime?:string; metadata?:Record<string,unknown>}): Promise<LocalMedia|null>;
  promoteFingerprint(id: string, fingerprint: {digestAlg: 'sha256-chunks-10m-v1'; digest: string; size: number}, owner?: string, lease?: UploadLease): Promise<LocalMedia>;
  getMedia(id: string, owner?: string): Promise<LocalMedia | undefined>;
  getJob(id: string, owner?: string): Promise<MediaJob | undefined>;
  listJobs(owner?: string): Promise<MediaJob[]>;
  listMedia(owner?: string): Promise<LocalMedia[]>;
  addPin(id: string, reason: string, owner?: string): Promise<LocalMedia>;
  removePin(id: string, reason: string, owner?: string): Promise<LocalMedia>;
  updateJob(id: string, changes: Partial<MediaJob>, owner?: string, lease?: UploadLease): Promise<MediaJob>;
  completeJob(id: string, outcome: unknown, owner?: string, lease?: UploadLease): Promise<MediaJob>;
  acknowledgePart(id: string, uploadId: string, receipt: UploadPartReceipt,
    owner?: string, lease?: UploadLease): Promise<MediaJob>;
  discardJob(id: string, owner?: string): Promise<boolean>;
  acquireQueueLease(owner: string, holder: string, ttlMs?: number): Promise<boolean>;
  claimQueueLease(owner: string, holder: string, ttlMs?: number): Promise<UploadLease | null>;
  renewQueueLease(owner: string, holder: string, token: string, ttlMs?: number): Promise<boolean>;
  releaseQueueLease(owner: string, holder: string, token?: string): Promise<boolean>;
  listAssetAliases(owner?: string): Promise<Array<{assetId: string; mediaId: string; owner: string}>>;
  evictDisposableMedia(options?: {
    owner?: string; targetBytes?: number; olderThan?: number; ids?: string[] | null;
    allowCompleted?: boolean;
  }): Promise<number>;
  close(): Promise<void>;
}
export function createBrowserMediaStore(options?: {
  indexedDB?: IDBFactory; dbName?: string; accountId?: string;
  now?: () => number;
}): BrowserMediaStore;
