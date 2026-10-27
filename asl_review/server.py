from __future__ import annotations

import argparse
import base64
import hmac
import json
import os
import mimetypes
import re
import shutil
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from .store import ROOT, Conflict, ReviewError, Store, safe_export_name
from .hosted_library import HostedLibrary


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, store, password=None, hosted=False, public_origin=None):
        self.store = store
        self.password = password
        self.hosted = hosted
        self.public_origin = public_origin
        super().__init__(address, Handler)


class Handler(BaseHTTPRequestHandler):
    server_version = "ASLReview/1.0"

    def authorized(self):
        if not self.server.password:
            return True
        expected = 'Basic ' + base64.b64encode(('teacher:' + self.server.password).encode()).decode()
        if hmac.compare_digest(self.headers.get('Authorization', ''), expected):
            return True
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Basic realm="Still ASL Review", charset="UTF-8"')
        self.send_header('Content-Length', '0')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        return False

    def log_message(self, message, *args):
        if not (args and str(args[0]).startswith("/media/")):
            super().log_message(message, *args)

    def json_response(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(payload)

    def body(self):
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 8 * 1024 * 1024:
            raise ReviewError("Request size is invalid.")
        if "application/json" not in self.headers.get("Content-Type", ""):
            raise ReviewError("A JSON request is required.")
        return json.loads(self.rfile.read(length))

    def same_origin(self):
        origin = self.headers.get("Origin")
        expected = self.server.public_origin if self.server.hosted else "http://" + self.headers.get("Host", "")
        if (self.server.hosted and not origin) or (origin and origin != expected):
            raise ReviewError("Only this local app can modify the workspace.")

    def client_is_localhost(self):
        host = self.client_address[0]
        if host.startswith("::ffff:"):
            host = host.rsplit(":", 1)[-1]
        return host in ("127.0.0.1", "::1")

    def serve_file(self, path, head=False):
        if not path.is_file():
            self.json_response({"error": "File not found"}, 404)
            return
        size = path.stat().st_size
        start, end = 0, size - 1
        partial = False
        header = self.headers.get("Range")
        if header:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", header)
            if not match or not any(match.groups()):
                self.send_error(416)
                return
            first, last = match.groups()
            if first:
                start = int(first)
                end = min(int(last), end) if last else end
            else:
                start = max(0, size - int(last))
            if start > end or start >= size:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            partial = True
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-cache" if path.suffix in (".html", ".js", ".css") else "private, max-age=3600")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if path.suffix == ".html":
            self.send_header("Permissions-Policy", "camera=(self), microphone=(self), gamepad=(self)")
        self.end_headers()
        if head:
            return
        with path.open("rb") as source:
            source.seek(start)
            remaining = end - start + 1
            while remaining:
                block = source.read(min(1024 * 1024, remaining))
                if not block:
                    break
                self.wfile.write(block)
                remaining -= len(block)

    def dispatch_get(self, head=False):
        route = unquote(urlparse(self.path).path)
        if self.server.hosted:
            if route == "/api/health":
                self.json_response({"ok": True, "mode": "hosted"})
            elif route == "/api/hosted/library":
                self.json_response(self.server.store.read())
            elif re.fullmatch(r"/api/hosted/media/[a-f0-9]{32}", route):
                self.serve_file(self.server.store.media_path(route.rsplit("/", 1)[1]), head)
            elif route.startswith("/api/") or route.startswith(("/media/", "/exports/", "/preview/", "/evaluated-")):
                self.json_response({"error": "Unavailable in hosted mode"}, 404)
            else:
                web = (ROOT / "web").resolve()
                path = (web / ("hosted.html" if route == "/" else route.lstrip("/"))).resolve()
                if web not in path.parents:
                    self.json_response({"error": "File not found"}, 404)
                else:
                    self.serve_file(path, head)
            return
        if route == "/api/state":
            query = parse_qs(urlparse(self.path).query, keep_blank_values=True)
            self.json_response(self.server.store.read(source_folder=query.get("source_folder", [None])[0]))
        elif route == "/evaluated-media":
            query = parse_qs(urlparse(self.path).query)
            self.serve_file(self.server.store.evaluated_media_path(query.get("path", [""])[0]), head)
        elif route == "/evaluated-thumbnail":
            query = parse_qs(urlparse(self.path).query)
            self.serve_file(self.server.store.evaluated_thumbnail_path(query.get("path", [""])[0]), head)
        elif route == "/api/health":
            self.json_response({"ok": True, "app": "ASL Review"})
        elif route == "/api/cleanup":
            self.json_response(self.server.store.cleanup_plan())
        elif route.startswith("/evaluated-video/"):
            self.serve_file(self.server.store.cleaned_video_path(route.rsplit("/", 1)[1]), head)
        elif re.fullmatch(r"/api/tracking/[a-f0-9]{32}", route):
            self.json_response(self.server.store.tracking_status(route.rsplit("/", 1)[1]))
        elif re.fullmatch(r"/api/export/(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})", route):
            self.json_response(self.server.store.export_status(route.rsplit("/", 1)[1]))
        elif re.fullmatch(r"/media/[a-f0-9]{32}/tracking-points", route):
            self.serve_file(self.server.store.media_path(route.split("/")[2], tracking="points"), head)
        elif re.fullmatch(r"/media/[a-f0-9]{32}/tracking", route):
            self.serve_file(self.server.store.media_path(route.split("/")[2], tracking=True), head)
        elif re.fullmatch(r"/media/[a-f0-9]{32}(?:/thumb)?", route):
            self.serve_file(self.server.store.media_path(route.split("/")[2], route.endswith("/thumb")), head)
        elif route.startswith("/exports/") and safe_export_name(route[len("/exports/"):]):
            self.serve_file(self.server.store.export_path(route.rsplit("/", 1)[1]), head)
        elif route.startswith("/preview/"):
            payload = self.server.store.preview(route.split("/")[-1]).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if not head:
                self.wfile.write(payload)
        else:
            web = (ROOT / "web").resolve()
            path = (web / ("index.html" if route == "/" else route.lstrip("/"))).resolve()
            if web not in path.parents:
                self.json_response({"error": "File not found"}, 404)
            else:
                self.serve_file(path, head)

    def do_GET(self):
        if not self.authorized():
            return
        try:
            self.dispatch_get()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (ReviewError, FileNotFoundError) as error:
            self.json_response({"error": str(error)}, 404)

    def do_HEAD(self):
        if not self.authorized():
            return
        try:
            self.dispatch_get(True)
        except ReviewError as error:
            self.json_response({"error": str(error)}, 404)

    def do_POST(self):
        if not self.authorized():
            return
        try:
            self.same_origin()
            route = urlparse(self.path).path
            if self.server.hosted:
                if route == "/api/hosted/library":
                    self.json_response(self.server.store.save(self.body()))
                elif route == "/api/hosted/media":
                    filename = unquote(self.headers.get("X-Filename", "clip.webm"))
                    asset_id = self.headers.get("X-Asset-Id") or None
                    metadata = json.loads(unquote(self.headers.get("X-Metadata", "{}")))
                    self.json_response(self.server.store.upload(self.rfile, int(self.headers.get("Content-Length", 0)), filename, asset_id, metadata), 201)
                else:
                    self.json_response({"error": "Unavailable in hosted mode"}, 404)
                return
            if route == "/api/state":
                data = self.body()
                revision = self.server.store.save(data["state"], data["revision"], preserve_view=data.get("local_view", False))
                self.json_response({"revision": revision})
            elif route == "/api/assets":
                filename = unquote(self.headers.get("X-Filename", "recording.webm"))
                kind = self.headers.get("X-Kind", "submission")
                if kind not in ("submission", "reference", "correction"):
                    raise ReviewError("Unknown upload kind.")
                folder = self.headers.get("X-Source-Folder")
                result = self.server.store.upload(self.rfile, int(self.headers.get("Content-Length", 0)), filename, kind,
                                                source_folder=unquote(folder) if folder is not None else None)
                self.json_response({"asset": result}, 201)
            elif route == "/api/tracking":
                data = self.body()
                self.json_response(self.server.store.start_tracking(data["asset_id"]), 202)
            elif route == "/api/playback-error":
                data = self.body()
                self.json_response(self.server.store.report_playback_error(data["asset_id"], data["reason"]))
            elif route == "/api/trim":
                data = self.body()
                self.json_response({"asset": self.server.store.trim(data["asset_id"], data["start"], data["end"])}, 201)
            elif route == "/api/export/rendered":
                if self.headers.get("Content-Type") != "video/mp4":
                    raise ReviewError("A rendered MP4 video is required.")
                query = parse_qs(urlparse(self.path).query, keep_blank_values=True)
                self.json_response(self.server.store.save_rendered_export(
                    self.rfile, int(self.headers.get("Content-Length", 0)),
                    query.get("submission_id", [""])[0], int(self.headers.get("X-Revision", -1)),
                    query.get("source_folder", [None])[0]))
            elif route == "/api/export":
                data = self.body()
                fmt = data.get("format", "video")
                if fmt == "video":
                    self.json_response(self.server.store.start_export(data["submission_id"], fmt, data.get("source_folder")), 202)
                else:
                    self.json_response(self.server.store.export(data["submission_id"], fmt, data.get("source_folder")))
            elif route == "/api/folders":
                data = self.body()
                self.json_response(self.server.store.browse_folders(data.get("path", "")))
            elif route == "/api/open-source-folder":
                if not self.client_is_localhost():
                    raise ReviewError("Open folder is available on the computer running Still.")
                data = self.body()
                self.json_response(self.server.store.open_source_folder(data["path"]))
            elif route == "/api/source-folder":
                data = self.body()
                self.json_response(self.server.store.configure_source_folder(data["path"], data["revision"]))
            elif route == "/api/folder-view":
                data = self.body()
                self.json_response(self.server.store.folder_view(data["path"], data.get("assignment_id"), data.get("revision")))
            elif route == "/api/import-source":
                data = self.body()
                self.json_response(self.server.store.import_source_folder(data["assignment_id"], data["revision"]))
            elif route == "/api/pick-source-folder":
                if not self.client_is_localhost():
                    raise ReviewError("Browse for video opens on the computer running Still. Use http://127.0.0.1/ on that machine.")
                data = self.body()
                self.json_response(self.server.store.pick_and_import_source_folder(
                    data.get("assignment_id"), data.get("revision"), data.get("initial", ""), data.get("local_view", False)))
            elif route == "/api/pick-reference":
                if not self.client_is_localhost():
                    raise ReviewError("Import clip opens on the computer running Still. Use http://127.0.0.1/ on that machine.")
                data = self.body()
                self.json_response(self.server.store.pick_and_import_reference(data.get("initial", "")))
            elif route == "/api/delete-library-clip":
                data = self.body()
                self.json_response(self.server.store.delete_library_clip(data["id"], data["revision"]))
            elif route == "/api/cleanup":
                data = self.body()
                self.json_response(self.server.store.cleanup_reviews(data["submission_ids"], data["revision"]))
            else:
                print(f"Unknown endpoint: POST {route}", flush=True)
                self.json_response({"error": "Unknown endpoint"}, 404)
        except Conflict as error:
            self.json_response({"error": str(error)}, 409)
        except (ReviewError, KeyError, TypeError, ValueError) as error:
            self.json_response({"error": str(error)}, 400)
        except Exception as error:
            print(f"Request failed: {type(error).__name__}: {error}", flush=True)
            self.json_response({"error": "This operation failed. Saved work remains intact; see the server terminal for details."}, 500)


def main():
    parser = argparse.ArgumentParser(description="Local manual ASL video review")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--lan", action="store_true", help="Listen on the LAN; requires ASL_LAN_PASSWORD")
    parser.add_argument("--data", type=Path, default=ROOT / "data")
    parser.add_argument("--no-demos", action="store_true")
    parser.add_argument("--hosted", action="store_true", help="Serve the browser-only local-folder app and private remote library")
    parser.add_argument("--hosted-bind", choices=("127.0.0.1", "0.0.0.0"), default="127.0.0.1",
                        help="Hosted listener address; use 0.0.0.0 only inside a private container network")
    parser.add_argument("--public-origin", help="Exact external HTTPS origin, such as https://review.example.org")
    options = parser.parse_args()
    if options.hosted:
        origin = options.public_origin or ""
        if not (re.fullmatch(r"https://[^/]+", origin) or re.fullmatch(r"http://(?:localhost|127\.0\.0\.1)(?::\d+)?", origin)):
            parser.error("Hosted mode requires --public-origin https://hostname (loopback HTTP is allowed for local testing).")
        password = os.environ.get("ASL_HOSTED_PASSWORD")
        if not password:
            parser.error("Hosted mode requires ASL_HOSTED_PASSWORD.")
        store = HostedLibrary(options.data / "hosted-library")
        server = Server((options.hosted_bind, options.port), store, password, hosted=True, public_origin=options.public_origin)
        print(f"Hosted ASL Review listening on port {server.server_port}; publish it only behind HTTPS at {options.public_origin}.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nStopping.", flush=True)
        finally:
            server.server_close()
        return
    if options.hosted_bind != "127.0.0.1":
        parser.error("--hosted-bind is only available with --hosted.")
    password = os.environ.get('ASL_LAN_PASSWORD') if options.lan else None
    if options.lan and not password:
        parser.error('LAN mode requires an access code. Run your platform launcher with --lan (start.cmd on Windows, start.command or start.sh on macOS).')
    store = Store(options.data, seed=not options.no_demos)
    try:
        server = Server(("0.0.0.0" if options.lan else "127.0.0.1", options.port), store, password)
    except OSError as error:
        parser.exit(1, f"Cannot start on port {options.port}: {error}\nTry --port 8766.\n")
    from .tracking import tracking_installed
    tracking_line = "Finger and mouth tracking: ready" if tracking_installed() else "Finger and mouth tracking: run pip install -r requirements.txt, then restart"
    print(f"ASL Review is ready: http://127.0.0.1:{server.server_port}/\nWorkspace: {options.data.resolve()}\n{tracking_line}\nPress Ctrl+C to stop.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping.", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
