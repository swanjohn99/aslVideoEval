export const layouts = [
  { value: '50', label: '50 / 50', fraction: 0.5 },
  { value: '65', label: '65 / 35', fraction: 0.65 },
  { value: '75', label: '75 / 25', fraction: 0.75 },
  { value: '100', label: 'Page only', fraction: 1 },
] as const;
export type Layout = typeof layouts[number]['value'];
export const OUTPUT_WIDTH = 1920;
export const OUTPUT_HEIGHT = 1080;
export type RecordingViewport = {
  fullViewportWidth: number;
  fullViewportHeight: number;
  captureViewportWidth: number;
  captureViewportHeight: number;
};

function hasPositiveDimensions(width: number, height: number) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

export function recordingOutputHeight({ fullViewportWidth, fullViewportHeight }: RecordingViewport) {
  if (!hasPositiveDimensions(fullViewportWidth, fullViewportHeight)) {
    throw new Error('Chrome did not provide valid page viewport dimensions. Realign the page and try again.');
  }
  return Math.max(2, Math.round((OUTPUT_WIDTH * fullViewportHeight / fullViewportWidth) / 2) * 2);
}

export function captureRequestSize({ captureViewportWidth, captureViewportHeight }: RecordingViewport) {
  if (!hasPositiveDimensions(captureViewportWidth, captureViewportHeight)) {
    throw new Error('Chrome did not provide valid captured page dimensions. Realign the page and try again.');
  }
  const scale = Math.min(OUTPUT_WIDTH / captureViewportWidth, OUTPUT_WIDTH / captureViewportHeight);
  return {
    width: Math.max(2, Math.round((captureViewportWidth * scale) / 2) * 2),
    height: Math.max(2, Math.round((captureViewportHeight * scale) / 2) * 2),
  };
}

export function capturedPageRect(
  frameWidth: number,
  frameHeight: number,
  { captureViewportWidth, captureViewportHeight }: RecordingViewport,
) {
  if (!hasPositiveDimensions(frameWidth, frameHeight) || !hasPositiveDimensions(captureViewportWidth, captureViewportHeight)) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const pageAspect = captureViewportWidth / captureViewportHeight;
  const frameAspect = frameWidth / frameHeight;
  if (frameAspect > pageAspect) {
    const width = frameHeight * pageAspect;
    return { x: (frameWidth - width) / 2, y: 0, width, height: frameHeight };
  }
  const height = frameWidth / pageAspect;
  return { x: 0, y: (frameHeight - height) / 2, width: frameWidth, height };
}

export function fit(sourceWidth: number, sourceHeight: number, paneX: number, paneWidth: number, outputHeight = OUTPUT_HEIGHT) {
  if (sourceWidth <= 0 || sourceHeight <= 0 || paneWidth <= 0) return { x: paneX, y: 0, width: 0, height: 0 };
  const scale = Math.min(paneWidth / sourceWidth, outputHeight / sourceHeight);
  const width = sourceWidth * scale, height = sourceHeight * scale;
  return { x: paneX + (paneWidth - width) / 2, y: (outputHeight - height) / 2, width, height };
}
export function panes(layout: Layout, width = OUTPUT_WIDTH) {
  const fraction = layouts.find((item) => item.value === layout)!.fraction;
  const slidesWidth = Math.round(width * fraction);
  return { slides: { x: 0, width: slidesWidth }, camera: { x: slidesWidth, width: width - slidesWidth } };
}
