import { describe, expect, it } from 'vitest';
import { captureRequestSize, capturedPageRect, fit, panes, recordingOutputHeight, type RecordingViewport } from './layout';

const viewport = (values: Partial<RecordingViewport> = {}): RecordingViewport => ({
  fullViewportWidth: 1200,
  fullViewportHeight: 595,
  captureViewportWidth: 1200,
  captureViewportHeight: 595,
  ...values,
});

describe('output geometry', () => {
  it('allocates the four fixed pane widths', () => {
    expect(['50', '65', '75', '100'].map((value) => panes(value as '50' | '65' | '75' | '100').slides.width)).toEqual([960, 1248, 1440, 1920]);
  });
  it('letterboxes without stretching or cropping', () => {
    expect(fit(1920, 1080, 0, 960)).toEqual({ x: 0, y: 270, width: 960, height: 540 });
    expect(fit(1080, 1920, 960, 960)).toEqual({ x: 1136.25, y: 0, width: 607.5, height: 1080 });
  });
  it('derives an even 1920-wide output height from the full page viewport', () => {
    expect(recordingOutputHeight(viewport({ fullViewportWidth: 1920, fullViewportHeight: 1080 }))).toBe(1080);
    expect(recordingOutputHeight(viewport())).toBe(952);
    expect(recordingOutputHeight(viewport({ fullViewportWidth: 1000, fullViewportHeight: 1001 }))).toBe(1922);
    expect(() => recordingOutputHeight(viewport({ fullViewportWidth: 0 }))).toThrow(/valid page viewport/i);
  });
  it('requests a capture frame with the measured page proportions instead of a fixed 16:9 frame', () => {
    expect(captureRequestSize(viewport())).toEqual({ width: 1920, height: 952 });
    expect(captureRequestSize(viewport({ captureViewportWidth: 580, captureViewportHeight: 595 })))
      .toEqual({ width: 1872, height: 1920 });
  });
  it('locates centered padding from geometry without inspecting page colors', () => {
    expect(capturedPageRect(1920, 1080, viewport({ captureViewportWidth: 1200, captureViewportHeight: 595 })))
      .toEqual({ x: 0, y: 64, width: 1920, height: 952 });
    expect(capturedPageRect(1920, 1080, viewport({ captureViewportWidth: 580, captureViewportHeight: 595 })))
      .toEqual({ x: (1920 - 1080 * 580 / 595) / 2, y: 0, width: 1080 * 580 / 595, height: 1080 });
  });
});
