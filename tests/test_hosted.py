import base64
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from asl_review.hosted_library import HostedLibrary
from asl_review.server import Server, main
from asl_review.store import Conflict, ReviewError


class HostedLibraryTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / "test-results"
        root.mkdir(exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=root)
        self.store = HostedLibrary(Path(self.temporary.name) / "hosted-library")

    def tearDown(self):
        self.temporary.cleanup()

    def test_immutable_media_catalog_and_conflicts(self):
        payload = b"library clip bytes"
        result = self.store.upload(io.BytesIO(payload), len(payload), "response.webm", "a" * 32, {"duration": 4.2})
        self.assertEqual(result["asset"]["id"], "a" * 32)
        self.assertEqual(self.store.media_path("a" * 32).read_bytes(), payload)
        with self.assertRaises(Conflict):
            self.store.upload(io.BytesIO(payload), len(payload), "response.webm", "a" * 32)
        entry = {"id": "entry", "asset_id": "a" * 32, "title": "Old version"}
        catalog = self.store.save({"revision": result["revision"], "entries": [entry]})
        newer = self.store.upload(io.BytesIO(b"new clip"), 8, "response.webm", "b" * 32)
        entry = {**entry, "asset_id": "b" * 32, "title": "New version", "version": 2}
        catalog = self.store.save({"revision": newer["revision"], "entries": [entry]})
        with self.assertRaises(Conflict):
            self.store.save({"revision": result["revision"], "entries": []})
        self.store.save({"revision": catalog["revision"], "entries": []})
        self.assertEqual(self.store.media_path("a" * 32).read_bytes(), payload)
        self.assertEqual(self.store.media_path("b" * 32).read_bytes(), b"new clip")
        self.assertEqual(self.store.read()["entries"], [])

    def test_rejects_missing_asset_and_short_upload(self):
        with self.assertRaises(ReviewError):
            self.store.save({"revision": 0, "entries": [{"id": "x", "asset_id": "b" * 32}]})
        with self.assertRaises(ReviewError):
            self.store.upload(io.BytesIO(b"a"), 2, "clip.webm")
        self.assertEqual(list(self.store.media.iterdir()), [])


class HostedRoutesTests(HostedLibraryTests):
    def setUp(self):
        super().setUp()
        self.origin = "http://127.0.0.1:0000"
        self.server = Server(("127.0.0.1", 0), self.store, "secret", hosted=True, public_origin=self.origin)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        super().tearDown()

    def call(self, path, *, method="GET", body=None, origin=None, auth=True, headers=None):
        request_headers = dict(headers or {})
        if auth:
            request_headers["Authorization"] = "Basic " + base64.b64encode(b"teacher:secret").decode()
        if origin is not None:
            request_headers["Origin"] = origin
        request = urllib.request.Request(self.base + path, data=body, headers=request_headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, response.read(), response.headers
        except urllib.error.HTTPError as error:
            return error.code, error.read(), error.headers

    def test_only_library_routes_and_static_site_are_available(self):
        self.assertEqual(self.call("/", auth=False)[0], 401)
        self.assertIn(b"hosted.js", self.call("/")[1])
        self.assertEqual(json.loads(self.call("/api/health")[1])["mode"], "hosted")
        self.assertEqual(self.call("/api/hosted/library")[0], 200)
        for path in ("/api/state", "/api/folders", "/api/export", "/media/" + "a" * 32):
            self.assertEqual(self.call(path)[0], 404)
        self.assertEqual(self.call("/api/state", method="POST", body=b"{}", origin=self.origin)[0], 404)

    def test_origin_auth_range_and_library_write(self):
        body = b"a small library movie"
        headers = {"X-Filename": "clip.webm", "X-Asset-Id": "c" * 32, "X-Metadata": "%7B%22duration%22%3A3%7D"}
        self.assertEqual(self.call("/api/hosted/media", method="POST", body=body, origin="https://wrong.example", headers=headers)[0], 400)
        self.assertEqual(self.call("/api/hosted/media", method="POST", body=body, headers=headers)[0], 400)
        status, payload, _ = self.call("/api/hosted/media", method="POST", body=body, origin=self.origin, headers=headers)
        self.assertEqual(status, 201)
        asset = json.loads(payload)["asset"]
        self.assertEqual(asset["id"], "c" * 32)
        status, payload, headers = self.call("/api/hosted/media/" + "c" * 32, headers={"Range": "bytes=2-7"})
        self.assertEqual(status, 206)
        self.assertEqual(payload, body[2:8])
        self.assertEqual(headers["Content-Range"], f"bytes 2-7/{len(body)}")
        self.assertEqual(self.call("/api/hosted/media/" + "c" * 32, auth=False)[0], 401)


class HostedBindTests(unittest.TestCase):
    def test_hosted_bind_defaults_to_loopback_and_can_use_container_network(self):
        test_root = Path(__file__).resolve().parents[1] / "test-results"
        test_root.mkdir(exist_ok=True)
        for bind_args, expected_host in (([], "127.0.0.1"), (["--hosted-bind", "0.0.0.0"], "0.0.0.0")):
            with self.subTest(expected_host=expected_host), tempfile.TemporaryDirectory(dir=test_root) as data, \
                 patch.dict(os.environ, {"ASL_HOSTED_PASSWORD": "test-password"}), \
                 patch.object(sys, "argv", ["server", "--hosted", "--public-origin", "https://review.example.org", "--data", data, *bind_args]), \
                 patch("asl_review.server.Server") as server:
                main()
                self.assertEqual(server.call_args.args[0], (expected_host, 8765))

    def test_hosted_bind_rejected_without_hosted_mode(self):
        with patch.object(sys, "argv", ["server", "--hosted-bind", "0.0.0.0"]):
            with self.assertRaises(SystemExit) as error:
                main()
        self.assertEqual(error.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
