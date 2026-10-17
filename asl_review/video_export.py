"""Build a clean FFmpeg composite matching the student player's response timeline."""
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
    filters = [f'[0:v]scale={width}:{height},setsar=1,fps=30,setpts=PTS-STARTPTS[base]']
    responses = sorted((item for item in submission['feedback'] if item.get('clips')), key=lambda item: item['start'])
    base, input_index, clip_index = 'base', 0, 0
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
            layout = clip.get('overlay', {'x': .65 - (clip_index % 2) * .34, 'y': .04 + (clip_index % 3) * .22, 'size': .32})
            clip_index += 1
            if end > start and clip_duration > 0:
                if not clip_info['width'] or not clip_info['height']:
                    raise ReviewError('A correction video has no usable dimensions.')
                overlay_width = max(2, int(width * layout['size']) // 2 * 2)
                overlay_height = max(2, int(overlay_width * clip_info['height'] / clip_info['width']) // 2 * 2)
                x = max(0, min(int(width * layout['x']), width - overlay_width))
                y = max(0, min(int(height * layout['y']), height - overlay_height))
                input_index += 1
                args.extend(['-i', str(path)])
                hold = max(0, end - start - clip_duration)
                filters.append(f'[{input_index}:v]scale={overlay_width}:{overlay_height},setsar=1,fps=30,'
                               f'tpad=stop_mode=clone:stop_duration={hold:.6f},trim=duration={end-start:.6f},'
                               f'setpts=PTS-STARTPTS+{start:.6f}/TB[clip{input_index}]')
                output = f'layer{input_index}'
                filters.append(f'[{base}][clip{input_index}]overlay=x={x}:y={y}:eof_action=pass:repeatlast=0:'
                               f"enable='gte(t,{start:.6f})*lt(t,{end:.6f})'[{output}]")
                base = output
            start += clip_duration
    args.extend(['-filter_complex_threads', '1', '-filter_complex', ';'.join(filters),
                 '-map', f'[{base}]', '-map', '0:a?', '-t', str(duration),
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
