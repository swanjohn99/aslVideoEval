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
  const width = Math.max(2, ...sections.map(row => row.width), tail ? even(tail.media.width) : 2);
  const height = Math.max(2, ...sections.map(row => row.height), tail ? even(tail.media.height) : 2);
  return {sections, chapters, width, height, tail, tailFrames, frames: frames + tailFrames,
    duration: (frames + tailFrames) / FRAME_RATE};
}

export function formatExportTime(seconds) {
  const ticks = Math.round(Math.max(0, Number(seconds) || 0) * 10);
  const full = Math.floor(ticks / 10), tenths = ticks % 10;
  const hours = Math.floor(full / 3600), minutes = Math.floor(full / 60) % 60, secs = full % 60;
  const clock = `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : Math.floor(full / 60)}:${String(secs).padStart(2, '0')}`;
  return clock + (tenths ? `.${tenths}` : '');
}

export function drawFeedbackAct(context, chapters, seconds, width, height) {
  if (!chapters?.length) return;
  const font = Math.max(14, Math.min(26, Math.round(height * .027)));
  const lineHeight = Math.ceil(font * 1.4);
  const maxRows = Math.min(9, Math.max(3, Math.floor(height * .46 / lineHeight) - 2));
  let active = 0;
  for (let i = 0; i < chapters.length; i++) if (chapters[i].time <= seconds + .00001) active = i;
  const first = Math.max(0, Math.min(active - 2, chapters.length - maxRows));
  const visible = chapters.slice(first, first + maxRows);
  const panelWidth = Math.min(width - 24, Math.max(154, Math.round(font * 12.5)));
  const panelHeight = lineHeight * (visible.length + 1.9);
  const x = 12, y = 12;
  context.save();
  context.fillStyle = 'rgba(0, 0, 0, .78)';
  context.fillRect(x, y, panelWidth, panelHeight);
  context.font = `bold ${font}px Arial, sans-serif`;
  context.textBaseline = 'top';
  context.textAlign = 'left';
  context.fillStyle = '#fff';
  context.fillText('Feedback Act', x + 10, y + 8);
  context.font = `${font}px Arial, sans-serif`;
  visible.forEach((chapter, i) => {
    const index = first + i;
    context.fillStyle = index === active && seconds >= chapter.time ? '#bdf7cd' : '#fff';
    context.fillText(`${String(index + 1).padStart(2, '0')}  ${formatExportTime(chapter.time)}`, x + 10,
      y + 8 + lineHeight * (i + 1));
  });
  if (chapters.length > visible.length) {
    context.font = `${Math.max(11, font - 4)}px Arial, sans-serif`;
    context.fillStyle = '#d4d9d7';
    context.fillText(`${first + 1}–${first + visible.length} of ${chapters.length}`, x + 10,
      y + panelHeight - lineHeight * .6);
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
