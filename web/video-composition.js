export const FRAME_RATE = 30;
const even = value => Math.max(2, Math.round(value / 2) * 2);

// Capture the saved final form for one export. Private notes and playback
// position never enter the renderer; visible captions and media do.
export function videoComposition(submission, assets, library, resolveMedia = id => ({url: `/media/${id}`})) {
  const media = id => {
    const asset = assets.get(id);
    if (!asset) throw new Error('A video needed for this review is unavailable.');
    const trimStart = Number(asset.trim_start) || 0;
    const trimEnd = Number(asset.trim_end) || Number(asset.duration) || 0;
    return {id, ...resolveMedia(id), duration: Math.max(0, trimEnd - trimStart),
      sourceDuration: asset.duration, trimStart, trimEnd, width: asset.width, height: asset.height};
  };
  const subtitle = id => (library.find(entry => entry.id === id)?.description || '').trim();
  return {
    id: submission.id,
    student: media(submission.asset_id),
    feedback: submission.feedback.filter(item => item.note?.trim() || item.clips?.length).map(item => {
      const clip = item.clips?.at(-1);
      return {id: item.id, start: item.start, end: item.end, note: (item.note || '').trim(),
        clips: clip ? [{asset_id: clip.asset_id, media: media(clip.asset_id), subtitle: clip.subtitle ?? subtitle(clip.library_id)}] : []};
    }),
    correction: submission.correction?.asset_id ? {media: media(submission.correction.asset_id),
      subtitle: (submission.correction.note || '').trim() || submission.correction.subtitle || subtitle(submission.correction.library_id)} : null,
  };
}

export const MIN_CAPTION_SECONDS = 2;

export function compositionPlan(composition) {
  const student = composition.student;
  const sourceFrames = Math.max(0, Math.ceil(Math.max(0, Number(student.duration) || 0) * FRAME_RATE - 1e-6));
  const sourceWidth = even(Number(student.width) || 2), sourceHeight = even(Number(student.height) || 2);
  const sourceScale = Math.min(1, 720 / sourceHeight);
  const baseWidth = even(sourceWidth * sourceScale), baseHeight = even(sourceHeight * sourceScale);
  const sections = [], chapters = [];
  let frames = 0, cursor = 0;
  const addSource = target => {
    if (target <= cursor) return;
    const count = target - cursor;
    sections.push({kind: 'source', sourceStart: cursor / FRAME_RATE, sectionStart: frames / FRAME_RATE,
      frames: count, sw: baseWidth, sh: baseHeight, width: baseWidth, height: baseHeight});
    frames += count;
    cursor = target;
  };
  const events = (composition.feedback || []).filter(item => Number.isFinite(Number(item.start)) &&
    (String(item.note || '').trim() || item.clips?.length)).map((item, index) => ({
    item, index, sourceFrame: Math.max(0, Math.min(sourceFrames, Math.round(Number(item.start) * FRAME_RATE)))
  })).sort((a, b) => a.sourceFrame - b.sourceFrame || a.index - b.index);
  for (const event of events) {
    addSource(event.sourceFrame);
    const item = event.item, teacher = item.clips?.[0]?.media || null;
    const caption = String(item.clips?.[0]?.subtitle || item.note || '').trim();
    const tw = teacher ? even(Number(teacher.width) || 2) : 0;
    const th = teacher ? even(Number(teacher.height) || 2) : 0;
    let sw = baseWidth, sh = baseHeight;
    if (teacher && tw * th < sw * sh) {sw = even(sw * th / sh); sh = th;}
    const length = Math.max(MIN_CAPTION_SECONDS, Number(teacher?.duration) || 0);
    const count = Math.max(1, Math.ceil(length * FRAME_RATE - 1e-6));
    const time = frames / FRAME_RATE;
    sections.push({kind: 'feedback', id: item.id, sourceTime: event.sourceFrame / FRAME_RATE,
      sectionStart: time, frames: count, teacher, caption, sw, sh, tw, th, width: sw + tw,
      height: Math.max(sh, th)});
    chapters.push({id: item.id, time, label: `Feedback ${chapters.length + 1}`});
    frames += count;
  }
  addSource(sourceFrames);
  const tail = composition.correction;
  const tailFrames = tail ? Math.max(1, Math.ceil(Math.max(Number(tail.media.duration) || 0,
    tail.subtitle?.trim() ? MIN_CAPTION_SECONDS : 0) * FRAME_RATE - 1e-6)) : 0;
  if (tailFrames) chapters.push({id: 'correction', time: frames / FRAME_RATE, label: 'Final correction'});
  // Keep the exported frame the same size and aspect ratio as the student video.
  // Wider side-by-side feedback is fitted inside this frame during rendering.
  const width = baseWidth, height = baseHeight;
  return {sections, chapters, width, height, tail, tailFrames, frames: frames + tailFrames,
    duration: (frames + tailFrames) / FRAME_RATE};
}

// Fit the student and teacher images side by side without stretching either or
// increasing the canvas size (which shrinks the normal video during playback).
export function fitFeedbackRow(row, width, height) {
  const scale = Math.min(width / row.width, height / row.height);
  const left = (width - row.width * scale) / 2;
  return {
    student: {x: left, y: (height - row.sh * scale) / 2, width: row.sw * scale, height: row.sh * scale},
    teacher: {x: left + row.sw * scale, y: (height - row.th * scale) / 2,
      width: row.tw * scale, height: row.th * scale}
  };
}

export function formatExportTime(seconds) {
  const ticks = Math.round(Math.max(0, Number(seconds) || 0) * 10);
  const full = Math.floor(ticks / 10), tenths = ticks % 10;
  const hours = Math.floor(full / 3600), minutes = Math.floor(full / 60) % 60, secs = full % 60;
  const clock = `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : Math.floor(full / 60)}:${String(secs).padStart(2, '0')}`;
  return clock + (tenths ? `.${tenths}` : '');
}

// Burn a subtitle-style chapter index directly onto the existing video pixels.
export function drawFeedbackAt(context, chapters, seconds, width, height) {
  if (!chapters?.length) return;
  const font = Math.max(12, Math.min(20, Math.round(Math.min(width, height) * .025)));
  const lineHeight = Math.ceil(font * 1.35);
  const margin = Math.max(8, Math.round(font * .5));
  const maxRows = Math.min(7, Math.max(1, Math.floor(height * .32 / lineHeight) - 2));
  let active = 0;
  for (let i = 0; i < chapters.length; i++) if (chapters[i].time <= seconds + .00001) active = i;
  const first = Math.max(0, Math.min(active - 2, chapters.length - maxRows));
  const visible = chapters.slice(first, first + maxRows);
  context.save();
  context.textBaseline = 'top';
  context.textAlign = 'left';
  context.lineJoin = 'round';
  context.lineWidth = Math.max(2, font * .18);
  context.font = 'bold ' + font + 'px Arial, sans-serif';
  const drawLine = (label, row, color = '#fff') => {
    const x = margin, y = margin + row * lineHeight;
    context.strokeStyle = 'rgba(0, 0, 0, .95)';
    context.fillStyle = color;
    context.strokeText(label, x, y);
    context.fillText(label, x, y);
  };
  drawLine('Feedback at', 0);
  context.font = font + 'px Arial, sans-serif';
  visible.forEach((chapter, i) => {
    const index = first + i;
    drawLine(String(index + 1).padStart(2, '0') + '  ' + formatExportTime(chapter.time),
      i + 1, index === active && seconds >= chapter.time ? '#bdf7cd' : '#fff');
  });
  if (chapters.length > visible.length) {
    context.font = Math.max(11, font - 2) + 'px Arial, sans-serif';
    drawLine((first + 1) + '–' + (first + visible.length) + ' of ' + chapters.length,
      visible.length + 1, '#d4d9d7');
  }
  context.restore();
}

export function wrapCaption(context, text, width) {
  const lines = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && context.measureText(line + ' ' + word).width <= width) {line += ' ' + word; continue;}
      if (line) {lines.push(line); line = '';}
      for (const character of word) {
        if (line && context.measureText(line + character).width > width) {lines.push(line); line = '';}
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function drawCaption(context, text, width, height, timestamp = false) {
  if (!text) return;
  let font = Math.max(16, Math.round(height * .045));
  const margin = Math.min(24, width * .04), available = Math.max(1, width - margin * 2 - 8);
  let lines;
  do {
    context.font = `${font}px Arial, sans-serif`;
    lines = wrapCaption(context, text, available);
    if (lines.length * font * 1.25 < height * (timestamp ? .25 : .65) || font <= 8) break;
    font--;
  } while (true);
  const lineHeight = font * 1.25;
  const top = timestamp ? margin : Math.max(margin, height - margin - lines.length * lineHeight);
  context.textBaseline = 'top'; context.textAlign = timestamp ? 'left' : 'center';
  context.lineJoin = 'round'; context.lineWidth = Math.max(2, font * .12);
  lines.forEach((line, index) => {
    const x = timestamp ? margin : width / 2, y = top + index * lineHeight;
    context.strokeStyle = '#000'; context.fillStyle = '#fff';
    context.strokeText(line, x, y); context.fillText(line, x, y);
  });
}
