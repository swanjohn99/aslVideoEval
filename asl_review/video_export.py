"""Export one MP4. The student fills the frame except while a timestamped correction is showing."""
from .store import ReviewError

FRAME = 1 / 30


def render_video(store, submission, destination):
    if not store.ffmpeg or not store.ffprobe:
        raise ReviewError('FFmpeg and FFprobe are needed to export a combined video. Install them and restart the app.')
    try:
        _render(store, submission, destination)
    except Exception:
        destination.unlink(missing_ok=True)
        raise


def _render(store, submission, destination):
    source = store.media_path(submission['asset_id'])
    info = store.probe(source)
    width, height = int(info['width']) // 2 * 2, int(info['height']) // 2 * 2
    duration = info['duration']
    if width < 2 or height < 2 or duration <= 0:
        raise ReviewError('The student video has no usable dimensions or duration.')
    responses = []
    for item in sorted((row for row in submission['feedback'] if row.get('clips')), key=lambda row: row['start']):
        media = _clip_media(store, item['clips'])
        if media:
            responses.append((item, media))
    correction = _correction_asset(store, submission)
    if correction and not responses:
        _encode_file(store, correction, destination)
        return
    holds, placements = _schedule(responses, duration)
    output_duration = duration + sum(hold['duration'] for hold in holds)
    total = output_duration + (correction['duration'] if correction else 0)
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(source)]
    for place in placements:
        args.extend(['-i', str(place['path'])])
    if correction:
        args.extend(['-i', str(correction['path'])])
    filters = []
    audio_out = None
    if holds:
        segments = _student_segments(duration, holds)
        filters.extend(_timeline_filters(width, height, duration, segments))
        if _has_audio(store, source):
            filters.extend(_audio_filters(segments))
            audio_out = '[aout]'
    else:
        filters.append(f'[0:v]scale={width}:{height},setsar=1,fps=30,setpts=PTS-STARTPTS,format=yuv420p[left]')
    video = 'left'
    if placements:
        filters.extend(_pair_filters(width, height, placements))
        video = f'base{len(placements)}'
    if correction:
        filters.extend(_tail_filters(1 + len(placements), width, height, output_duration, video, correction))
        video = 'final'
        program = audio_out or _span_audio('0:a' if _has_audio(store, source) else None, output_duration, '[ahead]')
        if not audio_out:
            filters.append(program)
        filters.append(_span_audio(f'{1 + len(placements)}:a' if correction['audio'] else None, correction['duration'], '[atail]'))
        filters.append(f"{'[aout]' if audio_out else '[ahead]'}[atail]concat=n=2:v=0:a=1[afinal]")
        audio_out = '[afinal]'
    maps = ['-map', f'[{video}]']
    if audio_out:
        maps.extend(['-map', audio_out])
    elif not holds:
        maps.extend(['-map', '0:a?'])
    args.extend(['-filter_complex_threads', '1', '-filter_complex', ';'.join(filters), *maps])
    if not correction:
        args.extend(['-t', f'{output_duration:.6f}'])
    args.extend(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'])
    if audio_out or not holds:
        args.extend(['-c:a', 'aac'])
    args.extend(['-movflags', '+faststart', '-threads', '2', str(destination)])
    result = store.command(args, max(600, total * 20))
    if result.returncode:
        raise ReviewError('Combined video export failed. Original videos and feedback remain saved.')
    exported = store.probe(destination)
    if exported['duration'] <= 0:
        raise ReviewError('FFmpeg did not produce a playable export.')


def _clip_media(store, clips):
    media = []
    for clip in clips:
        path = store.media_path(clip['asset_id'])
        info = store.probe(path)
        if info['duration'] <= 0:
            continue
        if not info['width'] or not info['height']:
            raise ReviewError('A correction video has no usable dimensions.')
        media.append((path, info))
    return media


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
        for clip_index, (path, info) in enumerate(media):
            dur = float(info['duration'])
            last = clip_index == len(media) - 1
            if interrupted:
                if offset >= window - 1e-4:
                    break
                play, pad = min(dur, window - offset), 0.0
                if last and offset + dur < window - 1e-4:
                    play, pad = dur, window - (offset + dur)
                if play + pad > 1e-4:
                    group.append({'path': path, 'basis': 'student', 'student_start': start + offset, 'visible': play + pad, 'pad': pad})
                offset += dur
            elif offset >= window - 1e-4:
                group.append({'path': path, 'basis': 'freeze', 'freeze_offset': offset - window, 'visible': dur, 'pad': 0.0})
                overflow += dur
                offset += dur
            elif offset + dur > window + 1e-4:
                group.append({'path': path, 'basis': 'student', 'student_start': start + offset, 'visible': dur, 'pad': 0.0})
                overflow += offset + dur - window
                offset += dur
            else:
                pad = window - (offset + dur) if last and offset + dur < window - 1e-4 else 0.0
                group.append({'path': path, 'basis': 'student', 'student_start': start + offset, 'visible': dur + pad, 'pad': pad})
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
                    place = {**place, 'visible': visible, 'pad': 0.0}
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


def _timeline_filters(width, height, duration, segments):
    filters = [f'[0:v]scale={width}:{height},setsar=1,fps=30,format=yuv420p,split={len(segments)}'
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


def _correction_filter(index, width, height, place):
    return (f'[{index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
            f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,'
            f"tpad=stop_mode=clone:stop_duration={place['pad']:.6f},trim=duration={place['visible']:.6f},"
            f"setpts=PTS-STARTPTS+{place['out_start']:.6f}/TB[clip{index}]")


def _has_audio(store, path):
    result = store.command([store.ffprobe, '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', str(path)], 30)
    return result.returncode == 0 and b'audio' in result.stdout
