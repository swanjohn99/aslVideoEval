import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from asl_review.rendered_export import receive_mp4
from asl_review.store import Conflict, ReviewError


def box(kind, payload=b'payload'):
    return (len(payload) + 8).to_bytes(4, 'big') + kind + payload


class RenderedContainerTests(unittest.TestCase):
    def test_checks_complete_container_and_rejects_incomplete_or_invalid_uploads(self):
        valid = box(b'ftyp') + box(b'moov') + box(b'mdat')
        root = Path(__file__).resolve().parents[1] / 'test-results'
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as folder:
            destination = Path(folder) / 'video.mp4'
            receive_mp4(io.BytesIO(valid), len(valid), destination)
            self.assertEqual(destination.read_bytes(), valid)
            for index, payload in enumerate([valid[:-1], box(b'ftyp'), b'not a video', box(b'moov') + box(b'mdat')]):
                with self.assertRaises(ReviewError):
                    receive_mp4(io.BytesIO(payload), len(payload), Path(folder) / f'bad{index}.mp4')
            with self.assertRaisesRegex(ReviewError, 'interrupted'):
                receive_mp4(io.BytesIO(valid[:-1]), len(valid), Path(folder) / 'interrupted.mp4')


class RenderedSaveTests(unittest.TestCase):
    def setUp(self):
        from tests.test_app import WorkstationTests
        self.case = WorkstationTests()
        self.case.setUp()
        self.store = self.case.store
        self.payload = box(b'ftyp') + box(b'moov') + box(b'mdat')
        self.case.state['submissions'][0]['feedback'][0]['note'] = 'Rendered feedback'
        self.case.save()

    def tearDown(self):
        self.case.tearDown()

    def save_video(self, payload=None, revision=None):
        payload = self.payload if payload is None else payload
        return self.store.save_rendered_export(io.BytesIO(payload), len(payload), self.case.student,
            self.store.read()['revision'] if revision is None else revision)

    def test_saves_without_media_tools_and_versions_previous_exports(self):
        self.store.ffmpeg = self.store.ffprobe = None
        with patch.object(self.store, 'command', side_effect=AssertionError('No media command allowed')):
            first = self.save_video()
            second = self.save_video()
        path = Path(second['saved_path'])
        self.assertEqual(path.parent.name, 'evaluated')
        self.assertEqual(path.read_bytes(), self.payload)
        self.assertTrue(path.with_name(path.stem + ' (1).mp4').exists())
        self.assertEqual(second['export_count'], first['export_count'] + 1)

    def test_rejects_stale_and_invalid_uploads_without_replacing_a_completed_export(self):
        result = self.save_video()
        path = Path(result['saved_path'])
        with self.assertRaises(Conflict):
            self.save_video(revision=-1)
        with self.assertRaises(ReviewError):
            self.save_video(payload=b'invalid mp4')
        self.assertEqual(path.read_bytes(), self.payload)
        self.assertFalse(list(path.parent.glob('*(1)*')))

    def test_upload_interruption_removes_the_partial_file(self):
        with self.assertRaises(ReviewError):
            self.store.save_rendered_export(io.BytesIO(self.payload[:-3]), len(self.payload), self.case.student, self.store.read()['revision'])
        self.assertFalse(list(self.store.directory.rglob('*.browser.mp4')))

    def test_revision_change_during_upload_keeps_the_previous_export(self):
        result = self.save_video()
        revision = self.store.read()['revision']
        store = self.store
        class EditingStream(io.BytesIO):
            def read(self, size):
                state = store.read()['state']
                state['submissions'][0]['feedback'][0]['note'] = 'Changed during upload'
                store.save(state, store.read()['revision'])
                return super().read(size)
        with self.assertRaises(Conflict):
            store.save_rendered_export(EditingStream(self.payload), len(self.payload), self.case.student, revision)
        self.assertEqual(Path(result['saved_path']).read_bytes(), self.payload)
        self.assertFalse(list(Path(result['saved_directory']).glob('*(1)*')))

    def test_failed_workspace_save_restores_the_previous_file(self):
        result = self.save_video()
        newer = box(b'ftyp', b'new brand') + box(b'moov') + box(b'mdat')
        with patch.object(self.store, 'save', side_effect=ReviewError('save failed')):
            with self.assertRaisesRegex(ReviewError, 'save failed'):
                self.save_video(payload=newer)
        self.assertEqual(Path(result['saved_path']).read_bytes(), self.payload)
        self.assertFalse(list(Path(result['saved_directory']).glob('*(1)*')))
