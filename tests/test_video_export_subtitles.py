from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from asl_review.store import media_tool
from asl_review.video_export import MIN_TEXT_SUBTITLE, _ass_filter_path, _build_subtitle_cues, _resolve_cues, _schedule, _write_ass, feedback_note_end


class SubtitleCueTests(unittest.TestCase):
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
