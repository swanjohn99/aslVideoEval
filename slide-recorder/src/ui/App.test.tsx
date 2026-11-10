import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

let recorderCommandSequence = 0;
function sendRecorderCommand(action: string, payload: Record<string, unknown> = {}, origin = location.origin, source: MessageEventSource | null = window) {
  fireEvent(window, new MessageEvent('message', {
    source, origin,
    data: { channel: 'slide-camera-recorder', direction: 'command', commandId: `ui-command-${++recorderCommandSequence}`, action, payload },
  }));
}

function requestCameraView(requestId = `prepare-${Date.now()}`) {
  fireEvent(window, new MessageEvent('message', {
    source: window,
    origin: location.origin,
    data: { channel: 'slide-camera-recorder', direction: 'extension-request', requestId, action: 'prepare-view' },
  }));
}

type Request = { channel: string; direction: string; action?: string; requestId: string; payload?: { slideTabId?: number; position?: unknown }; ok?: boolean; value?: unknown; error?: string };
function extension() {
  const model = {
    tabs: [{ id: 11, title: 'Wikipedia', active: false }, { id: 12, title: '<img src=x onerror=alert(1)>', active: true }],
    recorderTabs: [{ id: 20, title: 'Slide Camera Recorder', active: true }],
    arrangement: { status: 'idle', message: 'Choose a page.', slideTabId: null as number | null, recorderTabId: null as number | null },
    shortcuts: [1, 2, 3, 4].map((position) => ({ position, shortcut: `Ctrl+Shift+${position}` })),
    ownsArrangement: false,
    failure: '',
  };
  const geometryResponses = new Map<string, (response: Request) => void>();
  let geometrySequence = 0;
  const requestGeometry = (action: 'get-geometry' | 'prepare-view', parentRequestId: string) => new Promise<void>((resolve, reject) => {
    const requestId = `extension-${parentRequestId}-${++geometrySequence}`;
    geometryResponses.set(requestId, (response) => {
      geometryResponses.delete(requestId);
      if (response.ok) resolve();
      else reject(new Error(response.error || 'Geometry failed.'));
    });
    fireEvent(window, new MessageEvent('message', {
      source: window,
      origin: location.origin,
      data: { channel: 'slide-camera-recorder', direction: 'extension-request', requestId, action },
    }));
  });
  const send = vi.spyOn(window, 'postMessage').mockImplementation((data: Request) => {
    if (data.direction === 'extension-response') {
      geometryResponses.get(data.requestId)?.(data);
      return;
    }
    if (data.direction !== 'request' || !data.action) return;
    const action = data.action;
    void (async () => {
      if (action === 'arrange' || action === 'realign') await requestGeometry('prepare-view', data.requestId);
      if (action === 'layout-changed') await requestGeometry('get-geometry', data.requestId);
      if (action !== 'get-workspace') {
        if (!['restore', 'recording-phase-changed'].includes(action)) expect(document.querySelector('main')).toHaveClass('recording-view');
        if (!model.failure && ['arrange', 'realign', 'layout-changed', 'restore'].includes(action)) model.arrangement = action === 'restore'
          ? { status: 'idle', message: 'Tab restored.', slideTabId: null, recorderTabId: null }
          : { status: 'arranged', message: 'Page arranged beside the camera.', slideTabId: data.payload?.slideTabId ?? model.arrangement.slideTabId, recorderTabId: 20 };
      }
      const failed = !!model.failure && action !== 'get-workspace';
      const response = {
        channel: 'slide-camera-recorder', direction: 'response', requestId: data.requestId,
        ok: !failed, error: model.failure,
        value: action === 'get-workspace'
          ? { slidesTabs: [...model.tabs], recorderTabs: [...model.recorderTabs], currentRecorderTabId: 20, arrangement: { ...model.arrangement }, layoutShortcuts: [...model.shortcuts], ownsArrangement: model.ownsArrangement }
          : action === 'recording-viewport'
            ? { fullViewportWidth: 1200, fullViewportHeight: 675, captureViewportWidth: 600, captureViewportHeight: 675 }
            : action === 'focus-presentation'
              ? true
              : { ...model.arrangement },
      };
      window.dispatchEvent(new MessageEvent('message', { source: window, origin: location.origin, data: response }));
    })();
  });
  return { model, send, actions: () => send.mock.calls.map(([data]) => (data as Request).action) };
}

beforeEach(() => {
  const displayTrack = {
    readyState: 'live', contentHint: '', onended: null, stop: vi.fn(), clone: vi.fn(),
    getSettings: () => ({ width: 1920, height: 1080, displaySurface: 'monitor' }),
  };
  const display = { getTracks: () => [displayTrack], getVideoTracks: () => [displayTrack], getAudioTracks: () => [] };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn().mockResolvedValue(display), getUserMedia: vi.fn() } });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 1200, height: 675, right: 1200, bottom: 675, x: 0, y: 0, toJSON: () => ({}),
  });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('recorder tab arrangement', () => {
  it('shows persistent controls only after Start has opened camera view', async () => {
    const initialBridge = extension();
    render(<App />);
    await waitFor(() => expect(initialBridge.actions()).toContain('get-workspace'));
    expect(screen.queryByRole('region', { name: 'Recording controls' })).not.toBeInTheDocument();
    cleanup();

    const bridge = extension();
    bridge.model.arrangement = { status: 'arranged', message: 'Page arranged beside the camera.', slideTabId: 12, recorderTabId: 20 };
    bridge.model.ownsArrangement = true;
    render(<App />);
    await waitFor(() => expect(document.documentElement).toHaveClass('recording-view-active'));
    const controls = screen.getByRole('region', { name: 'Recording controls' });
    for (const label of ['50 / 50', '65 / 35', '75 / 25', 'Page only', 'Record', 'Pause', 'Exit']) {
      expect(within(controls).getByRole('button', { name: label })).toBeVisible();
    }
    expect(screen.getByLabelText('Camera and detached page placement')).toBeInTheDocument();
  });
  it('keeps camera permission user initiated and needs no screen capture or encoder APIs', async () => {
    const bridge = extension();
    const track = { stop: vi.fn(), getSettings: () => ({ width: 1280, height: 720 }) };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const getDisplayMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, getDisplayMedia } });
    render(<App />);
    await waitFor(() => expect(bridge.actions()).toContain('get-workspace'));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Web page' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Recorder page')).toBeInTheDocument();
    expect(screen.getByLabelText('Page tab')).toBeInTheDocument();
    expect(screen.queryByText('Download the latest recording again')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enable Camera' })).not.toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(getDisplayMedia).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Start recording' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose page tab' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect((screen.getByLabelText('Live camera') as HTMLVideoElement).srcObject).toBe(stream));
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
    expect(getDisplayMedia).not.toHaveBeenCalled();
  });

  it('enables the camera when Start is clicked and preserves the existing camera on subsequent starts', async () => {
    const bridge = extension();
    const track = { stop: vi.fn(), getSettings: () => ({ width: 1280, height: 720 }) };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const getDisplayMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, getDisplayMedia } });
    render(<App />);
    await waitFor(() => expect(bridge.actions()).toContain('get-workspace'));

    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(bridge.actions()).toContain('arrange'));
    expect(screen.getByLabelText('Live camera')).toHaveProperty('srcObject', stream);
    expect(getDisplayMedia).not.toHaveBeenCalled();

    // Returning to setup and starting again should reuse the existing camera.
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(bridge.actions().filter((action) => action === 'arrange')).toHaveLength(2));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('removes manual layout controls and leaves bare digits to the extension content script', async () => {
    const bridge = extension();
    render(<App />);
    await waitFor(() => expect(bridge.actions()).toContain('get-workspace'));
    const composition = screen.getByLabelText('Camera and detached page placement');
    expect(screen.queryByRole('heading', { name: 'Camera view layout' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enter camera view' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '50 / 50' })).not.toBeInTheDocument();
    expect(composition).toHaveAttribute('data-slides-fraction', '0.5');
    await userEvent.keyboard('3');
    expect(composition).toHaveAttribute('data-slides-fraction', '0.5');
    await userEvent.keyboard('4');
    expect(composition).toHaveAttribute('data-slides-fraction', '0.5');
    requestCameraView('layout-controls');
    await waitFor(() => expect(document.documentElement).toHaveClass('recording-view-active'));
    await userEvent.keyboard('3');
    expect(composition).toHaveAttribute('data-slides-fraction', '0.5');
    sendRecorderCommand('SELECT_LAYOUT', { position: 3 });
    expect(composition).toHaveAttribute('data-slides-fraction', '0.75');
    expect(document.documentElement).toHaveClass('recording-view-active');
    await userEvent.keyboard('{Escape}');
    expect(document.documentElement).not.toHaveClass('recording-view-active');
  });

  it('accepts valid extension layout commands only in camera view and preserves the camera', async () => {
    const bridge = extension();
    bridge.model.arrangement = { status: 'arranged', message: 'Page arranged beside the camera.', slideTabId: 12, recorderTabId: 20 };
    const track = { stop: vi.fn(), getSettings: () => ({ width: 1280, height: 720 }) };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const getDisplayMedia = navigator.mediaDevices.getDisplayMedia;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, getDisplayMedia } });
    render(<App />);
    await waitFor(() => expect(bridge.actions()).toContain('get-workspace'));
    const command = (position: unknown, origin = location.origin, source: MessageEventSource | null = window) => {
      sendRecorderCommand('SELECT_LAYOUT', { position }, origin, source);
    };

    command(2);
    expect(screen.getByLabelText('Camera and detached page placement')).toHaveAttribute('data-slides-fraction', '0.5');
    expect(document.querySelector('main')).not.toHaveClass('recording-view');
    command(0);
    command(5);
    command('3');
    command(3, 'https://example.com');
    command(3, location.origin, null);
    expect(screen.getByLabelText('Camera and detached page placement')).toHaveAttribute('data-slides-fraction', '0.5');
    expect(bridge.actions()).not.toContain('layout-changed');

    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    const video = screen.getByLabelText('Live camera') as HTMLVideoElement;
    await waitFor(() => expect(video.srcObject).toBe(stream));
    requestCameraView('preserve-camera');
    await waitFor(() => expect(document.documentElement).toHaveClass('recording-view-active'));
    const updatesBefore = bridge.actions().filter((action) => action === 'layout-changed').length;
    for (const position of [1, 2, 3, 4]) command(position);
    await waitFor(() => expect(screen.getByLabelText('Camera and detached page placement')).toHaveAttribute('data-slides-fraction', '1'));
    await waitFor(() => expect(bridge.actions().filter((action) => action === 'layout-changed').length).toBeGreaterThan(updatesBefore));
    expect(video.srcObject).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    await userEvent.keyboard('{Escape}');
    const updatesAtSetup = bridge.actions().filter((action) => action === 'layout-changed').length;
    command(1);
    expect(screen.getByLabelText('Camera and detached page placement')).toHaveAttribute('data-slides-fraction', '1');
    expect(document.querySelector('main')).not.toHaveClass('recording-view');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(bridge.actions().filter((action) => action === 'layout-changed')).toHaveLength(updatesAtSetup);
    expect(video.srcObject).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('keeps the control dock available in Page only and starts the browser picker from Record', async () => {
    const bridge = extension();
    bridge.model.arrangement = { status: 'arranged', message: 'Page arranged beside the camera.', slideTabId: 12, recorderTabId: 20 };
    bridge.model.ownsArrangement = true;
    const cancelled = new DOMException('cancelled', 'AbortError');
    const getDisplayMedia = vi.fn().mockRejectedValue(cancelled);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(), getDisplayMedia } });
    render(<App />);
    await waitFor(() => expect(document.documentElement).toHaveClass('recording-view-active'));
    const controls = screen.getByRole('region', { name: 'Recording controls' });

    await userEvent.click(within(controls).getByRole('button', { name: 'Page only' }));
    await waitFor(() => expect(screen.getByLabelText('Camera and detached page placement')).toHaveAttribute('data-slides-fraction', '1'));
    expect(screen.getByRole('region', { name: 'Recording controls' })).toBeVisible();
    await userEvent.click(within(controls).getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(getDisplayMedia).toHaveBeenCalledOnce());
    expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, selfBrowserSurface: 'exclude' }));
    await waitFor(() => expect(within(controls).getByRole('status')).toHaveTextContent(/cancelled/i));
  });

  it('answers extension geometry requests and measures prepare-view only after camera view commits', async () => {
    const bridge = extension();
    render(<App />);
    await waitFor(() => expect(bridge.actions()).toContain('get-workspace'));
    const composition = screen.getByLabelText('Camera and detached page placement');
    vi.spyOn(composition, 'getBoundingClientRect').mockReturnValue({
      x: 10, y: 20, left: 10, top: 20, right: 1210, bottom: 695, width: 1200, height: 675,
      toJSON: () => ({}),
    });
    requestCameraView('prepare-one');
    await waitFor(() => expect(document.querySelector('main')).toHaveClass('recording-view'));
    await waitFor(() => expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      direction: 'extension-response', requestId: 'prepare-one', ok: true,
      value: expect.objectContaining({ left: 10, top: 20, width: 1200, height: 675, slidesFraction: 0.5, recordingView: true }),
    }), location.origin));

    sendRecorderCommand('SELECT_LAYOUT', { position: 3 });
    expect(composition).toHaveAttribute('data-slides-fraction', '0.75');
    fireEvent(window, new MessageEvent('message', {
      source: window,
      origin: location.origin,
      data: { channel: 'slide-camera-recorder', direction: 'extension-request', requestId: 'prepare-two', action: 'prepare-view' },
    }));
    await waitFor(() => expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      direction: 'extension-response', requestId: 'prepare-two', ok: true,
      value: expect.objectContaining({ slidesFraction: 0.5, recordingView: true }),
    }), location.origin));
    expect(composition).toHaveAttribute('data-slides-fraction', '0.5');

    await userEvent.keyboard('{Escape}');
    fireEvent(window, new MessageEvent('message', {
      source: window,
      origin: location.origin,
      data: { channel: 'slide-camera-recorder', direction: 'extension-request', requestId: 'measure-one', action: 'get-geometry' },
    }));
    await waitFor(() => expect(bridge.send).toHaveBeenCalledWith(expect.objectContaining({
      direction: 'extension-response', requestId: 'measure-one', ok: true,
      value: expect.objectContaining({ recordingView: false }),
    }), location.origin));
    expect(document.querySelector('main')).not.toHaveClass('recording-view');
  });

  it('shows every keyboard shortcut at the top with clickable activation details', async () => {
    const bridge = extension();
    render(<App />);
    await waitFor(() => expect(bridge.actions()).toContain('get-workspace'));
    const guide = screen.getByRole('region', { name: 'Optional keyboard shortcuts' });
    expect(guide).toBeVisible();
    expect(guide.compareDocumentPosition(screen.getByRole('heading', { name: 'Set up your screen recording' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const label of ['50 / 50 layout', '65 / 35 layout', '75 / 25 layout', 'Slides only', 'Start / stop', 'Pause / resume', 'Exit camera view']) {
      expect(within(guide).getByText(label)).toBeVisible();
    }
    const startStopLabel = within(guide).getByText('Start / stop');
    const startStop = startStopLabel.closest('details');
    expect(startStop).not.toHaveAttribute('open');
    await userEvent.click(startStopLabel);
    expect(startStop).toHaveAttribute('open');
    expect(screen.getByText(/Ctrl\+Shift\+Space once to start recording and press it again to stop/i)).toBeInTheDocument();
  });
});
