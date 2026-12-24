// Controlled canvas streams and extension transport for manual composition review.
export const initialize = page => page.addInitScript(() => {
    const state = window;
    state.__requests = [];
    state.__geometryResponses = [];
    let arrangement = {
        status: 'arranged', message: 'Page arranged.', slideTabId: 11, recorderTabId: 20,
    };
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            getDisplayMedia: () => {
                state.__shareRequests = (state.__shareRequests ?? 0) + 1;
                const display = document.createElement('canvas');
                display.width = 1920;
                display.height = 1080;
                const context = display.getContext('2d');
                context.fillStyle = '#101827';
                context.fillRect(0, 0, 1920, 1080);
                context.fillStyle='white'; context.font='80px sans-serif'; context.fillText('SYNTHETIC SLIDE',100,200);
 const stream = display.captureStream(30);
                const track = stream.getVideoTracks()[0];
                const getSettings = track.getSettings.bind(track);
                track.getSettings = () => ({ ...getSettings(), displaySurface: 'browser' });
                return Promise.resolve(stream);
            },
            getUserMedia: () => {
                state.__cameraRequests = (state.__cameraRequests ?? 0) + 1;
                const camera = document.createElement('canvas');
                camera.width = 640;
                camera.height = 360;
                const context = camera.getContext('2d');
                context.fillStyle = '#25a585';
                context.fillRect(0, 0, 640, 360);
                context.fillStyle='white'; context.font='36px sans-serif'; context.fillText('SYNTHETIC CAMERA',30,180); return Promise.resolve(camera.captureStream(10));
            },
        },
    });
    const requestGeometry = (action, requestId) => new Promise((resolve, reject) => {
        const geometryRequestId = `extension-${requestId}`;
        const timeout = window.setTimeout(() => reject(new Error('Recorder geometry timed out.')), 5000);
        const receive = (event) => {
            const response = event.data;
            if (event.source !== window || event.origin !== location.origin || response?.channel !== 'slide-camera-recorder' ||
                response.direction !== 'extension-response' || response.requestId !== geometryRequestId)
                return;
            window.removeEventListener('message', receive);
            window.clearTimeout(timeout);
            state.__geometryResponses.push(response);
            response.ok ? resolve(response.value) : reject(new Error(response.error));
        };
        window.addEventListener('message', receive);
        window.postMessage({ channel: 'slide-camera-recorder', direction: 'extension-request', requestId: geometryRequestId, action }, location.origin);
    });
    window.addEventListener('message', async (event) => {
        const data = event.data;
        if (event.source !== window || event.origin !== location.origin || data?.channel !== 'slide-camera-recorder' || data.direction !== 'request')
            return;
        state.__requests.push(data.action);
        if (['arrange', 'realign', 'layout-changed'].includes(data.action)) {
            await requestGeometry(data.action === 'layout-changed' ? 'get-geometry' : 'prepare-view', data.requestId);
        }
        if (data.action === 'arrange')
            arrangement = { status: 'arranged', message: 'Page arranged.', slideTabId: data.payload.slideTabId, recorderTabId: 20 };
        if (data.action === 'restore')
            arrangement = { status: 'idle', message: 'Page restored.', slideTabId: null, recorderTabId: null };
        window.postMessage({
            channel: data.channel, direction: 'response', requestId: data.requestId, ok: true,
            value: data.action === 'get-workspace'
                ? {
                    slidesTabs: [{ id: 11, title: 'My presentation', active: true }],
                    recorderTabs: [{ id: 20, title: 'Slide Camera Recorder', active: true }],
                    currentRecorderTabId: 20,
                    arrangement,
                    layoutShortcuts: [1, 2, 3, 4].map((position) => ({ position, shortcut: `Ctrl+Shift+${position}` })),
                }
                : data.action === 'recording-viewport'
                    ? { fullViewportWidth: 1200, fullViewportHeight: 595, captureViewportWidth: 1200, captureViewportHeight: 595 }
                    : data.action === 'focus-presentation'
                        ? true
                        : arrangement,
        }, location.origin);
    });
});
