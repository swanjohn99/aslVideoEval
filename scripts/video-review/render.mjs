import {execFileSync} from 'node:child_process';
import {writeFile, stat} from 'node:fs/promises';
import {join} from 'node:path';

export function stamp(ms) {
  return new Date(ms).toISOString().slice(11, 23).replace('.', ',');
}

function duration(path) {
  const result = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=nw=1:nk=1', path], {encoding: 'utf8'});
  const ms = Math.round(Number(result) * 1000);
  if (!(ms > 0)) throw Error('Missing recording duration');
  return ms;
}

function overlay(cues) {
  const font = process.platform === 'darwin' ? '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
    : '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
  const label = 'drawtext=fontfile=' + font + ':fontcolor=white:expansion=none:x=24';
  const filters = ['pad=iw+16:ih+80:8:72:color=0x101828',
    label + ":fontsize=21:y=12:text='MANUAL REVIEW REQUIRED'"];
  for (const cue of cues.filter(item => item.review)) {
    const when = ":enable='between(t," + cue.start / 1000 + ',' + cue.end / 1000 + ")'";
    filters.push('drawbox=x=0:y=64:w=iw:h=ih-64:color=0xff243c:t=8' + when,
      label + ":fontsize=18:y=39:text='" + cue.text + "'" + when);
  }
  return filters.join(',');
}

// Playwright appends up to one second of the last frame at shutdown.
// Keep original event offsets and trim only that tail, never stretch cues.
export function timeline(events, elapsed, recorded) {
  if (!events.length || recorded < elapsed - 250) throw Error('Truncated recording');
  const length = Math.min(elapsed, recorded);
  const cues = events.map((event, i) => ({
    ...event, end: events[i + 1]?.start ?? length
  }));
  if (cues.some(cue => cue.end <= cue.start)) throw Error('Incomplete captions');
  const srt = cues.map(({start, end, text, review}, i) =>
    [i + 1, stamp(start) + ' --> ' + stamp(end), (review ? 'MANUAL REVIEW REQUIRED · ' : '') + text].join('\n')
  ).join('\n\n') + '\n';
  return {length, cues, srt};
}

export async function publish(raw, directory, name, events, elapsed) {
  const {length, cues, srt} = timeline(events, elapsed, duration(raw));
  const video = join(directory, name + '.webm');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-y', '-i', raw,
    '-t', String(length / 1000), '-an', '-vf', overlay(cues), '-c:v', 'libvpx-vp9', '-deadline', 'realtime',
    '-cpu-used', '5', '-b:v', '0', '-crf', '28', video]);
  if (Math.abs(duration(video) - length) > 150) throw Error('Incomplete encoded video');
  await writeFile(join(directory, name + '.srt'), srt);
  return {length, bytes: (await stat(video)).size, intervals: cues.filter(cue => cue.review)};
}
