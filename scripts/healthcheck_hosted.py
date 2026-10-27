"""Check the authenticated hosted endpoint from inside the app container."""

import base64
import json
import os
import urllib.request


password = os.environ["ASL_HOSTED_PASSWORD"]
port = os.environ.get("ASL_HOSTED_PORT", "8765")
token = base64.b64encode(f"teacher:{password}".encode()).decode()
request = urllib.request.Request(
    f"http://127.0.0.1:{port}/api/health",
    headers={"Authorization": f"Basic {token}"},
)
with urllib.request.urlopen(request, timeout=4) as response:
    if response.status != 200 or json.load(response).get("mode") != "hosted":
        raise SystemExit("Hosted health check failed")
