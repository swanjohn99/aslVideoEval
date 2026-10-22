import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from asl_review.store import Store, ReviewError, identifier
from asl_review.video_export import _pair_layout


class PairLayoutTests(unittest.TestCase):
    def test_lower_resolution_teacher_sets_student_height_without_resizing_teacher(self):
        self.assertEqual(_pair_layout(1920, 1080, 640, 480), (854, 480, 640, 480))

    def test_lower_resolution_student_stays_native(self):
        self.assertEqual(_pair_layout(640, 480, 1920, 1080), (640, 480, 1920, 1080))

    def test_equal_pixel_counts_do_not_force_matching_heights(self):
        self.assertEqual(_pair_layout(960, 720, 1280, 540), (960, 720, 1280, 540))

    def test_odd_teacher_dimensions_are_padded_instead_of_shrunk(self):
        self.assertEqual(_pair_layout(80, 60, 161, 121), (80, 60, 162, 122))


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Requires FFmpeg and FFprobe')
class VideoExportTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / 'test-results' / 'video-export'
        root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=root)
        self.store = Store(self.temporary.name, seed=False)
        self.original = self.fixture('black', 4, audio=True)
        self.red = self.fixture('red', .5)
        self.green = self.fixture('lime', .5)
        self.state = self.store.read()['state']
        assignment = identifier()
        self.student = identifier()
        self.state['assignments'] = [{'id': assignment, 'title': 'Composite test'}]
        def section(start, end, clips):
            return {'id': identifier(), 'start': start, 'end': end, 'purpose': 'Correction', 'category': 'General feedback', 'note': '', 'clips': clips}
        def clip(asset, x):
            return {'id': identifier(), 'asset_id': asset, 'title': 'Response', 'overlay': {'x': x, 'y': .1, 'size': .25}}
        self.state['submissions'] = [{'id': self.student, 'asset_id': self.original, 'assignment_id': assignment, 'name': 'Composite test', 'status': 'In progress', 'position': 0,
                                      'feedback': [section(.5, 3, [clip(self.red, .1)]), section(1.5, 1.8, [clip(self.green, .6)])]}]
        self.store.save(self.state, self.store.read()['revision'])

    def tearDown(self):
        self.temporary.cleanup()

    def fixture(self, color, duration, audio=False, size='160x120'):
        path = self.store.media / (identifier() + '.mp4')
        args = [self.store.ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c={color}:s={size}:r=30']
        if audio:
            args.extend(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'])
        args.extend(['-t', str(duration), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(path)])
        result = self.store.command(args)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        return self.store.register(path, 'Test fixture')['id']

    def two_tone(self, first, first_length, second, second_length, audio=False):
        path = self.store.media / (identifier() + '.mp4')
        total = first_length + second_length
        args = [self.store.ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c={first}:s=160x120:r=30:d={first_length}',
                '-f', 'lavfi', '-i', f'color=c={second}:s=160x120:r=30:d={second_length}']
        if audio:
            args.extend(['-f', 'lavfi', '-i', f'sine=frequency=440:sample_rate=44100:d={total}'])
        args.extend(['-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]'])
        if audio:
            args.extend(['-map', '2:a', '-c:a', 'aac'])
        args.extend(['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', str(total), str(path)])
        result = self.store.command(args)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        return self.store.register(path, 'Two tone')['id']

    def pixel(self, path, time, x, y):
        result = self.store.command([self.store.ffmpeg, '-v', 'error', '-ss', str(time), '-i', str(path), '-vf', f'format=rgb24,crop=1:1:{x}:{y}', '-frames:v', '1', '-f', 'rawvideo', '-'])
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        self.assertEqual(len(result.stdout), 3)
        return tuple(result.stdout)

    def assert_video_only(self, path):
        result = self.store.command([self.store.ffprobe, '-v', 'error', '-show_streams', '-of', 'json', str(path)])
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        self.assertEqual([stream['codec_type'] for stream in json.loads(result.stdout)['streams']], ['video'])

    def subtitle_pixels(self, path, time):
        result = self.store.command([self.store.ffmpeg, '-v', 'error', '-ss', str(time), '-i', str(path),
                                     '-vf', 'crop=iw:ih/4:0:ih*3/4,format=rgb24',
                                     '-frames:v', '1', '-f', 'rawvideo', '-'])
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        return sum(min(result.stdout[index:index + 3]) > 180 for index in range(0, len(result.stdout), 3))

    def test_composite_pixels_timing_positions_and_no_audio(self):
        original_path = self.store.media_path(self.original)
        original_bytes = original_path.read_bytes()
        with patch.object(self.store, 'command', wraps=self.store.command) as command:
            result = self.store.export(self.student)
        preparations = [call.args[0] for call in command.call_args_list
                        if Path(str(call.args[0][-1])).name == 'student.mp4']
        self.assertEqual(len(preparations), 1)
        preparation = preparations[0]
        self.assertEqual(preparation[preparation.index('-crf') + 1], '26')
        self.assertFalse(Path(preparation[-1]).parent.exists(), 'Temporary student copy is removed after export')
        self.assertEqual(original_path.read_bytes(), original_bytes, 'Original student video stays intact')
        composite = next(call.args[0] for call in command.call_args_list if '-filter_complex' in call.args[0])
        self.assertEqual(composite[composite.index('-crf') + 1], '20')
        self.assertIn('[0:v]', composite[composite.index('-filter_complex') + 1])
        self.assertEqual(result['filename'], f'{self.original}.mp4')
        self.assertEqual(Path(result['saved_path']).parent.name, 'evaluated')
        self.assertEqual(result['state']['submissions'][0]['export_count'], 1)
        self.assertEqual(result['state']['submissions'][0]['last_export']['filename'], result['filename'])
        path = Path(result['saved_path'])
        self.assertTrue(path.is_file())
        self.assertEqual(path.name, result['filename'])
        exported = self.store.probe(path)
        green_duration = self.store.probe(self.store.media_path(self.green))['duration']
        self.assertAlmostEqual(exported['duration'], 4.5 + green_duration, delta=.15)
        self.assertEqual((exported['width'], exported['height']), (320, 120))
        self.assertLess(max(self.pixel(path, .2, 160, 60)), 15, 'Student fills the frame before a correction')
        self.assertLess(max(self.pixel(path, .2, 140, 70)), 15, 'Original stays full frame')
        red = self.pixel(path, .7, 240, 60)
        self.assertGreater(red[0], 200)
        self.assertLess(red[1], 30)
        self.assertLess(max(self.pixel(path, .7, 140, 70)), 15, 'Original stays on the left half')
        held = self.pixel(path, 1.2, 240, 60)
        self.assertGreater(held[0], 200, 'The section clip holds until its marked end')
        self.assertLess(held[1], 30)
        self.assertLess(max(self.pixel(path, 1.2, 140, 70)), 15)
        green = self.pixel(path, 4.6, 240, 60)
        self.assertGreater(green[1], 200, 'The next section plays after its own context')
        self.assertGreater(self.pixel(path, exported['duration'] - .1, 240, 60)[1], 200,
                           'Export ends with the final correction still visible')
        self.assert_video_only(path)

    def test_sections_skip_large_gaps_and_keep_both_notes_and_timestamps(self):
        student = self.fixture('black', 24)
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [
            {'id': identifier(), 'start': start, 'end': start, 'note': note, 'clips': [],
             'purpose': 'Correction', 'category': 'General feedback'}
            for start, note in [(5, 'First note'), (20, 'Second note')]]
        self.store.save(self.state, self.store.read()['revision'])
        path = Path(self.store.export(self.student)['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 10, delta=.15)
        for time in (.2, 4.8, 5.2, 9.8):
            result = self.store.command([self.store.ffmpeg, '-v', 'error', '-ss', str(time),
                                        '-i', str(path), '-vf', 'crop=iw:ih/2:0:0,format=gray',
                                        '-frames:v', '1', '-f', 'rawvideo', '-'])
            self.assertEqual(result.returncode, 0)
            self.assertGreater(sum(pixel > 180 for pixel in result.stdout), 20)
        self.assertLess(self.subtitle_pixels(path, 5.2), 20)
        self.assertGreater(self.subtitle_pixels(path, 3.5), 40)
        self.assertGreater(self.subtitle_pixels(path, 8.5), 40)
        self.assert_video_only(path)

    def test_last_frame_holds_until_marked_end(self):
        self.state['submissions'][0]['feedback'] = self.state['submissions'][0]['feedback'][:1]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        held = self.pixel(path, 2.5, 240, 60)
        self.assertGreater(held[0], 200, 'The section clip holds until the marked end')
        self.assertLess(held[1], 40)
        self.assertLess(max(self.pixel(path, 2.5, 40, 20)), 15)
        self.assertAlmostEqual(self.store.probe(path)['duration'], 3, delta=.15)

    def test_long_correction_holds_student_frame_then_plays_next_section_context(self):
        student = self.two_tone('blue', 1, 'yellow', 2, audio=True)
        lime = self.fixture('lime', 2)
        later = self.fixture('red', .5)
        def section(start, end, asset):
            return {'id': identifier(), 'start': start, 'end': end, 'purpose': 'Correction', 'category': 'General feedback', 'note': '',
                    'clips': [{'id': identifier(), 'asset_id': asset, 'title': 'Response'}]}
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [section(.2, .8, lime), section(1.6, 2.2, later)]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        student_duration = self.store.probe(self.store.media_path(student))['duration']
        overflow = self.store.probe(self.store.media_path(lime))['duration'] - .6
        self.assertGreater(overflow, .5)
        exported = self.store.probe(path)
        self.assertEqual((exported['width'], exported['height']), (320, 120))
        self.assertAlmostEqual(exported['duration'], 3.0 + overflow, delta=.15)
        before = self.pixel(path, .05, 160, 60)
        self.assertGreater(before[2], before[0] + 80, 'Student fills the frame before the correction')
        held_at = .8 + overflow / 2
        held = self.pixel(path, held_at, 80, 60)
        self.assertGreater(held[2], held[0] + 80, 'Student frame stays on the color from the section end')
        self.assertGreater(held[2], held[1] + 80)
        correction = self.pixel(path, held_at, 240, 60)
        self.assertGreater(correction[1], correction[0] + 80, 'The rest of the correction plays during the hold')
        moving = self.pixel(path, .8 + overflow + 1.2, 80, 60)
        self.assertGreater(moving[0], 150, 'Student video continues after the hold')
        self.assertGreater(moving[1], 150)
        self.assertLess(moving[2], 80)
        resumed_student = self.pixel(path, .8 + overflow + 1.2, 160, 60)
        self.assertGreater(resumed_student[0], 150, 'Student fills the frame after the correction ends')
        self.assertGreater(resumed_student[1], 150)
        resumed = self.pixel(path, 2.4 + overflow + .1, 240, 60)
        self.assertGreater(resumed[0], resumed[1] + 80, 'Later correction starts after the inserted hold')
        self.assert_video_only(path)

    def test_correction_past_student_end_holds_final_frame(self):
        student = self.two_tone('blue', 3, 'yellow', 1, audio=True)
        lime = self.fixture('lime', 3)
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [{'id': identifier(), 'start': 2, 'end': 4, 'purpose': 'Correction', 'category': 'General feedback', 'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': lime, 'title': 'Response'}]}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        overflow = self.store.probe(self.store.media_path(lime))['duration'] - 2
        student_duration = self.store.probe(self.store.media_path(student))['duration']
        exported = self.store.probe(path)
        self.assertEqual((exported['width'], exported['height']), (320, 120))
        self.assertAlmostEqual(exported['duration'], student_duration + overflow, delta=.15)
        held = self.pixel(path, student_duration + overflow / 2, 80, 60)
        self.assertGreater(held[0], 150, 'Export holds the student video final frame')
        self.assertGreater(held[1], 150)
        correction = self.pixel(path, student_duration + overflow / 2, 240, 60)
        self.assertGreater(correction[1], correction[0] + 80, 'Correction finishes after the student video')
        self.assert_video_only(path)
        self.assertGreater(self.pixel(path, exported['duration'] - .1, 240, 60)[1], 200,
                           'The final correction remains visible until export ends')

    def test_point_feedback_at_student_end_includes_full_correction(self):
        student = self.two_tone('blue', 3, 'yellow', 1, audio=True)
        red = self.fixture('red', 3)
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [{'id': identifier(), 'start': 4, 'end': 4, 'purpose': 'Correction',
                                   'category': 'General feedback', 'note': 'Watch the correction',
                                   'clips': [{'id': identifier(), 'asset_id': red, 'title': 'Response'}]}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 6, delta=.15)
        before = self.pixel(path, .2, 160, 60)
        self.assertGreater(before[2], before[0] + 80, 'Export begins three seconds before the student video ends')
        during = self.pixel(path, 4.5, 240, 60)
        self.assertGreater(during[0], during[1] + 80, 'The full correction remains visible past the student video end')
        held = self.pixel(path, 4.5, 80, 60)
        self.assertGreater(held[0], 150)
        self.assertGreater(held[1], 150)

    def test_final_point_feedback_does_not_resume_remaining_student_footage(self):
        student = self.two_tone('blue', 8.5, 'yellow', 1.5, audio=True)
        red = self.fixture('red', 5)
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [{'id': identifier(), 'start': 8, 'end': 8, 'purpose': 'Correction',
                                   'category': 'General feedback', 'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': red, 'title': 'Response'}]}]
        self.store.save(self.state, self.store.read()['revision'])
        path = Path(self.store.export(self.student)['saved_path'])
        # Three seconds of lead-in, then all five seconds of correction, with no student tail.
        self.assertAlmostEqual(self.store.probe(path)['duration'], 8, delta=.15)
        held = self.pixel(path, 6.8, 80, 60)
        self.assertGreater(held[2], held[0] + 80, 'Student stays at second 8 until export ends')
        self.assertGreater(self.pixel(path, 6.8, 240, 60)[0], 200, 'Full correction plays to the end')
        self.assert_video_only(path)

    def test_final_feedback_survives_student_video_track_ending_before_audio(self):
        source = self.store.media / (identifier() + '.mp4')
        result = self.store.command([
            self.store.ffmpeg, '-v', 'error', '-y',
            '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:r=30:d=7.5',
            '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=10',
            '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-c:a', 'aac', str(source)])
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        # Preserve a legacy audio tail rather than normalizing it on import.
        with patch.object(self.store, 'ffmpeg', None):
            student = self.store.register(source, 'Student with longer audio track')['id']
        red = self.fixture('red', 5)
        for start, end in [(8, 8), (8, 10), (10, 10)]:
            with self.subTest(start=start, end=end):
                submission = self.state['submissions'][0]
                submission['asset_id'] = student
                submission['feedback'] = [{
                    'id': identifier(), 'start': start, 'end': end, 'purpose': 'Correction',
                    'category': 'General feedback', 'note': '',
                    'clips': [{'id': identifier(), 'asset_id': red, 'title': 'Response'}]}]
                self.store.save(self.state, self.store.read()['revision'])
                path = Path(self.store.export(self.student)['saved_path'])
                info = self.store.probe(path)
                self.assertAlmostEqual(info['duration'], 8, delta=.15)
                for time in (3.2, 5.5, 7.8):
                    self.assertGreater(self.pixel(path, time, 240, 60)[0], 200,
                                       'Attached response stays visible through the final frame')
                    held = self.pixel(path, time, 80, 60)
                    self.assertGreater(held[2], held[0] + 80,
                                       'Last available student frame stays beside the response')
                self.assert_video_only(path)

    def test_final_response_keeps_moving_at_half_frame_timestamps(self):
        student = self.fixture('blue', 10, audio=True)
        early = self.fixture('yellow', 1.267767)
        response = self.two_tone('red', 2, 'lime', 3)
        for end in (8.45, 9.45):
            with self.subTest(end=end):
                submission = self.state['submissions'][0]
                submission['asset_id'] = student
                submission['feedback'] = [
                    {'id': identifier(), 'start': start, 'end': marked_end,
                     'purpose': 'Correction', 'category': 'General feedback', 'note': '',
                     'clips': [{'id': identifier(), 'asset_id': asset, 'title': 'Response'}]}
                    for start, marked_end, asset in [(.53, .53, early), (8.45, end, response)]]
                self.store.save(self.state, self.store.read()['revision'])
                path = Path(self.store.export(self.student)['saved_path'])
                start = .53 + self.store.probe(self.store.media_path(early))['duration'] + 3
                info = self.store.probe(path)
                self.assertAlmostEqual(info['duration'], start + 5, delta=.15)
                self.assertGreater(self.pixel(path, start + .5, 240, 60)[0], 200,
                                   'Response begins with its red frames')
                self.assertGreater(self.pixel(path, start + 3, 240, 60)[1], 200,
                                   'Response advances to its later green frames')
                self.assertGreater(self.pixel(path, start + 4.8, 240, 60)[1], 200,
                                   'Response keeps playing through the export end')
                held = self.pixel(path, start + 4.8, 80, 60)
                self.assertGreater(held[2], held[0] + 80)

    def test_burned_subtitle_on_text_only_feedback(self):
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': 1, 'end': 1, 'purpose': 'Correction', 'category': 'General feedback',
                                   'note': 'Watch your handshape', 'clips': []}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        quiet = self.subtitle_pixels(path, .2)
        active = self.subtitle_pixels(path, 2)
        self.assertLess(quiet, 20, 'Subtitle should not appear before the marked moment')
        self.assertGreater(active, 40, 'Written feedback should be burned in during the note window')

    def test_text_only_export_reduces_picture_to_720_before_rendering_captions(self):
        for size, expected in [('1920x1080', (1280, 720)), ('1080x1920', (404, 720))]:
            with self.subTest(size=size):
                student = self.fixture('black', 1, audio=True, size=size)
                source = self.store.media_path(student)
                original = source.read_bytes()
                submission = self.state['submissions'][0]
                submission['asset_id'] = student
                submission['feedback'] = [{
                    'id': identifier(), 'start': .5, 'end': .5, 'purpose': 'Correction',
                    'category': 'General feedback', 'note': 'Watch your handshape', 'clips': []}]
                self.store.save(self.state, self.store.read()['revision'])
                with patch.object(self.store, 'command', wraps=self.store.command) as command:
                    path = Path(self.store.export(self.student)['saved_path'])
                exported = self.store.probe(path)
                self.assertEqual((exported['width'], exported['height']), expected)
                self.assertAlmostEqual(exported['duration'], 2.5, delta=.1)
                self.assertLess(self.subtitle_pixels(path, .1), 20)
                self.assertGreater(self.subtitle_pixels(path, 2.35), 500,
                                   'Full-size captions stay visible over the held final student frame')
                self.assert_video_only(path)
                self.assertEqual(source.read_bytes(), original, 'Original recording is unchanged')
                preparation = next(call.args[0] for call in command.call_args_list
                                   if Path(str(call.args[0][-1])).name == 'student.mp4')
                picture_filter = preparation[preparation.index('-vf') + 1]
                self.assertIn(f'scale={expected[0]}:{expected[1]}', picture_filter)
                self.assertNotIn('subtitles=', picture_filter,
                                 'Text must bypass the lower-quality student encode')
                self.assertEqual(preparation[preparation.index('-crf') + 1], '26')
                composite = next(call.args[0] for call in command.call_args_list
                                 if '-filter_complex' in call.args[0])
                graph = composite[composite.index('-filter_complex') + 1]
                self.assertIn('subtitles=', graph)
                self.assertNotIn('scale=', graph.split('subtitles=', 1)[1],
                                 'Captions must not be resized after they are drawn')
                self.assertEqual(composite[composite.index('-crf') + 1], '20')
                self.assertFalse(Path(preparation[-1]).parent.exists())

    def test_attached_video_exports_are_not_capped_at_720(self):
        teacher = self.fixture('blue', .5, size='160x900')
        for untimed in (False, True):
            with self.subTest(untimed=untimed):
                submission = self.state['submissions'][0]
                submission['feedback'] = [{
                    'id': identifier(), 'start': 0, 'end': .5, 'purpose': 'Correction',
                    'category': 'General feedback', 'note': 'Watch your handshape',
                    'clips': [] if untimed else [
                        {'id': identifier(), 'asset_id': teacher, 'title': 'Response'}]}]
                if untimed:
                    submission['correction'] = {'asset_id': teacher, 'title': 'Whole correction'}
                self.store.save(self.state, self.store.read()['revision'])
                path = Path(self.store.export(self.student)['saved_path'])
                exported = self.store.probe(path)
                self.assertEqual((exported['width'], exported['height']),
                                 (160, 900) if untimed else (320, 900))
                self.assert_video_only(path)

    def test_written_only_feedback_is_visible_until_the_silent_export_ends(self):
        for start, end in [(0, 0), (1, 1), (.53, 3.45), (3.45, 3.45), (4, 4)]:
            with self.subTest(start=start, end=end):
                submission = self.state['submissions'][0]
                submission['feedback'] = [{
                    'id': identifier(), 'start': start, 'end': end, 'purpose': 'Correction',
                    'category': 'General feedback', 'note': 'Watch your handshape', 'clips': []}]
                self.store.save(self.state, self.store.read()['revision'])
                path = Path(self.store.export(self.student)['saved_path'])
                lead_in = max(0, start - 3)
                expected = max(end, start + 2) - lead_in
                info = self.store.probe(path)
                self.assertAlmostEqual(info['duration'], expected, delta=.1)
                self.assertEqual((info['width'], info['height']), (160, 120))
                self.assertGreater(self.subtitle_pixels(path, expected - .15), 40,
                                   'Written feedback remains readable at the last video frames')
                if start > lead_in:
                    self.assertLess(self.subtitle_pixels(path, .1), 20,
                                    'No caption appears during the lead-in')
                self.assert_video_only(path)

    def test_final_written_feedback_follows_an_earlier_video_response(self):
        submission = self.state['submissions'][0]
        submission['feedback'] = [
            {'id': identifier(), 'start': .53, 'end': .53, 'purpose': 'Correction',
             'category': 'General feedback', 'note': '',
             'clips': [{'id': identifier(), 'asset_id': self.red, 'title': 'Response'}]},
            {'id': identifier(), 'start': 3.45, 'end': 3.45, 'purpose': 'Correction',
             'category': 'General feedback', 'note': 'Watch your handshape', 'clips': []}]
        self.store.save(self.state, self.store.read()['revision'])
        path = Path(self.store.export(self.student)['saved_path'])
        shift = self.store.probe(self.store.media_path(self.red))['duration']
        start, end = 3.53 + shift, 5.53 + shift
        self.assertAlmostEqual(self.store.probe(path)['duration'], end, delta=.1)
        self.assertGreater(self.pixel(path, .7, 240, 60)[0], 200,
                           'Earlier video response still plays')
        self.assertLess(self.subtitle_pixels(path, start - .2), 20,
                        'Final note waits for the shifted student timestamp')
        self.assertGreater(self.subtitle_pixels(path, start + .2), 40)
        self.assertGreater(self.subtitle_pixels(path, end - .15), 40,
                           'Final note stays visible through its complete display window')
        self.assert_video_only(path)

    def test_export_starts_three_seconds_before_first_written_feedback(self):
        student = self.two_tone('blue', 1.5, 'yellow', 2.5, audio=True)
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [
            {'id': identifier(), 'start': .25, 'end': .25, 'purpose': 'Correction', 'category': 'General feedback', 'note': '', 'clips': []},
            {'id': identifier(), 'start': 3, 'end': 3, 'purpose': 'Correction', 'category': 'General feedback', 'note': 'Watch your handshape', 'clips': []},
        ]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 5, delta=.15)
        self.assertGreater(self.pixel(path, .2, 80, 60)[2], 150, 'Export begins at student time zero')
        self.assertGreater(self.pixel(path, 2, 80, 60)[0], 150, 'Student footage continues after the trim')
        self.assert_video_only(path)
        self.assertGreater(self.pixel(path, 4.8, 80, 40)[0], 150, 'Final student frame stays while the note is visible')
        self.assertGreater(self.subtitle_pixels(path, 4.8), 40, 'Export ends with the final note visible')

    def test_export_start_is_clamped_to_video_start(self):
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': 1, 'end': 1, 'purpose': 'Correction', 'category': 'General feedback', 'note': 'Practice', 'clips': []}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 3, delta=.15)

    def test_export_starts_three_seconds_before_first_video_feedback(self):
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': 3, 'end': 3.5, 'purpose': 'Correction',
                                   'category': 'General feedback', 'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': self.red, 'title': 'Response'}]}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 3.5, delta=.15)
        self.assertLess(max(self.pixel(path, 1.8, 240, 60)), 20)
        self.assertGreater(self.pixel(path, 3.2, 240, 60)[0], 200)

    def test_export_ends_with_early_video_feedback(self):
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': .5, 'end': 1, 'purpose': 'Correction',
                                   'category': 'General feedback', 'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': self.red, 'title': 'Response'}]}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 1, delta=.15)
        self.assertGreater(self.pixel(path, .7, 240, 60)[0], 200)
        self.assertGreater(self.pixel(path, .9, 240, 60)[0], 200, 'Export ends on the correction')

    def test_burned_library_subtitle_during_clip(self):
        library_id = identifier()
        self.state['library'] = [{'id': library_id, 'asset_id': self.red, 'title': 'Palm', 'tags': [], 'aliases': [],
                                  'description': 'Watch the palm', 'category': 'General feedback', 'favorite': False,
                                  'archived': False, 'inbox': False, 'version': 1, 'used_at': 0}]
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': 1, 'end': 2, 'purpose': 'Correction', 'category': 'General feedback',
                                   'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': self.red, 'title': 'Palm', 'library_id': library_id}]}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        quiet = self.subtitle_pixels(path, .2)
        active = self.subtitle_pixels(path, 1.3)
        self.assertLess(quiet, 20, 'Clip subtitle should not appear before the clip')
        self.assertGreater(active, 40, 'Library subtitle should be burned in while the clip is on screen')

    def test_correction_only_exports_that_video(self):
        blue = self.fixture('blue', 1.2, audio=True, size='120x90')
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': 0, 'end': 1, 'purpose': 'Correction', 'category': 'General feedback', 'note': 'See the correction', 'clips': []}]
        submission['correction'] = {'asset_id': blue, 'title': 'Whole correction'}
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        exported = self.store.probe(path)
        self.assertAlmostEqual(exported['duration'], 1.2, delta=.15)
        self.assertEqual((exported['width'], exported['height']), (120, 90))
        pixel = self.pixel(path, .4, 60, 45)
        self.assertGreater(pixel[2], 200)
        self.assertLess(pixel[0], 40)
        self.assert_video_only(path)

    def test_appended_correction_follows_the_review(self):
        blue = self.fixture('blue', 1, audio=True, size='80x120')
        submission = self.state['submissions'][0]
        submission['correction'] = {'asset_id': blue, 'title': 'Whole correction'}
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        green_duration = self.store.probe(self.store.media_path(self.green))['duration']
        program = 4.5 + green_duration
        exported = self.store.probe(path)
        self.assertEqual((exported['width'], exported['height']), (320, 120))
        self.assertAlmostEqual(exported['duration'], program + 1, delta=.2)
        self.assertGreater(self.pixel(path, .7, 240, 60)[0], 200, 'Timestamped correction stays in the review')
        tail_at = exported['duration'] - .35
        center = self.pixel(path, tail_at, 160, 60)
        self.assertGreater(center[2], center[0] + 80, 'Untimed correction fills the frame at the end')
        self.assertLess(max(self.pixel(path, tail_at, 16, 60)), 20, 'A narrower correction is letterboxed')
        self.assert_video_only(path)

    def test_appended_correction_remains_after_trimmed_student_video(self):
        blue = self.fixture('blue', 1, audio=True)
        submission = self.state['submissions'][0]
        submission['feedback'] = [{'id': identifier(), 'start': 3, 'end': 3.5, 'purpose': 'Correction',
                                   'category': 'General feedback', 'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': self.red, 'title': 'Response'}]}]
        submission['correction'] = {'asset_id': blue, 'title': 'Whole correction'}
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        self.assertAlmostEqual(self.store.probe(path)['duration'], 4.5, delta=.2)
        self.assertGreater(self.pixel(path, 3.2, 240, 60)[0], 200)
        self.assertGreater(self.pixel(path, 4, 160, 60)[2], 200)

    def test_side_by_side_preserves_native_teacher_dimensions(self):
        student = self.fixture('red', 3, size='160x120')
        blue = self.fixture('blue', 1, size='160x120')
        submission = self.state['submissions'][0]
        submission['asset_id'] = student
        submission['feedback'] = [{'id': identifier(), 'start': .5, 'end': 2, 'purpose': 'Correction', 'category': 'General feedback', 'note': '',
                                   'clips': [{'id': identifier(), 'asset_id': blue, 'title': 'Response'}]}]
        self.store.save(self.state, self.store.read()['revision'])
        result = self.store.export(self.student)
        path = Path(result['saved_path'])
        exported = self.store.probe(path)
        self.assertEqual((exported['width'], exported['height']), (320, 120))
        before = self.pixel(path, .2, 80, 8)
        self.assertGreater(before[0], 200, 'Student fills the frame before the correction')
        left = self.pixel(path, 1, 80, 60)
        self.assertGreater(left[0], 200)
        self.assertLess(max(left[1:]), 40)
        right = self.pixel(path, 1, 240, 60)
        self.assertGreater(right[2], 200)
        self.assertLess(max(right[:2]), 40)
        self.assertGreater(self.pixel(path, 1, 80, 8)[0], 200, 'Student retains its native height')
        self.assertGreater(self.pixel(path, 1, 240, 8)[2], 200, 'Teacher retains its native height')

    def test_resolution_rule_in_actual_exports(self):
        for student_size, teacher_size, expected, left, right, student_top in [
            ('320x240', '160x90', (280, 90), 60, 200, 0),
            ('80x120', '320x180', (400, 180), 40, 240, 30),
        ]:
            with self.subTest(student=student_size, teacher=teacher_size):
                student = self.fixture('red', 2, size=student_size)
                teacher = self.fixture('blue', 1, size=teacher_size)
                submission = self.state['submissions'][0]
                submission['asset_id'] = student
                submission['feedback'] = [{'id': identifier(), 'start': .2, 'end': 1.2,
                                          'purpose': 'Correction', 'category': 'General feedback', 'note': '',
                                          'clips': [{'id': identifier(), 'asset_id': teacher, 'title': 'Response'}]}]
                self.store.save(self.state, self.store.read()['revision'])
                path = Path(self.store.export(self.student)['saved_path'])
                info = self.store.probe(path)
                self.assertEqual((info['width'], info['height']), expected)
                self.assertGreater(self.pixel(path, .5, left, expected[1] // 2)[0], 200)
                self.assertGreater(self.pixel(path, .5, right, 4)[2], 200, 'Teacher occupies its full native height')
                if student_top:
                    self.assertLess(max(self.pixel(path, .5, left, 4)), 20, 'Smaller student is vertically padded')
                    self.assertGreater(self.pixel(path, .5, left, student_top + 4)[0], 200)

    def test_missing_ffmpeg_leaves_review_and_sources_intact(self):
        before = self.store.read()
        with patch.object(self.store, 'ffmpeg', None), self.assertRaisesRegex(ReviewError, 'FFmpeg and FFprobe'):
            self.store.export(self.student)
        self.assertEqual(self.store.read(), before)
        self.assertTrue(self.store.media_path(self.original).is_file())
        self.assertEqual(list(self.store.exports.glob('*.mp4')), [])

    def test_failed_student_preparation_cleans_temporary_copy_and_preserves_review(self):
        from asl_review.video_export import render_video

        before = self.store.read()
        original = self.store.media_path(self.original).read_bytes()
        destination = Path(self.temporary.name) / 'failed.mp4'
        temporary_paths = []
        command = self.store.command

        def fail_preparation(args, *positional, **keywords):
            if Path(str(args[-1])).name == 'student.mp4':
                partial = Path(args[-1])
                partial.write_bytes(b'partial encode')
                temporary_paths.append(partial)
                return subprocess.CompletedProcess(args, 1, b'', b'encoding failed')
            return command(args, *positional, **keywords)

        with patch.object(self.store, 'command', side_effect=fail_preparation):
            with self.assertRaisesRegex(ReviewError, 'Student video preparation failed'):
                render_video(self.store, self.state['submissions'][0], destination)
        self.assertEqual(len(temporary_paths), 1)
        self.assertFalse(temporary_paths[0].parent.exists())
        self.assertFalse(destination.exists())
        self.assertEqual(self.store.read(), before)
        self.assertEqual(self.store.media_path(self.original).read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
