import { describe, expect, it, vi } from 'vitest';
import { drawCompositionFrame, recordingFrameTimestamp } from './direct-recording';
import type { RecordingViewport } from './layout';

const drawingContext = () => ({
  fillStyle: '',
  fillRect: vi.fn(),
  drawImage: vi.fn(),
});

const viewport = (captureViewportWidth: number, captureViewportHeight = 595): RecordingViewport => ({
  fullViewportWidth: 1200,
  fullViewportHeight: 595,
  captureViewportWidth,
  captureViewportHeight,
});

describe('direct tab and camera composition', () => {
  it('fills the encoded frame with the camera when tab capture is unavailable', () => {
    const context = drawingContext();
    const camera = { readyState: 4, videoWidth: 16, videoHeight: 9 };

    drawCompositionFrame(context, null, camera, '50');

    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1920, 1080);
    expect(context.drawImage).toHaveBeenCalledWith(camera, 0, 0, 1920, 1080);
  });

  it.each([
    ['50', 960, 580, 960],
    ['65', 1248, 760, 672],
    ['75', 1440, 880, 480],
    ['100', 1920, 1200, 0],
  ] as const)('fills the page width and removes capture padding in the %s layout', (layout, slidesWidth, pageViewportWidth, cameraWidth) => {
    const context = drawingContext();
    const page = { readyState: 4, videoWidth: 1920, videoHeight: 1080 };
    const camera = { readyState: 4, videoWidth: 16, videoHeight: 9 };
    const measuredViewport = viewport(pageViewportWidth);
    drawCompositionFrame(context, page, camera, layout, 1920, 952, measuredViewport);

    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1920, 952);
    const pageAspect = pageViewportWidth / 595;
    const source = page.videoWidth / page.videoHeight > pageAspect
      ? { x: (page.videoWidth - page.videoHeight * pageAspect) / 2, y: 0, width: page.videoHeight * pageAspect, height: page.videoHeight }
      : { x: 0, y: (page.videoHeight - page.videoWidth / pageAspect) / 2, width: page.videoWidth, height: page.videoWidth / pageAspect };
    const pageHeight = layout === '100' ? 952 : slidesWidth * 595 / pageViewportWidth;
    const pageCall = context.drawImage.mock.calls[0];
    expect(pageCall.slice(0, 6)).toEqual([page, source.x, source.y, source.width, source.height, 0]);
    expect(pageCall[6]).toBeCloseTo((952 - pageHeight) / 2);
    expect(pageCall[7]).toBe(slidesWidth);
    expect(pageCall[8]).toBeCloseTo(pageHeight);
    if (cameraWidth) {
      expect(context.drawImage).toHaveBeenNthCalledWith(2, camera, slidesWidth, (952 - cameraWidth * 9 / 16) / 2, cameraWidth, cameraWidth * 9 / 16);
      expect(pageHeight).toBeGreaterThan(952);
    } else {
      expect(context.drawImage).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the complete page in 100 / 0 for a tall viewport without forcing 1080p', () => {
    const context = drawingContext();
    const page = { readyState: 4, videoWidth: 1000, videoHeight: 1001 };
    const tallViewport = {
      fullViewportWidth: 1000, fullViewportHeight: 1001,
      captureViewportWidth: 1000, captureViewportHeight: 1001,
    };
    drawCompositionFrame(context, page, null, '100', 1920, 1922, tallViewport);
    const call = context.drawImage.mock.calls[0];
    expect(call.slice(0, 6)).toEqual([page, 0, 0, 1000, 1001, 0]);
    expect(call[6]).toBeCloseTo(0.04);
    expect(call[7]).toBe(1920);
    expect(call[8]).toBeCloseTo(1921.92);
  });
});

describe('recording frame timestamps', () => {
  it('keeps elapsed time across skipped intervals from a slow encoder', () => {
    expect(recordingFrameTimestamp(1000, 2130, 0, 4 / 30)).toBeCloseTo(1.13);
  });

  it('excludes pauses and keeps the final frame at the stop boundary', () => {
    expect(recordingFrameTimestamp(1000, 3130, 1000, 1 / 30)).toBeCloseTo(1.13);
    expect(recordingFrameTimestamp(1000, 3130, 1000, 1.2)).toBe(1.2);
  });
});
