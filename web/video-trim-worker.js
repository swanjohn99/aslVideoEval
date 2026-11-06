import {Input, BlobSource, ALL_FORMATS, Output, Mp4OutputFormat, BufferTarget, Conversion} from './vendor/mediabunny.mjs';

self.onmessage = async ({data: {blob, start, end}}) => {
  const input = new Input({source: new BlobSource(blob), formats: ALL_FORMATS});
  let output;
  try {
    const target = new BufferTarget();
    output = new Output({format: new Mp4OutputFormat({fastStart: 'in-memory'}), target});
    const conversion = await Conversion.init({input, output, trim: {start, end},
      video: {codec: 'avc'}, audio: {discard: true}});
    if (!conversion.isValid) console.warn('Recording conversion unavailable:', conversion.discardedTracks.map(track => track.reason));
    if (!conversion.isValid) throw new Error('This browser cannot decode or trim this recording. Use current Chrome or Edge with support for its video format.');
    await conversion.execute();
    self.postMessage({buffer: target.buffer}, [target.buffer]);
  } catch (error) {
    await output?.cancel().catch(() => {});
    self.postMessage({error: error.message});
  } finally {input.dispose();}
};
