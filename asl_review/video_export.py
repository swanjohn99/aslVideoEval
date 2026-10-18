"""Build a side-by-side FFmpeg composite matching the student player's response timeline."""
from .store import ReviewError


def render_video(store, submission, destination):
    if not store.ffmpeg or not store.ffprobe:
        raise ReviewError('FFmpeg and FFprobe are needed to export a combined video. Install them and restart the app.')
    source = store.media_path(submission['asset_id'])
    info = store.probe(source)
    width, height = int(info['width']) // 2 * 2, int(info['height']) // 2 * 2
    duration = info['duration']
    if width < 2 or height < 2 or duration <= 0:
        raise ReviewError('The student video has no usable dimensions or duration.')
    args = [store.ffmpeg, '-nostdin', '-v', 'error', '-y', '-i', str(source)]
    filters = [
        f'[0:v]scale={width}:{height},setsar=1,fps=30,setpts=PTS-STARTPTS,format=yuv420p[left]',
        f'color=c=black:s={width}x{height}:r=30:d={duration:.6f},format=yuv420p[right]',
    ]
    responses = sorted((item for item in submission['feedback'] if item.get('clips')), key=lambda item: item['start'])
    base, input_index = 'right', 0
    for item_index, item in enumerate(responses):
        next_start = responses[item_index + 1]['start'] if item_index + 1 < len(responses) else duration
        start = item['start']
        for index, clip in enumerate(item['clips']):
            path = store.media_path(clip['asset_id'])
            clip_info = store.probe(path)
            clip_duration = clip_info['duration']
            end = start + clip_duration
            if index == len(item['clips']) - 1:
                end = max(end, item['end'])
            end = min(end, next_start, duration)
            if end > start and clip_duration > 0:
                if not clip_info['width'] or not clip_info['height']:
                    raise ReviewError('A correction video has no usable dimensions.')
                input_index += 1
                args.extend(['-i', str(path)])
                hold = max(0, end - start - clip_duration)
                filters.append(
                    f'[{input_index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
                    f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,'
                    f'tpad=stop_mode=clone:stop_duration={hold:.6f},trim=duration={end-start:.6f},'
                    f'setpts=PTS-STARTPTS+{start:.6f}/TB[clip{input_index}]')
                output = f'right{input_index}'
                filters.append(f'[{base}][clip{input_index}]overlay=x=0:y=0:eof_action=pass:repeatlast=0:'
                               f"enable='gte(t,{start:.6f})*lt(t,{end:.6f})'[{output}]")
                base = output
            start += clip_duration
    filters.append(f'[left][{base}]hstack=inputs=2[out]')
    args.extend(['-filter_complex_threads', '1', '-filter_complex', ';'.join(filters),
                 '-map', '[out]', '-map', '0:a?', '-t', str(duration),
                 '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
                 '-c:a', 'aac', '-movflags', '+faststart', '-threads', '2', str(destination)])
    try:
        result = store.command(args, max(600, duration * 20))
        if result.returncode:
            raise ReviewError('Combined video export failed. Original videos and feedback remain saved.')
        exported = store.probe(destination)
        if exported['duration'] <= 0:
            raise ReviewError('FFmpeg did not produce a playable export.')
    except Exception:
        destination.unlink(missing_ok=True)
        raise
