"""Export one MP4. The student fills the frame except while a timestamped correction is showing."""
import re
import tempfile
from pathlib import Path

from .store import ReviewError

FRAME = 1 / 30
MIN_TEXT_SUBTITLE = 2.0
STUDENT_CRF = 26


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
    first_feedback = min((float(item['start']) for item in submission['feedback']
                          if (item.get('note') or '').strip() or item.get('clips')), default=0.0)
    export_start = max(0.0, first_feedback - 2.0)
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
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(source)]
    for place in placements:
        args.extend(['-i', str(place['path'])])
    if correction:
        args.extend(['-i', str(correction['path'])])
    # Compress only the student picture before compositing. Keep audio on the
    # original input, and let teacher clips reach the final encoder directly.
    student = temporary / 'student.mp4'
    _encode_student(store, source, student, student_width, student_height, duration)
    student_index = 1 + len(placements) + bool(correction)
    args.extend(['-i', str(student)])
    filters = []
    audio_out = None
    if timeline_holds:
        segments = _student_segments(duration, timeline_holds)
        filters.extend(_timeline_filters(student_width, student_height, duration, segments, student_index))
        if _has_audio(store, source):
            filters.extend(_audio_filters(segments))
            audio_out = '[aout]'
    else:
        filters.append(f'[{student_index}:v]scale={student_width}:{student_height},setsar=1,fps=30,setpts=PTS-STARTPTS,format=yuv420p[left]')
    video = 'left'
    if placements:
        filters.extend(_pair_filters(width, height, placements))
        video = f'base{len(placements)}'
    ass_path = None
    if correction:
        filters.extend(_tail_filters(1 + len(placements), width, height, output_duration, video, correction))
        video = 'final'
        if audio_out:
            filters.append(f'{audio_out}atrim=duration={output_duration:.6f},asetpts=PTS-STARTPTS[ahead]')
        else:
            filters.append(_span_audio('0:a' if _has_audio(store, source) else None, output_duration, '[ahead]'))
        filters.append(_span_audio(f'{1 + len(placements)}:a' if correction['audio'] else None, correction['duration'], '[atail]'))
        filters.append('[ahead][atail]concat=n=2:v=0:a=1[afinal]')
        audio_out = '[afinal]'
    if cues:
        ass_path = _write_ass(cues, width, height)
        filters.append(f'[{video}]subtitles={_ass_filter_path(ass_path)}[subbed]')
        video = 'subbed'
    maps = ['-map', f'[{video}]']
    if audio_out:
        maps.extend(['-map', audio_out])
    elif not timeline_holds:
        maps.extend(['-map', '0:a?'])
    args.extend(['-filter_complex_threads', '1', '-filter_complex', ';'.join(filters), *maps])
    if export_start:
        args.extend(['-ss', f'{export_start:.6f}'])
    if not correction:
        args.extend(['-t', f'{output_duration - export_start:.6f}'])
    args.extend(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'])
    if audio_out or not timeline_holds:
        args.extend(['-c:a', 'aac'])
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
        sample_end = min(duration, sample + FRAME)
        if sample_end <= sample:
            sample, sample_end = max(0.0, duration - FRAME), duration
        filters.append(
            f'[src{index}]trim=start={sample:.6f}:end={sample_end:.6f},setpts=PTS-STARTPTS,'
            f'tpad=stop_mode=clone:stop_duration={max(0.0, hold - (sample_end - sample)):.6f},'
            f'trim=duration={hold:.6f},setpts=PTS-STARTPTS[v{index}]')
    filters.append(''.join(f'[v{index}]' for index in range(len(segments))) + f'concat=n={len(segments)}:v=1:a=0,format=yuv420p[left]')
    return filters


def _audio_filters(segments):
    plays = [index for index, segment in enumerate(segments) if segment[0] == 'play']
    if not plays:
        filters = []
    elif len(plays) == 1:
        filters = ['[0:a]aformat=sample_rates=44100:channel_layouts=stereo[asrc0]']
    else:
        filters = [f'[0:a]aformat=sample_rates=44100:channel_layouts=stereo,asplit={len(plays)}'
                   + ''.join(f'[asrc{index}]' for index in range(len(plays)))]
    play_index = 0
    labels = []
    for index, segment in enumerate(segments):
        if segment[0] == 'play':
            length = segment[2] - segment[1]
            filters.append(f'[asrc{play_index}]atrim=start={segment[1]:.6f}:end={segment[2]:.6f},asetpts=PTS-STARTPTS,apad=whole_dur={length:.6f}[a{index}]')
            play_index += 1
        else:
            filters.append(f'anullsrc=sample_rate=44100:channel_layout=stereo,atrim=duration={segment[2]:.6f},asetpts=PTS-STARTPTS[a{index}]')
        labels.append(f'[a{index}]')
    filters.append(''.join(labels) + f'concat=n={len(segments)}:v=0:a=1[aout]')
    return filters


def _correction_asset(store, submission):
    correction = submission.get('correction') or {}
    if not isinstance(correction, dict) or not correction.get('asset_id'):
        return None
    path = store.media_path(correction['asset_id'])
    info = store.probe(path)
    if info['duration'] <= 0 or not info['width'] or not info['height']:
        raise ReviewError('A correction video has no usable dimensions.')
    return {'path': path, 'duration': float(info['duration']), 'audio': _has_audio(store, path),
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


def _write_ass(cues, width, height):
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
        lines.append('Dialogue: 0,%s,%s,Default,,0,0,0,,%s\n' % (
            _ass_time(cue['start']), _ass_time(cue['end']), _ass_escape(cue['text'])))
    handle = tempfile.NamedTemporaryFile('w', encoding='utf-8', suffix='.ass', delete=False, newline='\n')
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
        ass_path = _write_ass(cues, media['width'], media['height'])
        video_filter += f",subtitles={_ass_filter_path(ass_path)}"
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(media['path']),
            '-vf', video_filter, '-map', '0:v:0']
    if media['audio']:
        args.extend(['-map', '0:a:0', '-c:a', 'aac'])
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


def _span_audio(source, duration, label):
    if source:
        return (f'[{source}]aformat=sample_rates=44100:channel_layouts=stereo,atrim=duration={duration:.6f},'
                f'asetpts=PTS-STARTPTS,apad=whole_dur={duration:.6f}{label}')
    return f'anullsrc=sample_rate=44100:channel_layout=stereo,atrim=duration={duration:.6f},asetpts=PTS-STARTPTS{label}'


def _has_audio(store, path):
    result = store.command([store.ffprobe, '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', str(path)], 30)
    return result.returncode == 0 and b'audio' in result.stdout
