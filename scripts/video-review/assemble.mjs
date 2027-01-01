import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, renameSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function readRows(index) {
  return [...index.matchAll(/^\| ([\w-]+) \| ([^|]+?) \| .* \|$/gm)]
    .filter(match => match[2] !== 'Script' && match[2] !== '---')
    .map(([, name, status]) => ({name, status}));
}

const stamp = ms => new Date(ms).toISOString().slice(11, 23).replace('.', ',');
export function offsetSrt(text, offset, count) {
  return text.trim().replace(/^\d+\n(?=\d\d:)/gm, () => ++count + '\n')
    .replace(/(\d\d):(\d\d):(\d\d),(\d\d\d)/g, (_, h, m, s, ms) =>
      stamp(offset + ((+h * 60 + +m) * 60 + +s) * 1000 + +ms));
}

function duration(path) {
  const seconds = Number(execFileSync('ffprobe', ['-v','error','-show_entries','format=duration',
    '-of','default=nw=1:nk=1',path], {encoding:'utf8'}));
  if (!(seconds > 0)) throw Error('Invalid duration');
  return Math.round(seconds * 1000);
}

function assemble(dir) {
  const out = 'review-evidence';
  mkdirSync(out);
  const index = readFileSync(join(dir, 'index.md'), 'utf8');
  const rows = readRows(index);
  if (existsSync(join(dir, 'recorder-export.mp4'))) rows.push({name:'recorder-export', status:'Manual'});
  const inputs = [], filters = [], subtitles = [];
  const report = ['# Review results', '', ...index.split('\n').filter(l => /^(Revision |Prototype |Release )/.test(l)),
    '', 'Open report.html locally to jump to a check. Review visual results manually.', '',
    '| Check | Result | Start |','| --- | --- | --- |'];
  let offset = 0, count = 0;
  for (const {name, status} of rows) {
    const raw = join(dir, name + '.webm');
    const video = existsSync(raw) ? raw : join(dir, name + '.mp4');
    const srt = join(dir, name + '.srt');
    if (!existsSync(video) || (!existsSync(srt) && name !== 'recorder-export')) {
      report.push('| '+name+' | '+status+' | Missing |');
      process.exitCode = 1;
      continue;
    }
    let ms;
    try { ms = duration(video); }
    catch {
      report.push('| '+name+' | '+status+' | Unreadable |');
      process.exitCode = 1;
      continue;
    }
    const cues = existsSync(srt) ? readFileSync(srt,'utf8') : '1\n00:00:00,000 --> '+stamp(ms)+'\nRecorder export';
    subtitles.push(offsetSrt(cues, offset, count));
    count += cues.split(' --> ').length - 1;
    report.push('| '+name+' | '+status+' | ['+stamp(offset)+'](review.mp4#t='+offset/1000+') |');
    const i = filters.length;
    inputs.push('-i',video);
    const frames = Math.max(1, Math.round(ms / 40));
    const caption = video === raw
      ? "pad=iw:ih+80:0:80:color=0x101828,subtitles=" + srt +
        ":force_style='Alignment=6,Fontsize=6,MarginV=6,Outline=1',"
      : '';
    filters.push('['+i+':v]fps=25,tpad=stop_mode=clone:stop_duration=0.1,trim=end_frame='+frames+','+
      caption+'scale=1456:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,'+
      'pad=1456:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v'+i+']');
    offset += frames * 40;
  }
  report.push('', '## Review steps', '');
  for (const cue of subtitles.join('\n\n').split('\n\n')) {
    const [, timing, label] = cue.split('\n');
    if (!label?.startsWith('MANUAL REVIEW REQUIRED')) continue;
    const time = timing.slice(0,12);
    const [h,m,s] = time.replace(',', '.').split(':').map(Number);
    report.push('- ['+time+'](review.mp4#t='+(h*3600+m*60+s)+') '+label.slice(25));
  }
  writeFileSync(join(out,'index.md'),report.join('\n')+'\n');
  const html = report.slice(1).join('\n').replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replace(/\[([^\]]+)\]\((review\.mp4#t=[\d.]+)\)/g,'<a href="$2">$1</a>');
  writeFileSync(join(out,'report.html'), '<!doctype html><meta charset="utf-8"><title>Review results</title><h1>Review results</h1><pre>'+html+'</pre>');
  if (existsSync(join(dir,'browser-suites.log'))) copyFileSync(join(dir,'browser-suites.log'), join(out,'browser-suites.log'));
  if (!filters.length) throw Error('No recorded checks');
  const graph = filters.join(';')+';'+filters.map((_,i)=>'[v'+i+']').join('')+'concat=n='+filters.length+':v=1:a=0[v]';
  const temp = join(dir,'combined.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-xerror','-y',...inputs,'-filter_complex',graph,
    '-map','[v]','-r','25','-c:v','libx264','-preset','veryfast','-crf','21','-movflags','+faststart',temp]);
  if (Math.abs(duration(temp)-offset)>200) throw Error('Incomplete combined video');
  renameSync(temp, join(out,'review.mp4'));
  writeFileSync(join(out,'review.srt'),subtitles.join('\n\n')+'\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) assemble(process.argv[2]);
