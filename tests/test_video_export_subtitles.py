import unittest

from asl_review.video_export import MIN_TEXT_SUBTITLE, _build_subtitle_cues, _resolve_cues, _schedule, feedback_note_end


class SubtitleCueTests(unittest.TestCase):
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
