import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE = os.getenv("LOADFORGE_CONTROL_URL", "http://127.0.0.1:8788").rstrip("/")


def request(path: str, method: str = "GET"):
    try:
        with urlopen(Request(BASE + path, method=method)) as response:
            return response.status, json.loads(response.read())
    except HTTPError as response:
        return response.code, json.loads(response.read())


status, health = request("/api/health")
assert status == 200 and health["ok"] is True
status, system = request("/api/system")
assert status == 200 and system["demo_mode"] == "DISABLED"
status, demo = request("/api/demo/runs", "POST")
assert status == 503 and demo["error"] == "demo_disabled"
print("public demo kill-switch smoke passed")
