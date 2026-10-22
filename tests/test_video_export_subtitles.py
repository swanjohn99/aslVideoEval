from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from asl_review.store import media_tool
from asl_review.video_export import MIN_TEXT_SUBTITLE, _feedback_timestamp, _ass_filter_path, _build_subtitle_cues, _resolve_cues, _schedule, _wrap_long_words, _write_ass, feedback_note_end


LONG_WORD = '123ghjjhkkhkhkkjdjflasjflajfklasdjfalkdsjfalskdjflkasjflakejflkwejflwkejflkwefjlkfjlkefjlkwefjlkfjlkefjwlekjwlkrjlwkerw'


class SubtitleCueTests(unittest.TestCase):
    def test_feedback_timestamps_use_minutes_and_seconds(self):
        self.assertEqual(_feedback_timestamp({'start': 65.9, 'end': 65.9}), '1:05')
        self.assertEqual(_feedback_timestamp({'start': 65, 'end': 132}), '1:05 \u2013 2:12')
        self.assertEqual(_feedback_timestamp({'start': 3601, 'end': 3601}), '60:01')

    def test_timestamp_uses_top_left_while_subtitle_keeps_default_position(self):
        path = _write_ass([{'start': 0, 'end': 3, 'text': '1:05', 'timestamp': True},
                           {'start': 1, 'end': 3, 'text': 'Practice slowly'}], 640, 480)
        try:
            content = path.read_text(encoding='utf-8')
            self.assertIn(r'{\an7\pos(12,12)}1:05', content)
            self.assertIn(',,Practice slowly', content)
        finally:
            path.unlink(missing_ok=True)

    def test_long_word_wrapping_preserves_text_and_explicit_line_breaks(self):
        text = 'First line\n' + LONG_WORD + '\nLast line'
        result = _wrap_long_words(text, 352, 32)
        self.assertTrue(result.startswith('First line\n'))
        self.assertTrue(result.endswith('\nLast line'))
        self.assertEqual(result.replace('\n', ''), text.replace('\n', ''))
        self.assertGreater(result.count('\n'), text.count('\n'))

    def test_wrapping_without_optional_imaging_packages_keeps_combining_characters_together(self):
        with patch.dict('sys.modules', {'PIL': None}):
            result = _wrap_long_words('a\u0301' * 30, 100, 32)
        self.assertEqual(result.replace('\n', ''), 'a\u0301' * 30)
        self.assertNotIn('\n\u0301', result)
        self.assertGreater(result.count('\n'), 0)

    @unittest.skipUnless(media_tool('ffmpeg'), 'Requires FFmpeg')
    def test_long_unspaced_caption_renders_inside_actual_video_width(self):
        for width in (404, 1280):
            with self.subTest(width=width):
                subtitle = _write_ass([{'start': 0, 'end': 1, 'text': LONG_WORD}], width, 720)
                try:
                    result = subprocess.run(
                        [media_tool('ffmpeg'), '-nostdin', '-v', 'error', '-f', 'lavfi',
                         '-i', f'color=s={width}x720:d=0.1',
                         '-vf', 'subtitles=' + _ass_filter_path(subtitle),
                         '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
                        capture_output=True, timeout=20)
                finally:
                    subtitle.unlink(missing_ok=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                pixels = [(index % width, index // width)
                          for index, pixel in enumerate(result.stdout) if pixel > 180]
                self.assertTrue(pixels, 'Caption is visible')
                self.assertGreaterEqual(min(x for x, _ in pixels), 24)
                self.assertLess(max(x for x, _ in pixels), width - 24)
                self.assertGreater(max(y for _, y in pixels) - min(y for _, y in pixels), 32,
                                   'The entire long word wraps onto multiple lines')

    @unittest.skipUnless(media_tool('ffmpeg'), 'Requires FFmpeg')
    def test_subtitle_filter_handles_special_characters_in_path(self):
        with tempfile.TemporaryDirectory(prefix="Class O'Brien, [1]; ") as directory:
            source = _write_ass([{'start': 0, 'end': 0.1, 'text': 'Test'}], 16, 16)
            subtitle = Path(directory) / 'feedback.ass'
            shutil.move(source, subtitle)
            result = subprocess.run(
                [media_tool('ffmpeg'), '-nostdin', '-v', 'error', '-f', 'lavfi',
                 '-i', 'color=s=16x16:d=0.1', '-vf', 'subtitles=' + _ass_filter_path(subtitle),
                 '-f', 'null', '-'], capture_output=True, text=True, timeout=20,
            )
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_feedback_note_end_matches_preview_rules(self):
        self.assertEqual(feedback_note_end(1, 1.4), 3)
        self.assertEqual(feedback_note_end(1, 1), 3)
        self.assertEqual(feedback_note_end(1, 5), 5)
        self.assertEqual(feedback_note_end(1, 1.2, 8), 8)
        self.assertEqual(feedback_note_end(1, 1.2, 1.5), 3)
        self.assertEqual(MIN_TEXT_SUBTITLE, 2)

    def test_text_only_cue_uses_feedback_duration_with_two_second_floor(self):
        submission = {'feedback': [{'start': 1, 'end': 1.2, 'note': 'Relax shoulders', 'clips': []}]}
        cues = _build_subtitle_cues(submission, 10, [], [], 10, None)
        self.assertEqual(len(cues), 1)
        self.assertAlmostEqual(cues[0]['start'], 1)
        self.assertAlmostEqual(cues[0]['end'], 3)
        self.assertEqual(cues[0]['text'], 'Relax shoulders')

    def test_video_feedback_cue_matches_visible_playback(self):
        item = {'start': 0.5, 'end': 3, 'note': 'Palm out', 'clips': [{}]}
        media = [(object(), {'duration': 0.5})]
        holds, placements = _schedule([(item, media)], 4)
        self.assertEqual(len(placements), 1)
        submission = {'feedback': [item]}
        cues = _build_subtitle_cues(submission, 4, holds, placements, 4, None)
        self.assertEqual(len(cues), 1)
        self.assertAlmostEqual(cues[0]['start'], placements[0]['out_start'])
        self.assertAlmostEqual(cues[0]['end'], placements[0]['out_start'] + placements[0]['visible'])
        self.assertEqual(cues[0]['text'], 'Palm out')

    def test_section_note_wins_over_clip_subtitle(self):
        item = {'start': 0.5, 'end': 3, 'note': 'Palm out', 'clips': [{}]}
        media = [(object(), {'duration': 0.5}, 'Question face')]
        holds, placements = _schedule([(item, media)], 4)
        submission = {'feedback': [item]}
        cues = _build_subtitle_cues(submission, 4, holds, placements, 4, None)
        self.assertEqual(cues[0]['text'], 'Palm out')

    def test_blank_section_note_uses_clip_subtitle(self):
        item = {'start': 0.5, 'end': 3, 'note': '  ', 'clips': [{}]}
        media = [(object(), {'duration': 0.5}, 'Question face')]
        holds, placements = _schedule([(item, media)], 4)
        submission = {'feedback': [item]}
        cues = _build_subtitle_cues(submission, 4, holds, placements, 4, None)
        self.assertEqual(cues[0]['text'], 'Question face')

    def test_blank_clip_subtitle_keeps_section_note(self):
        item = {'start': 0.5, 'end': 3, 'note': 'Palm out', 'clips': [{}]}
        media = [(object(), {'duration': 0.5}, '  ')]
        holds, placements = _schedule([(item, media)], 4)
        submission = {'feedback': [item]}
        cues = _build_subtitle_cues(submission, 4, holds, placements, 4, None)
        self.assertEqual(cues[0]['text'], 'Palm out')

    def test_correction_library_subtitle_when_note_empty(self):
        submission = {'feedback': [], 'correction': {'library_id': 'lib'}}
        cues = _build_subtitle_cues(submission, 4, [], [], 4, {'duration': 2}, {'lib': 'Slow the sign'})
        self.assertEqual(len(cues), 1)
        self.assertEqual(cues[0]['text'], 'Slow the sign')
        self.assertAlmostEqual(cues[0]['start'], 4)

    def test_correction_note_wins_over_library_subtitle(self):
        submission = {'feedback': [], 'correction': {'note': 'Practice slowly', 'library_id': 'lib'}}
        cues = _build_subtitle_cues(submission, 4, [], [], 4, {'duration': 2}, {'lib': 'Slow the sign'})
        self.assertEqual(cues[0]['text'], 'Practice slowly')

    def test_later_feedback_wins_during_overlap(self):
        raw = [
            {'start': 0, 'end': 3, 'text': 'First', 'priority': 0},
            {'start': 1.5, 'end': 4, 'text': 'Second', 'priority': 1.5},
        ]
        cues = _resolve_cues(raw, 4)
        self.assertEqual(cues[0]['text'], 'First')
        self.assertAlmostEqual(cues[0]['end'], 1.5)
        self.assertEqual(cues[1]['text'], 'Second')


if __name__ == '__main__':
    unittest.main()
