const loadMediabunny = () => import('./vendor/mediabunny.mjs');

// Keep container inspection lazy for pages that never upload or record video,
// and guarantee that every opened Mediabunny input is released.
export async function inspectVideoBlob(blob, inspect, {loadModule = loadMediabunny} = {}) {
  const {Input, BlobSource, ALL_FORMATS} = await loadModule();
  const input = new Input({source: new BlobSource(blob), formats: ALL_FORMATS});
  try {
    const track = await input.getPrimaryVideoTrack();
    return await inspect({input, track});
  } finally {
    input.dispose();
  }
}
