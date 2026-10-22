"""Export one silent MP4 with the student and timestamped corrections."""
import re
import tempfile
import unicodedata
from pathlib import Path

from .store import ReviewError

FRAME = 1 / 30
MIN_TEXT_SUBTITLE = 2.0
STUDENT_CRF = 26
TEXT_ONLY_MAX_HEIGHT = 720


def render_video(store, submission, destination):
    if not store.ffmpeg or not store.ffprobe:
        raise ReviewError('FFmpeg and FFprobe are needed to export a combined video. Install them and restart the app.')
    try:
        with tempfile.TemporaryDirectory(prefix='.asl-export-', dir=destination.parent) as directory:
            _render(store, submission, destination, Path(directory))
    except Exception:
        destination.unlink(missing_ok=True)
        raise


def _render(store, submission, destination, temporary):
    """Render feedback independently so nearby responses cannot interrupt each other."""
    feedback = sorted((item for item in submission['feedback']
                       if (item.get('note') or '').strip() or item.get('clips')),
                      key=lambda item: item['start'])
    if not feedback or (_correction_asset(store, submission) and not any(item.get('clips') for item in feedback)):
        return _render_section(store, submission, destination, temporary)
    sections = []
    prepared = {}  # Reuse student preparation across sections with matching dimensions.
    for index, item in enumerate(feedback):
        folder = temporary / f'section-{index}'
        folder.mkdir()
        path = folder / 'section.mp4'
        _render_section(store, {**submission, 'feedback': [item], 'correction': None}, path, folder, prepared)
        sections.append(path)
    if submission.get('correction'):
        folder = temporary / 'correction'
        folder.mkdir()
        path = folder / 'section.mp4'
        _render_section(store, {**submission, 'feedback': []}, path, folder, prepared)
        sections.append(path)
    infos = [store.probe(path) for path in sections]
    width = max(int(info['width']) for info in infos)
    height = max(int(info['height']) for info in infos)
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y']
    filters = []
    for index, path in enumerate(sections):
        args.extend(['-i', str(path)])
        filters.append(f'[{index}:v]pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,setpts=PTS-STARTPTS[s{index}]')
    filters.append(''.join(f'[s{index}]' for index in range(len(sections))) +
                   f'concat=n={len(sections)}:v=1:a=0[out]')
    timestamp_cues, cursor = [], 0.0
    for item, info in zip(feedback, infos):
        timestamp_cues.append({'start': cursor, 'end': cursor + info['duration'],
                               'text': _feedback_timestamp(item), 'timestamp': True})
        cursor += info['duration']
    ass_path = _write_ass(timestamp_cues, width, height, directory=temporary)
    filters.append(f'[out]subtitles={_ass_filter_path(ass_path)}[stamped]')
    args.extend(['-filter_complex_threads', '1', '-filter_complex', ';'.join(filters),
                 '-map', '[stamped]', '-an', '-c:v', 'libx264', '-preset', 'veryfast',
                 '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
                 '-threads', '2', str(destination)])
    if store.command(args, max(600, sum(info['duration'] for info in infos) * 20)).returncode:
        raise ReviewError('Combined video export failed. Original videos and feedback remain saved.')
    if store.probe(destination)['duration'] <= 0:
        raise ReviewError('FFmpeg did not produce a playable export.')


def _feedback_timestamp(item):
    def stamp(value):
        minutes, seconds = divmod(max(0, int(float(value))), 60)
        return f'{minutes}:{seconds:02d}'
    start, end = float(item['start']), float(item['end'])
    return f'{stamp(start)} – {stamp(end)}' if end > start else stamp(start)


def _render_section(store, submission, destination, temporary, prepared=None):
    source = store.media_path(submission['asset_id'])
    info = store.probe(source)
    width, height = int(info['width']) // 2 * 2, int(info['height']) // 2 * 2
    student_width, student_height = width, height
    duration = info['duration']
    if width < 2 or height < 2 or duration <= 0:
        raise ReviewError('The student video has no usable dimensions or duration.')
    subtitles = _library_subtitles(store)
    responses = []
    for item in sorted((row for row in submission['feedback'] if row.get('clips')), key=lambda row: row['start']):
        media = _clip_media(store, (item.get('clips') or [])[-1:], subtitles)
        if media:
            responses.append((item, media))
    correction = _correction_asset(store, submission)
    if correction and not responses:
        note = _linked_subtitle(submission.get('correction') or {}, subtitles)
        cues = _resolve_cues(_single_cue(0, correction['duration'], note, 0), correction['duration'])
        _encode_file(store, correction, destination, cues=cues)
        return
    if not responses and not correction and height > TEXT_ONLY_MAX_HEIGHT:
        # Downsize the student picture before compression and subtitle rendering.
        # Captions are drawn at the export resolution, never scaled down with it.
        student_width = width = max(2, round(width * TEXT_ONLY_MAX_HEIGHT / height / 2) * 2)
        student_height = height = TEXT_ONLY_MAX_HEIGHT
    first_feedback = min((float(item['start']) for item in submission['feedback']
                          if (item.get('note') or '').strip() or item.get('clips')), default=0.0)
    export_start = max(0.0, first_feedback - 3.0)
    holds, placements = _schedule(responses, duration)
    for place in placements:
        teacher = store.probe(place['path'])
        place['layout'] = _pair_layout(student_width, student_height, teacher['width'], teacher['height'])
    if placements:
        width = max(place['layout'][0] + place['layout'][2] for place in placements)
        height = max(max(place['layout'][1], place['layout'][3]) for place in placements)
    if correction:
        width, height = max(width, correction['width']), max(height, correction['height'])
    feedback_ends = [place['out_start'] + place['visible'] for place in placements]
    feedback_ends.extend(
        _student_output(holds, feedback_note_end(float(item['start']), float(item['end'])))
        for item in submission['feedback'] if (item.get('note') or '').strip() and not item.get('clips'))
    output_duration = max(feedback_ends, default=duration)
    cues = _build_subtitle_cues(submission, duration, holds, placements, output_duration, correction, subtitles)
    timeline_holds = list(holds)
    tail = output_duration - (duration + sum(hold['duration'] for hold in holds))
    if tail > 1e-4:
        timeline_holds.append({'time': duration, 'duration': tail})
    total = output_duration + (correction['duration'] if correction else 0)
    # Compress only the student picture before compositing each section.
    # Every exported MP4 is video-only.
    prepared = {} if prepared is None else prepared
    key = (student_width, student_height)
    student = prepared.get(key)
    if student is None:
        student = temporary / 'student.mp4'
        _encode_student(store, source, student, student_width, student_height, duration)
        prepared[key] = student
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(student)]
    for place in placements:
        args.extend(['-i', str(place['path'])])
    if correction:
        args.extend(['-i', str(correction['path'])])
    filters = []
    if timeline_holds:
        segments = _student_segments(duration, timeline_holds)
        filters.extend(_timeline_filters(student_width, student_height, duration, segments))
    else:
        filters.append(f'[0:v]scale={student_width}:{student_height},setsar=1,fps=30,setpts=PTS-STARTPTS,format=yuv420p[left]')
    video = 'left'
    if placements:
        filters.extend(_pair_filters(width, height, placements))
        video = f'base{len(placements)}'
    ass_path = None
    if correction:
        filters.extend(_tail_filters(1 + len(placements), width, height, output_duration, video, correction))
        video = 'final'
    if cues:
        ass_path = _write_ass(cues, width, height, directory=temporary)
        filters.append(f'[{video}]subtitles={_ass_filter_path(ass_path)}[subbed]')
        video = 'subbed'
    args.extend(['-filter_complex_threads', '1', '-filter_complex', ';'.join(filters), '-map', f'[{video}]', '-an'])
    if export_start:
        args.extend(['-ss', f'{export_start:.6f}'])
    if not correction:
        args.extend(['-t', f'{output_duration - export_start:.6f}'])
    args.extend(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'])
    args.extend(['-movflags', '+faststart', '-threads', '2', str(destination)])
    try:
        result = store.command(args, max(600, total * 20))
    finally:
        if ass_path:
            ass_path.unlink(missing_ok=True)
    if result.returncode:
        raise ReviewError('Combined video export failed. Original videos and feedback remain saved.')
    exported = store.probe(destination)
    if exported['duration'] <= 0:
        raise ReviewError('FFmpeg did not produce a playable export.')


def _encode_student(store, source, destination, width, height, duration):
    # A browser holds the last picture when audio outlasts the video track.
    # Preserve that picture through the media duration before sampling holds;
    # otherwise a late correction can get an empty student stream and disappear.
    picture = (f'scale={width}:{height},setsar=1,setpts=PTS-STARTPTS,fps=30,'
               f'tpad=stop_mode=clone:stop_duration={duration:.6f},trim=duration={duration:.6f}')
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(source),
            '-map', '0:v:0', '-an', '-vf', picture,
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', str(STUDENT_CRF),
            '-pix_fmt', 'yuv420p', '-threads', '2', str(destination)]
    result = store.command(args, max(600, duration * 20))
    if result.returncode:
        raise ReviewError('Student video preparation failed. Original videos and feedback remain saved.')


def _library_subtitles(store):
    library = store.read()['state'].get('library') or []
    return {entry['id']: (entry.get('description') or '').strip() for entry in library}


def _clip_media(store, clips, subtitles=None):
    subtitles = subtitles or {}
    media = []
    for clip in clips:
        path = store.media_path(clip['asset_id'])
        info = store.probe(path)
        if info['duration'] <= 0:
            continue
        if not info['width'] or not info['height']:
            raise ReviewError('A correction video has no usable dimensions.')
        library_id = clip.get('library_id') if isinstance(clip.get('library_id'), str) else ''
        media.append((path, info, subtitles.get(library_id, '')))
    return media


def _media_row(row):
    if len(row) >= 3:
        return row[0], row[1], row[2] or ''
    return row[0], row[1], ''


def _schedule(responses, duration):
    """Place each correction on the output clock. Time past a marked end becomes one student-frame hold."""
    holds, placements = [], []
    for index, (item, media) in enumerate(responses):
        start = float(item['start'])
        section_end = min(float(item['end']), duration)
        nxt = float(responses[index + 1][0]['start']) if index + 1 < len(responses) else None
        interrupted = nxt is not None and nxt < section_end - 1e-4
        window_end = min(nxt, section_end) if interrupted else section_end
        window_end = max(window_end, start)
        window = max(0.0, window_end - start)
        offset = overflow = 0.0
        group = []
        for clip_index, row in enumerate(media):
            path, info, subtitle = _media_row(row)
            dur = float(info['duration'])
            last = clip_index == len(media) - 1
            if interrupted:
                if offset >= window - 1e-4:
                    break
                play, pad = min(dur, window - offset), 0.0
                if last and offset + dur < window - 1e-4:
                    play, pad = dur, window - (offset + dur)
                if play + pad > 1e-4:
                    group.append({'path': path, 'basis': 'student', 'student_start': start + offset, 'visible': play + pad, 'pad': pad, 'subtitle': subtitle, 'item': item})
                offset += dur
            elif offset >= window - 1e-4:
                group.append({'path': path, 'basis': 'freeze', 'freeze_offset': offset - window, 'visible': dur, 'pad': 0.0, 'subtitle': subtitle, 'item': item})
                overflow += dur
                offset += dur
            elif offset + dur > window + 1e-4:
                group.append({'path': path, 'basis': 'student', 'student_start': start + offset, 'visible': dur, 'pad': 0.0, 'subtitle': subtitle, 'item': item})
                overflow += offset + dur - window
                offset += dur
            else:
                pad = window - (offset + dur) if last and offset + dur < window - 1e-4 else 0.0
                group.append({'path': path, 'basis': 'student', 'student_start': start + offset, 'visible': dur + pad, 'pad': pad, 'subtitle': subtitle, 'item': item})
                offset += dur
        if overflow >= FRAME:
            holds.append({'time': min(window_end, duration), 'duration': overflow})
            for place in group:
                if place['basis'] == 'freeze':
                    place['hold_index'] = len(holds) - 1
            placements.extend(group)
        elif overflow > 0:
            for place in group:
                if place['basis'] == 'freeze':
                    continue
                end = place['student_start'] + place['visible'] - place['pad']
                if end > window_end + 1e-4:
                    visible = window_end - place['student_start']
                    if visible <= 1e-4:
                        continue
                    place = {**place, 'visible': visible, 'pad': 0.0, 'item': item}
                if place['visible'] > 1e-4:
                    placements.append(place)
        else:
            placements.extend(group)
    for place in placements:
        if place['basis'] == 'freeze':
            place['out_start'] = _hold_output(holds, place['hold_index']) + place['freeze_offset']
        else:
            place['out_start'] = _student_output(holds, place['student_start'])
    return holds, placements


def _student_output(holds, student_time):
    return student_time + sum(hold['duration'] for hold in holds if hold['time'] <= student_time + 1e-6)


def _hold_output(holds, index):
    return holds[index]['time'] + sum(hold['duration'] for hold in holds[:index])


def _student_segments(duration, holds):
    segments, cursor = [], 0.0
    for hold in holds:
        at = min(max(float(hold['time']), 0.0), duration)
        if at > cursor + 1e-4:
            segments.append(('play', cursor, at))
            cursor = at
        segments.append(('freeze', at, float(hold['duration'])))
    if duration > cursor + 1e-4:
        segments.append(('play', cursor, duration))
    return segments


def _timeline_filters(width, height, duration, segments, input_index=0):
    filters = [f'[{input_index}:v]scale={width}:{height},setsar=1,fps=30,format=yuv420p,split={len(segments)}'
               + ''.join(f'[src{index}]' for index in range(len(segments)))]
    for index, segment in enumerate(segments):
        if segment[0] == 'play':
            filters.append(f'[src{index}]trim=start={segment[1]:.6f}:end={segment[2]:.6f},setpts=PTS-STARTPTS[v{index}]')
            continue
        at, hold = segment[1], segment[2]
        sample = min(at, max(0.0, duration - FRAME))
        # Select a frame by index. Decimal start/end times can round to the
        # same 30 fps timestamp (e.g. 8.45-8.483333), yielding an empty hold.
        sample_frame = int(sample / FRAME + 1e-6)
        filters.append(
            f'[src{index}]trim=start_frame={sample_frame}:end_frame={sample_frame + 1},setpts=PTS-STARTPTS,'
            f'tpad=stop_mode=clone:stop_duration={max(0.0, hold - FRAME):.6f},'
            f'trim=duration={hold:.6f},setpts=PTS-STARTPTS[v{index}]')
    filters.append(''.join(f'[v{index}]' for index in range(len(segments))) + f'concat=n={len(segments)}:v=1:a=0,format=yuv420p[left]')
    return filters


def _correction_asset(store, submission):
    correction = submission.get('correction') or {}
    if not isinstance(correction, dict) or not correction.get('asset_id'):
        return None
    path = store.media_path(correction['asset_id'])
    info = store.probe(path)
    if info['duration'] <= 0 or not info['width'] or not info['height']:
        raise ReviewError('A correction video has no usable dimensions.')
    return {'path': path, 'duration': float(info['duration']),
            'width': (int(info['width']) + 1) // 2 * 2, 'height': (int(info['height']) + 1) // 2 * 2}


def feedback_note_end(start, end, planned_end=None):
    marked = end if end > start else start
    baseline = planned_end if planned_end is not None else marked
    return max(baseline, start + MIN_TEXT_SUBTITLE)


def _public_note(source):
    if not isinstance(source, dict):
        return ''
    return (source.get('note') or '').strip()


def _linked_subtitle(source, subtitles):
    if not isinstance(source, dict):
        return ''
    if 'note' in source:
        return _public_note(source)
    library_id = source.get('library_id')
    if not isinstance(library_id, str):
        return ''
    return (subtitles.get(library_id) or '').strip()


def _single_cue(start, duration, text, priority):
    if not text or duration <= 0:
        return []
    return [{'start': start, 'end': start + duration, 'text': text, 'priority': priority}]


def _build_subtitle_cues(submission, student_duration, holds, placements, program_duration, correction, subtitles=None):
    subtitles = subtitles or {}
    raw = []
    for place in placements:
        item = place.get('item') or {}
        text = _public_note(item) or (place.get('subtitle') or '').strip()
        if not text:
            continue
        raw.extend(_single_cue(place['out_start'], place['visible'], text, float(item.get('start', 0))))
    for item in sorted(submission.get('feedback') or [], key=lambda row: row.get('start', 0)):
        text = _public_note(item)
        if not text or item.get('clips'):
            continue
        start = float(item.get('start', 0))
        end = feedback_note_end(start, float(item.get('end', start)))
        out_start = _student_output(holds, start)
        out_end = _student_output(holds, end)
        raw.extend(_single_cue(out_start, max(0.0, out_end - out_start), text, start))
    if correction:
        text = _linked_subtitle(submission.get('correction') or {}, subtitles)
        raw.extend(_single_cue(program_duration, correction['duration'], text, program_duration + 1))
    export_end = program_duration + (correction['duration'] if correction else 0)
    return _resolve_cues(raw, export_end)


def _resolve_cues(raw, export_end):
    if not raw:
        return []
    boundaries = {0.0, export_end}
    for cue in raw:
        boundaries.add(max(0.0, cue['start']))
        boundaries.add(min(export_end, cue['end']))
    points = sorted(boundaries)
    merged = []
    for index in range(len(points) - 1):
        start, end = points[index], points[index + 1]
        if end - start <= 1e-6:
            continue
        sample = (start + end) / 2
        active = [cue for cue in raw if cue['start'] <= sample + 1e-6 < cue['end']]
        if not active:
            continue
        winner = max(active, key=lambda cue: cue['priority'])
        piece = {'start': start, 'end': end, 'text': winner['text']}
        if merged and merged[-1]['text'] == piece['text'] and abs(merged[-1]['end'] - piece['start']) <= 1e-6:
            merged[-1]['end'] = piece['end']
        else:
            merged.append(piece)
    return merged


def _ass_escape(text):
    return re.sub(r'([\\{}])', r'\\\1', text.replace('\r\n', '\n').replace('\r', '\n')).replace('\n', r'\N')


def _wrap_long_words(text, width, font_size):
    # libass wraps at spaces, but clips a word wider than the picture. Insert
    # hard breaks only inside oversized words, using the final caption width.
    # Pillow is optional; without it, a conservative em budget keeps export
    # independent of Python imaging packages, including on portable installs.
    try:
        from PIL import ImageFont
        font = ImageFont.truetype('Arial.ttf', font_size)
    except (ImportError, OSError):
        font = None

    def measure(value):
        if font is not None:
            return font.getlength(value)
        return font_size * sum(0 if unicodedata.combining(char) else
                               2 if unicodedata.east_asian_width(char) in 'WF' else 1
                               for char in value)

    def wrap(match):
        word = match.group()
        if measure(word) <= width:
            return word
        clusters = []
        for char in word:
            if clusters and (unicodedata.category(char).startswith('M') or
                             char == '\u200d' or clusters[-1].endswith('\u200d')):
                clusters[-1] += char
            else:
                clusters.append(char)
        lines, line = [], ''
        for cluster in clusters:
            if line and measure(line + cluster) > width:
                lines.append(line)
                line = ''
            line += cluster
        lines.append(line)
        return '\n'.join(lines)

    return re.sub(r'\S+', wrap, text)


def _write_ass(cues, width, height, directory=None):
    margin = max(16, int(height * 0.04))
    font = max(16, int(height * 0.045))
    header = (
        '[Script Info]\nScriptType: v4.00+\nPlayResX: %d\nPlayResY: %d\nWrapStyle: 0\n\n'
        '[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, '
        'Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, '
        'MarginL, MarginR, MarginV, Encoding\n'
        'Style: Default,Arial,%d,&H00FFFFFF,&H000000FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,3,2,0,2,24,24,%d,1\n\n'
        '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
    ) % (width, height, font, margin)
    lines = []
    for cue in cues:
        text = _wrap_long_words(cue['text'], max(1, width - 48 - 4), font)
        lines.append('Dialogue: 0,%s,%s,Default,,0,0,0,,%s\n' % (
            _ass_time(cue['start']), _ass_time(cue['end']),
            (r'{\an7\pos(12,12)}' if cue.get('timestamp') else '') + _ass_escape(text)))
    handle = tempfile.NamedTemporaryFile('w', encoding='utf-8', suffix='.ass', dir=directory, delete=False, newline='\n')
    try:
        handle.write(header + ''.join(lines))
        handle.close()
        return Path(handle.name)
    except Exception:
        handle.close()
        Path(handle.name).unlink(missing_ok=True)
        raise


def _ass_time(seconds):
    whole = int(seconds)
    centis = int(round((seconds - whole) * 100))
    if centis >= 100:
        whole += 1
        centis = 0
    minutes, second = divmod(whole, 60)
    hours, minute = divmod(minutes, 60)
    return f'{hours:d}:{minute:02d}:{second:02d}.{centis:02d}'


def _ass_filter_path(path):
    # FFmpeg parses filter options and then the filter graph. Escape for both
    # passes; a quoted path loses apostrophes in directory names.
    value = str(path.resolve()).replace('\\', '/')
    for special in ("\\':", "\\'[],;"):
        value = ''.join('\\' + char if char in special else char for char in value)
    return value


def _encode_file(store, media, destination, cues=None):
    if media['width'] < 2 or media['height'] < 2:
        raise ReviewError('A correction video has no usable dimensions.')
    ass_path = None
    video_filter = f"scale={media['width']}:{media['height']},setsar=1,format=yuv420p"
    if cues:
        ass_path = _write_ass(cues, media['width'], media['height'], directory=destination.parent)
        video_filter += f",subtitles={_ass_filter_path(ass_path)}"
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(media['path']),
            '-vf', video_filter, '-map', '0:v:0', '-an']
    args.extend(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
                 '-movflags', '+faststart', '-threads', '2', str(destination)])
    try:
        result = store.command(args, max(600, media['duration'] * 20))
    finally:
        if ass_path:
            ass_path.unlink(missing_ok=True)
    if result.returncode:
        raise ReviewError('Combined video export failed. Original videos and feedback remain saved.')
    exported = store.probe(destination)
    if exported['duration'] <= 0:
        raise ReviewError('FFmpeg did not produce a playable export.')


def _pair_layout(student_width, student_height, teacher_width, teacher_height):
    """Keep the teacher native; match heights only when it has fewer pixels."""
    teacher_pixels = int(teacher_width) * int(teacher_height)
    teacher_width, teacher_height = (int(teacher_width) + 1) // 2 * 2, (int(teacher_height) + 1) // 2 * 2
    if teacher_pixels < student_width * student_height:
        student_width = max(2, round(student_width * teacher_height / student_height / 2) * 2)
        student_height = teacher_height
    return student_width, student_height, teacher_width, teacher_height


def _fit(width, height):
    return (f'scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
            f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p')


def _pair_filters(width, height, placements):
    count = len(placements)
    filters = [f'[left]split={count + 1}' + ''.join(f'[p{index}]' for index in range(count)) + '[full]',
               f'[full]{_fit(width, height)}[base0]']
    for index, place in enumerate(placements):
        start, visible = place['out_start'], place['visible']
        end = start + visible
        sw, sh, tw, th = place['layout']
        pair_height = max(sh, th)
        student_fit = f'scale={sw}:{sh},pad={sw}:{pair_height}:0:(oh-ih)/2,setsar=1,fps=30,format=yuv420p'
        teacher_fit = f'pad={tw}:{pair_height}:0:(oh-ih)/2,setsar=1,fps=30,format=yuv420p'
        filters.append(
            f'[p{index}]trim=start={start:.6f}:end={end:.6f},setpts=PTS-STARTPTS,'
            f'{student_fit},'
            f'tpad=stop_mode=clone:stop_duration={visible:.6f},trim=duration={visible:.6f},setpts=PTS-STARTPTS[s{index}]')
        filters.append(
            f'[{index + 1}:v]{teacher_fit},'
            f"tpad=stop_mode=clone:stop_duration={place['pad']:.6f},trim=duration={visible:.6f},setpts=PTS-STARTPTS[c{index}]")
        output = f'base{index + 1}'
        filters.append(
            f'[s{index}][c{index}]hstack=inputs=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,'
            f'setpts=PTS-STARTPTS+{start:.6f}/TB[pair{index}]')
        filters.append(f'[base{index}][pair{index}]overlay=x=0:y=0:eof_action=pass:repeatlast=0:'
                       f"enable='gte(t,{start:.6f})*lt(t,{end:.6f})'[{output}]")
    return filters


def _tail_filters(input_index, width, height, program_duration, video, correction):
    return [
        f'[{video}]trim=duration={program_duration:.6f},setpts=PTS-STARTPTS[program]',
        f'[{input_index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
        f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,'
        f"trim=duration={correction['duration']:.6f},setpts=PTS-STARTPTS[tailv]",
        '[program][tailv]concat=n=2:v=1:a=0[final]',
    ]
