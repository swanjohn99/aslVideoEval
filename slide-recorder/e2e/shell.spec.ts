import { expect, test } from '@playwright/test';

test('setup stays permission-free and hides recording controls until Start', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => { (window as Window & { __mediaRequests?: number }).__mediaRequests = ((window as Window & { __mediaRequests?: number }).__mediaRequests ?? 0) + 1; return Promise.reject(new Error('unexpected')); },
        getDisplayMedia: () => { (window as Window & { __shareRequests?: number }).__shareRequests = ((window as Window & { __shareRequests?: number }).__shareRequests ?? 0) + 1; return Promise.reject(new Error('unexpected')); },
      },
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up your screen recording' })).toBeVisible();
  await expect(page.getByLabel('Recorder page')).toHaveCount(1);
  await expect(page.getByLabel('Page tab')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Web page' })).toHaveCount(0);
  await expect(page.getByText('Download the latest recording again')).toHaveCount(0);
  const previewGeometry = await page.locator('[data-recorder-composition]').evaluate((composition) => {
    const bounds = composition.getBoundingClientRect();
    return {
      widthRatio: bounds.width / window.innerWidth,
      aspectRatio: bounds.width / bounds.height,
      hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  expect(previewGeometry.widthRatio).toBeGreaterThanOrEqual(0.9);
  expect(previewGeometry.aspectRatio).toBeCloseTo(16 / 9, 2);
  expect(previewGeometry.hasHorizontalOverflow).toBe(false);
  await expect(page.getByRole('button', { name: 'Enter camera view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '50 / 50' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Recording controls' })).toHaveCount(0);
  await expect(page.locator('[data-recorder-composition]')).toHaveAttribute('data-slides-fraction', '0.5');
  await page.keyboard.press('3');
  await expect(page.locator('[data-recorder-composition]')).toHaveAttribute('data-slides-fraction', '0.5');
  const permissions = await page.evaluate(() => ({
    camera: (window as Window & { __mediaRequests?: number }).__mediaRequests ?? 0,
    share: (window as Window & { __shareRequests?: number }).__shareRequests ?? 0,
  }));
  expect(permissions).toEqual({ camera: 0, share: 0 });
});

test('post-Start dock controls layout, recording, and exit without entering the captured surface', async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as Window & { __requests?: string[]; __cameraRequests?: number; __shareRequests?: number; __geometryResponses?: unknown[] };
    state.__requests = [];
    state.__geometryResponses = [];
    let arrangement: { status: string; message: string; slideTabId: number | null; recorderTabId: number | null } = {
      status: 'arranged', message: 'Page arranged.', slideTabId: 11, recorderTabId: 20,
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: () => {
          state.__shareRequests = (state.__shareRequests ?? 0) + 1;
          const display = document.createElement('canvas');
          display.width = 1920; display.height = 1080;
          const context = display.getContext('2d')!;
          context.fillStyle = '#101827'; context.fillRect(0, 0, 1920, 1080);
          const stream = display.captureStream(30);
          const track = stream.getVideoTracks()[0];
          const getSettings = track.getSettings.bind(track);
          track.getSettings = () => ({ ...getSettings(), displaySurface: 'browser' });
          return Promise.resolve(stream);
        },
        getUserMedia: () => {
          state.__cameraRequests = (state.__cameraRequests ?? 0) + 1;
          const camera = document.createElement('canvas');
          camera.width = 640; camera.height = 360;
          const context = camera.getContext('2d')!;
          context.fillStyle = '#25a585'; context.fillRect(0, 0, 640, 360);
          return Promise.resolve(camera.captureStream(10));
        },
      },
    });
    const requestGeometry = (action: 'get-geometry' | 'prepare-view', requestId: string) => new Promise((resolve, reject) => {
      const geometryRequestId = `extension-${requestId}`;
      const timeout = window.setTimeout(() => reject(new Error('Recorder geometry timed out.')), 5000);
      const receive = (event: MessageEvent) => {
        const response = event.data;
        if (event.source !== window || event.origin !== location.origin || response?.channel !== 'slide-camera-recorder' ||
          response.direction !== 'extension-response' || response.requestId !== geometryRequestId) return;
        window.removeEventListener('message', receive);
        window.clearTimeout(timeout);
        state.__geometryResponses!.push(response);
        response.ok ? resolve(response.value) : reject(new Error(response.error));
      };
      window.addEventListener('message', receive);
      window.postMessage({ channel: 'slide-camera-recorder', direction: 'extension-request', requestId: geometryRequestId, action }, location.origin);
    });
    window.addEventListener('message', async (event) => {
      const data = event.data;
      if (event.source !== window || event.origin !== location.origin || data?.channel !== 'slide-camera-recorder' || data.direction !== 'request') return;
      state.__requests!.push(data.action);
      if (['arrange', 'realign', 'layout-changed'].includes(data.action)) {
        await requestGeometry(data.action === 'layout-changed' ? 'get-geometry' : 'prepare-view', data.requestId);
      }
      if (data.action === 'arrange') arrangement = { status: 'arranged', message: 'Page arranged.', slideTabId: data.payload.slideTabId, recorderTabId: 20 };
      if (data.action === 'restore') arrangement = { status: 'idle', message: 'Page restored.', slideTabId: null, recorderTabId: null };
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
  await page.goto('/');
  await expect(page.getByLabel('Recorder page')).toHaveCount(1);
  await expect(page.getByLabel('Page tab')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Detach tab into page area' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __cameraRequests?: number }).__cameraRequests ?? 0)).toBe(0);
  await page.locator('button.camera-start').click();
  const camera = page.getByLabel('Live camera');
  await expect.poll(() => camera.evaluate((video) => (video as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
  await expect(page.locator('main')).toHaveClass(/recording-view/);
  const controls = page.getByRole('region', { name: 'Recording controls' });
  await expect(controls).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __shareRequests?: number }).__shareRequests ?? 0)).toBe(0);
  await expect(page.locator('.source-grid')).toBeHidden();
  await expect(camera).toBeVisible();
  const recordingGeometry = await page.locator('[data-recorder-composition]').evaluate((composition) => {
    const bounds = composition.getBoundingClientRect();
    const dock = document.querySelector('.recording-control-dock')!.getBoundingClientRect();
    return {
      fitsViewport: bounds.width <= window.innerWidth && bounds.height <= window.innerHeight,
      separatedFromDock: bounds.bottom <= dock.top,
      aspectRatio: bounds.width / bounds.height,
      overflow: getComputedStyle(document.documentElement).overflow,
    };
  });
  expect(recordingGeometry.fitsViewport).toBe(true);
  expect(recordingGeometry.separatedFromDock).toBe(true);
  expect(recordingGeometry.aspectRatio).toBeCloseTo(16 / 9, 2);
  expect(recordingGeometry.overflow).toBe('hidden');
  const geometry = await page.locator('[data-recorder-composition]').evaluate((element) => {
    const surface = element.getBoundingClientRect();
    const slides = element.querySelector('.slides-placement')!.getBoundingClientRect();
    const camera = element.querySelector('.camera-placement')!.getBoundingClientRect();
    return { slidesWidth: slides.width / surface.width, cameraWidth: camera.width / surface.width, adjoining: slides.right === camera.left };
  });
  expect(geometry.slidesWidth).toBeCloseTo(0.5, 4);
  expect(geometry.cameraWidth).toBeCloseTo(0.5, 4);
  expect(geometry.adjoining).toBe(true);
  await controls.locator('button[aria-keyshortcuts="Control+Shift+F"], button[aria-keyshortcuts="Ctrl+Shift+4"]').click();
  await expect(page.locator('[data-recorder-composition]')).toHaveAttribute('data-slides-fraction', '1');
  await expect(controls.getByRole('button', { name: 'Page only' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as Window & { __requests?: string[] }).__requests)).toContain('layout-changed');
  await expect.poll(() => page.evaluate(() => {
    const responses = (window as Window & { __geometryResponses?: Array<{ value?: { slidesFraction?: number } }> }).__geometryResponses ?? [];
    return responses.at(-1)?.value?.slidesFraction;
  })).toBe(1);
  expect(await camera.evaluate((video) => (video as HTMLVideoElement).srcObject instanceof MediaStream)).toBe(true);
  expect(await page.evaluate(() => (window as Window & { __cameraRequests?: number }).__cameraRequests)).toBe(1);
  await controls.locator('button.record-control').click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __shareRequests?: number }).__shareRequests ?? 0)).toBe(1);
  await expect(controls.getByRole('button', { name: 'Stop' })).toBeVisible();
  await controls.locator('button.pause-control').click();
  await expect(controls.getByRole('button', { name: 'Resume' })).toBeVisible();
  await controls.locator('button.pause-control').click();
  await controls.locator('button.record-control').click();
  await expect(controls.getByRole('button', { name: 'Record' })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __shareRequests?: number }).__shareRequests)).toBe(1);
  await controls.locator('button.exit-control').click();
  await page.keyboard.press('Control+Shift+1');
  await expect(page.locator('[data-recorder-composition]')).toHaveAttribute('data-slides-fraction', '1');
  await expect(page.locator('main')).not.toHaveClass(/recording-view/);
  await expect(page.getByRole('button', { name: 'Realign' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restore tab' })).toHaveCount(0);
  expect(await camera.evaluate((video) => (video as HTMLVideoElement).srcObject instanceof MediaStream)).toBe(true);
  expect(await page.evaluate(() => (window as Window & { __cameraRequests?: number }).__cameraRequests)).toBe(1);
});
