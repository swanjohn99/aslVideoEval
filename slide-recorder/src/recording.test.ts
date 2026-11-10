import { describe, expect, it } from 'vitest';
import { calculateCaptureCrop } from './recording';

describe('display capture crop', () => {
  it('maps a composition on a Retina secondary display into captured pixels', () => {
    expect(calculateCaptureCrop(
      { left: 0, top: 0, width: 1200, height: 675 },
      { screenX: -1920, screenY: 0, outerWidth: 1200, outerHeight: 900, innerWidth: 1200, innerHeight: 820 },
      { left: -1920, top: 0, width: 1920, height: 1080 },
      3840,
      2160,
    )).toEqual({ left: 0, top: 160, width: 2400, height: 1350 });
  });

  it('accounts for Windows display scaling and browser chrome insets', () => {
    expect(calculateCaptureCrop(
      { left: 10, top: 5, width: 1200, height: 675 },
      { screenX: 100, screenY: 50, outerWidth: 1280, outerHeight: 800, innerWidth: 1264, innerHeight: 740 },
      { left: 0, top: 0, width: 2560, height: 1440 },
      3840,
      2160,
    )).toEqual({ left: 176, top: 172, width: 1800, height: 1012 });
  });

  it('rejects a crop too small to produce useful video', () => {
    expect(() => calculateCaptureCrop(
      { left: 0, top: 0, width: 100, height: 50 },
      { screenX: 0, screenY: 0, outerWidth: 100, outerHeight: 50, innerWidth: 100, innerHeight: 50 },
      { left: 0, top: 0, width: 1920, height: 1080 },
      1920,
      1080,
    )).toThrow(/too small/);
  });
});
