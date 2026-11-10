import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { layouts, type Layout, type RecordingViewport } from '../layout';

type WorkspaceTab = { id: number; title: string; active: boolean };
export type LayoutPosition = 1 | 2 | 3 | 4;
export type LayoutShortcut = { position: LayoutPosition; shortcut: string };
export type Arrangement = {
  status: string;
  message: string;
  slideTabId: number | null;
  recorderTabId: number | null;
};
export type LayoutUpdate = Arrangement & { recordingViewport?: RecordingViewport };
type Workspace = {
  slidesTabs: WorkspaceTab[];
  recorderTabs: WorkspaceTab[];
  arrangement: Arrangement;
  layoutShortcuts: LayoutShortcut[];
  ownsArrangement?: boolean;
  currentRecorderTabId?: number;
};
type Replies = {
  'get-workspace': Workspace;
  arrange: Arrangement;
  realign: Arrangement;
  restore: Arrangement;
  'layout-changed': LayoutUpdate;
  'recording-viewport': RecordingViewport;
  'focus-presentation': boolean;
  'recording-phase-changed': boolean;
};
type PendingRequest = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number };
export type RecorderCommandResult = { status: 'succeeded' | 'failed' | 'rejected'; operation: string; message: string; state?: string; pageCapture?: boolean };
export type RecorderGeometry = {
  left: number;
  top: number;
  width: number;
  height: number;
  innerWidth: number;
  innerHeight: number;
  outerWidth: number;
  outerHeight: number;
  slidesFraction: number;
  recordingView: boolean;
};
const channel = 'slide-camera-recorder';
const MAX_PENDING_PREPARE_REQUESTS = 16;
const isLayoutPosition = (value: unknown): value is LayoutPosition => Number.isInteger(value) && Number(value) >= 1 && Number(value) <= layouts.length;

function readRecorderGeometry(): RecorderGeometry {
  const composition = document.querySelector<HTMLElement>('[data-recorder-composition]');
  if (!composition) throw new Error('The recorder composition is not available. Refresh the recorder page and try again.');
  const rectangle = composition.getBoundingClientRect();
  return {
    left: rectangle.left,
    top: rectangle.top,
    width: rectangle.width,
    height: rectangle.height,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    slidesFraction: Number(composition.dataset.slidesFraction),
    recordingView: document.querySelector('main')?.classList.contains('recording-view') === true,
  };
}

// The recorder asks the extension to move the chosen tab and identify the
// display containing the recorder. It never inspects the target page.
export function useSlidesWindow(
  recordingView: boolean,
  layout: Layout,
  enterRecordingView: () => void,
  setRecordingView: (visible: boolean) => void,
  setLayout: (layout: Layout) => void,
  onCommand: (action: string, payload?: Record<string, unknown>) => Promise<RecorderCommandResult>,
) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const pending = useRef(new Map<string, PendingRequest>());
  const sequence = useRef(0);
  const mounted = useRef(false);
  const refreshing = useRef<Promise<void> | null>(null);
  const refreshGeneration = useRef(0);
  const pendingPrepareRequests = useRef(new Map<string, number>());
  const recordingViewRef = useRef(recordingView);
  const ownershipHydrated = useRef(false);
  recordingViewRef.current = recordingView;

  const respondToExtension = useCallback((requestId: string, response: { ok: boolean; value?: RecorderGeometry; error?: string }) => {
    const timer = pendingPrepareRequests.current.get(requestId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      pendingPrepareRequests.current.delete(requestId);
    }
    window.postMessage({ channel, direction: 'extension-response', requestId, ...response }, location.origin);
  }, []);

  useLayoutEffect(() => {
    if (!recordingView || pendingPrepareRequests.current.size === 0) return;
    try {
      const geometry = readRecorderGeometry();
      for (const requestId of [...pendingPrepareRequests.current.keys()]) respondToExtension(requestId, { ok: true, value: geometry });
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : 'Could not measure the recorder composition.';
      for (const requestId of [...pendingPrepareRequests.current.keys()]) respondToExtension(requestId, { ok: false, error });
    }
  }, [layout, recordingView, respondToExtension]);

  const request = useCallback(<Action extends keyof Replies>(action: Action, payload: Record<string, unknown> = {}) => {
    return new Promise<Replies[Action]>((resolve, reject) => {
      const requestId = `recorder-${Date.now()}-${++sequence.current}`;
      const timer = window.setTimeout(() => {
        pending.current.delete(requestId);
        reject(new Error('The extension did not respond. Load or reload Slides Camera Arranger in chrome://extensions, then refresh the recorder page.'));
      }, action === 'get-workspace' ? 2500 : 15000);
      pending.current.set(requestId, { resolve: (value) => resolve(value as Replies[Action]), reject, timer });
      window.postMessage({ channel, direction: 'request', requestId, action, payload }, location.origin);
    });
  }, []);

  const refresh = useCallback(() => {
    if (refreshing.current) return refreshing.current;
    const generation = ++refreshGeneration.current;
    const work = request('get-workspace').then((result) => {
      if (!mounted.current || generation !== refreshGeneration.current) return;
      setWorkspace(result);
      if (!ownershipHydrated.current) {
        ownershipHydrated.current = true;
        if (result.ownsArrangement) enterRecordingView();
      }
    }).catch((reason: unknown) => {
      if (!mounted.current || generation !== refreshGeneration.current) return;
      console.error('Could not refresh extension arrangement state.', reason);
    }).finally(() => { if (generation === refreshGeneration.current) refreshing.current = null; });
    refreshing.current = work;
    return work;
  }, [enterRecordingView, request]);

  useEffect(() => {
    mounted.current = true;
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== channel) return;
      const data = event.data;
      if (data.direction === 'extension-request' && typeof data.requestId === 'string') {
        if (data.action === 'get-geometry') {
          try { respondToExtension(data.requestId, { ok: true, value: readRecorderGeometry() }); }
          catch (reason) { respondToExtension(data.requestId, { ok: false, error: reason instanceof Error ? reason.message : 'Could not measure the recorder composition.' }); }
        } else if (data.action === 'prepare-view') {
          const geometry = document.querySelector<HTMLElement>('[data-recorder-composition]');
          const alreadyPrepared = document.querySelector('main')?.classList.contains('recording-view') === true && geometry?.dataset.slidesFraction === '0.5';
          if (alreadyPrepared) {
            try { respondToExtension(data.requestId, { ok: true, value: readRecorderGeometry() }); }
            catch (reason) { respondToExtension(data.requestId, { ok: false, error: reason instanceof Error ? reason.message : 'Could not measure the recorder composition.' }); }
          } else if (pendingPrepareRequests.current.has(data.requestId)) {
            respondToExtension(data.requestId, { ok: false, error: 'A prepare-view request with this ID is already pending.' });
          } else if (pendingPrepareRequests.current.size >= MAX_PENDING_PREPARE_REQUESTS) {
            respondToExtension(data.requestId, { ok: false, error: 'Too many recorder view requests are pending. Refresh the website and extension.' });
          } else {
            const timer = window.setTimeout(() => {
              respondToExtension(data.requestId, { ok: false, error: 'The recorder camera view did not finish preparing. Refresh the website and extension.' });
            }, 5000);
            pendingPrepareRequests.current.set(data.requestId, timer);
            enterRecordingView();
          }
        }
      } else if (data.direction === 'response' && typeof data.requestId === 'string') {
        const item = pending.current.get(data.requestId);
        if (!item) return;
        pending.current.delete(data.requestId);
        window.clearTimeout(item.timer);
        if (data.ok) item.resolve(data.value);
        else item.reject(new Error(data.error || 'The extension request failed.'));
      } else if (data.direction === 'command') {
        if (typeof data.commandId === 'string') {
          void (async () => {
            let result: RecorderCommandResult;
            if (data.action === 'show-recording-view') {
              enterRecordingView();
              result = { status: 'succeeded', operation: data.action, message: 'Camera view opened.' };
            } else if (data.action === 'SELECT_LAYOUT') {
              if (!recordingViewRef.current || !isLayoutPosition(data.payload?.position)) {
                result = { status: 'rejected', operation: 'SELECT_LAYOUT', message: 'Layout keys are available only in camera view.' };
              } else {
                setLayout(layouts[data.payload.position - 1].value);
                result = { status: 'succeeded', operation: 'SELECT_LAYOUT', message: `Layout ${data.payload.position} selected.` };
              }
            } else {
              if (data.action === 'exit-recording-view') setRecordingView(false);
              try { result = await onCommand(data.action, data.payload); }
              catch (reason) {
                result = { status: 'failed', operation: data.action, message: reason instanceof Error ? reason.message : 'The recorder command failed.' };
              }
            }
            window.postMessage({ channel, direction: 'command-response', commandId: data.commandId, ...result }, location.origin);
          })();
          return;
        }
        if (data.action === 'show-recording-view') enterRecordingView();
        if (data.action === 'exit-recording-view') setRecordingView(false);
        if (recordingViewRef.current && data.action === 'select-layout' && isLayoutPosition(data.payload?.position)) {
          setLayout(layouts[data.payload.position - 1].value);
        }
        if (typeof data.action === 'string') onCommand(data.action, data.payload);
      } else if (data.direction === 'state') {
        void refresh();
      }
    };
    const onFocus = () => { void refresh(); };
    window.addEventListener('message', receive);
    window.addEventListener('focus', onFocus);
    void refresh();
    const requests = pending.current;
    return () => {
      mounted.current = false;
      refreshGeneration.current++;
      window.removeEventListener('message', receive);
      window.removeEventListener('focus', onFocus);
      for (const item of requests.values()) {
        window.clearTimeout(item.timer);
        item.reject(new Error('The recorder page closed.'));
      }
      requests.clear();
      for (const requestId of [...pendingPrepareRequests.current.keys()]) {
        respondToExtension(requestId, { ok: false, error: 'The recorder page closed before camera view was prepared.' });
      }
      refreshing.current = null;
    };
  }, [enterRecordingView, refresh, onCommand, respondToExtension, setLayout, setRecordingView]);

  return { workspace, request };
}
