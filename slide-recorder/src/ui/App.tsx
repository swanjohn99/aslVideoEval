import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { layouts, type Layout, type RecordingViewport } from '../layout';
import { RecordingController, type RecordingSnapshot } from '../direct-recording';
import { SourceOwner, type SourceSnapshot } from '../sources';
import { Composition } from './Composition';
import { controlKeyForPlatform, layoutKeyLabelForPlatform, layoutKeysForPlatform } from './shortcutKeys';
import { useSlidesWindow, type RecorderCommandResult } from './useSlidesWindow';

const platform = navigator.platform;
const controlKey = controlKeyForPlatform(platform);
const controlKeyLabel = `${controlKey}+Shift`;
const emptyCamera: SourceSnapshot = { kind: 'camera', status: 'idle', stream: null, settings: null, message: '' };
const emptyRecording: RecordingSnapshot = { phase: 'idle', message: 'Select Record to choose the arranged page tab.', downloadUrl: null, downloadName: null };

const recordingViewportFromPayload = (payload?: Record<string, unknown>): RecordingViewport => ({
  fullViewportWidth: Number(payload?.fullViewportWidth),
  fullViewportHeight: Number(payload?.fullViewportHeight),
  captureViewportWidth: Number(payload?.captureViewportWidth),
  captureViewportHeight: Number(payload?.captureViewportHeight),
});

const layoutKeys = (position: number) => layoutKeysForPlatform(position, platform);
const layoutKeyLabel = (position: number) => layoutKeyLabelForPlatform(position, platform);

const shortcuts = [
  {
    keys: layoutKeys(1),
    label: '50 / 50 layout',
    details: `Chrome command available after Start opens camera view. Press ${layoutKeyLabel(1)} to use a 50 / 50 page and camera layout and return focus to the presentation.`,
  },
  {
    keys: layoutKeys(2),
    label: '65 / 35 layout',
    details: `Activated after Start in the extension opens camera view. Press ${layoutKeyLabel(2)} in the detached page or the recorder camera view to use a 65 / 35 page and camera layout. From the recorder, it returns focus to the presentation. It is ignored while you are typing in a field.`,
  },
  {
    keys: layoutKeys(3),
    label: '75 / 25 layout',
    details: `Activated after Start in the extension opens camera view. Press ${layoutKeyLabel(3)} in the detached page or the recorder camera view to use a 75 / 25 page and camera layout. From the recorder, it returns focus to the presentation. It is ignored while you are typing in a field.`,
  },
  {
    keys: layoutKeys(4),
    label: 'Slides only',
    details: `Chrome command available after Start opens camera view. Press ${layoutKeyLabel(4)} to hide the camera from the recorded layout and return focus to the presentation.`,
  },
  {
    keys: [controlKey, 'Shift', 'Space'],
    label: 'Start / stop',
    details: `Open the extension from the presentation you want to record and select Start. Press ${controlKeyLabel}+Space once to start recording and press it again to stop and save the MP4.`,
  },
  {
    keys: [controlKey, 'Shift', 'X'],
    label: 'Pause / resume',
    details: `Chrome command available after recording starts. Press ${controlKeyLabel}+X to pause or resume the same MP4; the dock button provides the same control.`,
  },
  {
    keys: ['Esc'],
    label: 'Exit camera view',
    details: 'Available only when the recorder page itself has focus in camera view. It returns to setup, finalizes any active recording, and releases the arranged page.',
  },
] as const;

function ShortcutGuide() {
  return (
    <section className="shortcut-guide" aria-labelledby="shortcut-title">
      <div className="shortcut-guide-heading">
        <div><h2 id="shortcut-title">Optional keyboard shortcuts</h2><p>Buttons are available after Start. Click a shortcut to see when it is active.</p></div>
        <span>macOS + Windows</span>
      </div>
      <div className="shortcut-list">
        {shortcuts.map((shortcut) => (
          <details className="shortcut-item" key={shortcut.label}>
            <summary>
              <span className="shortcut-keys" aria-label={shortcut.keys.join(' plus ')}>
                {shortcut.keys.map((key) => <kbd key={key}>{key}</kbd>)}
              </span>
              <strong>{shortcut.label}</strong>
              <span className="shortcut-more" aria-hidden="true">Details</span>
            </summary>
            <p>{shortcut.details}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function RecorderAccountMenu() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let disposed = false;
    let menu: {destroy: () => void} | undefined;
    const modulePath = '/account-menu.js';
    void (async () => {
      try {
        const settingsPath = '/submission-settings.js';
        const {getAccountStatus} = await import(/* @vite-ignore */ settingsPath);
        const {user} = await getAccountStatus();
        if (!user || disposed || !host.current) return;
        const {mountAccountMenu} = await import(/* @vite-ignore */ modulePath);
        if (disposed || !host.current) return;
        const mounted = mountAccountMenu(host.current);
        menu = mounted;
        mounted.setUser(user,{teacher:true});
      } catch { /* Standalone recorder has no ClipResponse session. */ }
    })();
    return () => {disposed = true; menu?.destroy();};
  }, []);
  return <div ref={host} hidden />;
}

export function App() {
  const [camera, setCamera] = useState<SourceSnapshot>(emptyCamera);
  const cameraOwner = useRef<SourceOwner | null>(null);
  if (!cameraOwner.current) cameraOwner.current = new SourceOwner('camera', setCamera);
  const [layout, setLayout] = useState<Layout>('50');
  const [recordingView, setRecordingView] = useState(false);
  const recorder = useRef<RecordingController | null>(null);
  if (!recorder.current) recorder.current = new RecordingController();
  const [recording, setRecording] = useState<RecordingSnapshot>(emptyRecording);
  const placedLayout = useRef<Layout | null>(null);
  const enterRecordingView = useCallback(() => {
    placedLayout.current = '50';
    setLayout('50');
    setRecordingView(true);
  }, []);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('recording-view-active', recordingView);
    return () => document.documentElement.classList.remove('recording-view-active');
  }, [recordingView]);
  const handleExtensionCommand = useCallback(async (action: string, payload?: Record<string, unknown>): Promise<RecorderCommandResult> => {
    const controller = recorder.current;
    if (!controller) return { status: 'failed', operation: action, message: 'The recorder is not ready.' };
    if (action === 'GET_STATUS') return { status: 'succeeded', operation: action, state: controller.current.phase, message: controller.current.message, pageCapture: controller.hasPageCapture };
    if (action === 'PREPARE_CAPTURE') {
      if (typeof payload?.streamId !== 'string') return { status: 'rejected', operation: action, state: controller.current.phase, message: 'Chrome did not provide a capture stream.' };
      await controller.prepareTabCapture(payload.streamId, recordingViewportFromPayload(payload));
      return controller.current.phase === 'error'
        ? { status: 'failed', operation: action, state: controller.current.phase, message: controller.current.message }
        : { status: 'succeeded', operation: action, state: controller.current.phase, message: controller.current.message };
    }
    if (['START', 'STOP', 'PAUSE', 'RESUME'].includes(action)) {
      const viewport = action === 'START' && payload !== undefined
        ? recordingViewportFromPayload(payload)
        : undefined;
      const result = await controller.execute(action as 'START' | 'STOP' | 'PAUSE' | 'RESUME', viewport);
      return { status: result.ok ? 'succeeded' : result.rejected ? 'rejected' : 'failed', operation: action, state: result.state, message: result.message };
    }
    if (action === 'exit-recording-view') await controller.finishAndRelease();
    else if (action === 'slides-blurred') { /* Switching windows must not pause recording. */ }
    else if (action === 'slides-focused') { /* Focus alone does not change recording state. */ }
    else if (action === 'tab-capture-ready' && typeof payload?.streamId === 'string') {
      await controller.prepareTabCapture(payload.streamId, recordingViewportFromPayload(payload));
    }
    else return { status: 'rejected', operation: action, state: controller.current.phase, message: 'Unknown recorder operation.' };
    return { status: 'succeeded', operation: action, state: controller.current.phase, message: controller.current.message };
  }, []);
  const { workspace, request } = useSlidesWindow(
    recordingView,
    layout,
    enterRecordingView,
    setRecordingView,
    setLayout,
    handleExtensionCommand,
  );
  const [selectedRecorderTabId, setSelectedRecorderTabId] = useState<number | null>(null);
  const [selectedSlideTabId, setSelectedSlideTabId] = useState<number | null>(null);
  const [arranging, setArranging] = useState(false);
  const [arrangementMessage, setArrangementMessage] = useState('');
  const [controlAction, setControlAction] = useState<'record' | 'pause' | 'exit' | null>(null);
  const focusAfterLayout = useRef(false);
  const latestLayout = useRef(layout);
  latestLayout.current = layout;

  useEffect(() => {
    if (!workspace) return;
    setSelectedRecorderTabId((current) => workspace.recorderTabs.some(({ id }) => id === current)
      ? current
      : workspace.currentRecorderTabId ?? workspace.arrangement.recorderTabId ?? workspace.recorderTabs.find(({ active }) => active)?.id ?? workspace.recorderTabs[0]?.id ?? null);
    setSelectedSlideTabId((current) => workspace.slidesTabs.some(({ id }) => id === current)
      ? current
      : workspace.arrangement.slideTabId ?? workspace.slidesTabs.find(({ active }) => active)?.id ?? workspace.slidesTabs[0]?.id ?? null);
  }, [workspace]);

  const startArrangement = useCallback(async () => {
    if (selectedRecorderTabId === null || selectedSlideTabId === null) return;
    setArranging(true);
    setArrangementMessage('Preparing the camera view and arranging the page…');
    try {
      // The Start button also enables the camera when it has not been enabled yet.
      // Reuse the existing stream rather than requesting permission again.
      if (cameraOwner.current?.current.status !== 'ready') {
        await cameraOwner.current?.acquire();
      }
      const result = await request('arrange', { recorderTabId: selectedRecorderTabId, slideTabId: selectedSlideTabId });
      setArrangementMessage(result.message);
    } catch (reason) {
      setArrangementMessage(reason instanceof Error ? reason.message : 'Could not arrange the selected page.');
    } finally {
      setArranging(false);
    }
  }, [request, selectedRecorderTabId, selectedSlideTabId]);

  useEffect(() => { recorder.current?.setLayout(layout); }, [layout]);
  useEffect(() => { recorder.current?.setCameraStream(camera.stream); }, [camera.stream]);

  const arrangedSlideTabId = workspace?.arrangement.status === 'arranged'
    ? workspace.arrangement.slideTabId
    : null;
  const recordingPhaseUpdateSequence = useRef(0);
  useEffect(() => {
    if (!Number.isInteger(arrangedSlideTabId)) return;
    void request('recording-phase-changed', {
      phase: recording.phase,
      slideTabId: arrangedSlideTabId,
      sequence: ++recordingPhaseUpdateSequence.current,
    }).catch((reason: Error) => {
      console.error('Could not update the presentation tab recording status.', reason);
    });
  }, [arrangedSlideTabId, recording.phase, request]);

  useEffect(() => {
    const unsubscribe = recorder.current?.subscribe(setRecording);
    return () => { unsubscribe?.(); cameraOwner.current?.stop(); void recorder.current?.finishAndRelease(); };
  }, []);

  const focusPresentation = useCallback(() => {
    return request('focus-presentation').catch((reason: Error) => {
      console.error('Could not return focus to the arranged presentation.', reason);
      return false;
    });
  }, [request]);

  const selectLayout = useCallback((nextLayout: Layout) => {
    focusAfterLayout.current = true;
    if (nextLayout === layout) {
      focusAfterLayout.current = false;
      void focusPresentation();
      return;
    }
    setLayout(nextLayout);
  }, [focusPresentation, layout]);

  const toggleRecording = useCallback(async () => {
    const controller = recorder.current;
    if (!controller || controlAction !== null || ['preparing', 'finalizing'].includes(controller.current.phase)) return;
    setControlAction('record');
    try {
      const phase = controller.current.phase;
      if (phase === 'recording' || phase === 'paused') {
        await controller.execute('STOP');
      } else if (phase === 'armed') {
        const viewport = await request('recording-viewport');
        await controller.execute('START', viewport);
      } else {
        const viewport = request('recording-viewport');
        await controller.prepareBrowserCapture(viewport);
        if (controller.current.phase === 'armed') await controller.execute('START');
      }
    } finally {
      setControlAction(null);
      void focusPresentation();
    }
  }, [controlAction, focusPresentation, request]);

  const togglePause = useCallback(async () => {
    const controller = recorder.current;
    if (!controller || controlAction !== null || !['recording', 'paused'].includes(controller.current.phase)) return;
    setControlAction('pause');
    try {
      await controller.execute(controller.current.phase === 'paused' ? 'RESUME' : 'PAUSE');
    } finally {
      setControlAction(null);
      void focusPresentation();
    }
  }, [controlAction, focusPresentation]);

  const exitRecordingView = useCallback(async () => {
    if (controlAction === 'exit') return;
    setControlAction('exit');
    setRecordingView(false);
    const release = recorder.current?.finishAndRelease();
    try {
      const result = await request('restore');
      setArrangementMessage(result.message);
    } catch (reason) {
      setArrangementMessage(reason instanceof Error ? reason.message : 'Could not restore the arranged page.');
    } finally {
      await release;
      setControlAction(null);
    }
  }, [controlAction, request]);

  useEffect(() => {
    const handleCameraViewKey = (event: KeyboardEvent) => {
      if (!recordingView) return;
      if (event.key === 'Escape') { event.preventDefault(); void exitRecordingView(); }
    };
    window.addEventListener('keydown', handleCameraViewKey);
    return () => window.removeEventListener('keydown', handleCameraViewKey);
  }, [exitRecordingView, recordingView]);

  useEffect(() => {
    if (placedLayout.current === layout || !recordingView || workspace?.arrangement.status !== 'arranged') return;
    const timer = window.setTimeout(() => {
      const focus = focusAfterLayout.current;
      focusAfterLayout.current = false;
      void request('layout-changed', { focus }).then((result) => {
        if (result.recordingViewport) recorder.current?.setRecordingViewport(result.recordingViewport);
        if (latestLayout.current === layout) placedLayout.current = layout;
      }).catch((reason: Error) => {
        console.error('Could not realign the arranged page after a layout change.', reason);
        setRecordingView(false);
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [layout, recordingView, workspace?.arrangement.status, request]);
  return (
    <main className={`page-shell${recordingView ? ' recording-view' : ''}`}>
      <header className="topbar">
        <a className="brand" href="/classes" aria-label="Back to ClipResponse classes">
          <span className="brand-mark" aria-hidden="true">SC</span>
          <span>Slide Camera Recorder</span>
        </a>
        <span className={`privacy-note recording-${recording.phase}`}><span className="status-dot" /> {recording.phase === 'recording' ? 'Recording locally' : recording.phase === 'paused' ? 'Recording paused' : 'Camera + local recording'}</span>
        <RecorderAccountMenu />
      </header>

      <ShortcutGuide />

      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow">CAMERA + WEB PAGE DESKTOP VIEW</p>
        <h1 id="page-title">Set up your screen recording</h1>
        <p className="intro-copy">Choose the recorder and page tabs, then select Start to enable your camera and arrange the page. Recording controls appear in camera view.</p>
      </section>

      <section className="source-grid" aria-label="Recording setup">
        <article className="source-card camera-card">
          <div className="camera-setup-row">
            <label><span>Recorder page</span><select aria-label="Recorder page" value={selectedRecorderTabId ?? ''} disabled={arranging || !workspace?.recorderTabs.length} onChange={(event) => setSelectedRecorderTabId(Number(event.target.value))}>{workspace?.recorderTabs.length ? workspace.recorderTabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.title}</option>) : <option value="">No recorder pages found</option>}</select></label>
            <label><span>Page tab</span><select aria-label="Page tab" value={selectedSlideTabId ?? ''} disabled={arranging || !workspace?.slidesTabs.length} onChange={(event) => setSelectedSlideTabId(Number(event.target.value))}>{workspace?.slidesTabs.length ? workspace.slidesTabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.title}</option>) : <option value="">No page tabs found</option>}</select></label>
            <button className="button primary camera-start" type="button" disabled={arranging || selectedRecorderTabId === null || selectedSlideTabId === null} onClick={() => void startArrangement()}>{arranging ? 'Starting…' : 'Start'}</button>
            {camera.status !== 'idle' && camera.status !== 'ready' && <span className="badge" role="status">Camera: {camera.status}</span>}
          </div>
          <p className="help-text">Start enables the camera and arranges the selected page. Camera permission is requested when needed.</p>
          {camera.settings && <p className="help-text">Camera: {camera.settings.width ?? '?'}×{camera.settings.height ?? '?'} at {camera.settings.frameRate ?? '?'} fps</p>}
          {camera.message && <p role="status" className="source-message">{camera.message}</p>}
          {arrangementMessage && <p role="status" className="arrangement-message">{arrangementMessage}</p>}
        </article>

      </section>

      <section className="composition-card" aria-label="Camera area and page placement">
        <Composition camera={camera.stream} layout={layout} recordingPhase={recording.phase} />
        {recordingView && (
          <section className="recording-control-dock" aria-label="Recording controls">
            <div className="dock-layouts" role="group" aria-label="Recording layout">
              {layouts.map((item, index) => (
                <button
                  key={item.value}
                  className="dock-button layout-dock-button"
                  data-layout={item.value}
                  type="button"
                  aria-pressed={layout === item.value}
                  aria-keyshortcuts={layoutKeys(index + 1).join('+')}
                  disabled={controlAction !== null || ['preparing', 'finalizing'].includes(recording.phase)}
                  onClick={() => selectLayout(item.value)}
                >{item.label}</button>
              ))}
            </div>
            <p className={`dock-status phase-${recording.phase}`} role="status" aria-live="polite">{recording.message}</p>
            <div className="dock-recording-actions">
              <button
                className={`dock-button record-control phase-${recording.phase}`}
                type="button"
                disabled={controlAction !== null || ['preparing', 'finalizing'].includes(recording.phase)}
                onClick={() => void toggleRecording()}
              >{recording.phase === 'finalizing' ? 'Saving…' : recording.phase === 'preparing' ? 'Choosing…' : ['recording', 'paused'].includes(recording.phase) ? 'Stop' : 'Record'}</button>
              <button
                className="dock-button pause-control"
                type="button"
                disabled={controlAction !== null || !['recording', 'paused'].includes(recording.phase)}
                onClick={() => void togglePause()}
              >{recording.phase === 'paused' ? 'Resume' : 'Pause'}</button>
              <button className="dock-button exit-control" type="button" disabled={controlAction !== null} onClick={() => void exitRecordingView()}>Exit</button>
            </div>
          </section>
        )}
        <p>The page area is reserved for the selected page tab. Start opens camera view at 50 / 50. Select Record to choose that tab in Chrome’s picker; shortcuts remain optional. Escape returns to setup and releases the arranged page.</p>
      </section>

      <footer><span>Camera and recordings stay on this computer.</span><span>Works in desktop Chrome on macOS and Windows.</span></footer>

      {/* The former tab-sharing, capability, and in-app recording controls are
          preserved as commented source in legacy-capture.tsx. */}
    </main>
  );
}
