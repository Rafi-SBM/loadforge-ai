import json
import os
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE = os.getenv("LOADFORGE_CONTROL_URL", "http://127.0.0.1:8787").rstrip("/")
with urlopen(BASE + "/") as response:
    assert response.status == 200 and b"loadforge" in response.read().lower()


def call(path, method="GET", payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    request = Request(
        BASE + path,
        data=data,
        method=method,
        headers={
            "content-type": "application/json",
            "cf-connecting-ip": f"10.0.0.{os.getpid() % 250 + 1}",
            "x-forwarded-for": f"loadforge-smoke-{os.getpid()}",
        },
    )
    try:
        with urlopen(request) as response:
            return response.status, json.loads(response.read())
    except HTTPError as response:
        return response.code, json.loads(response.read())


status, health = call("/api/health")
assert status == 200 and health["ok"] is True
status, auth = call("/api/auth/github/start")
if os.getenv("GITHUB_CLIENT_ID"):
    assert (
        status == 200
        and "github.com/login/oauth/authorize" in auth["authorize_url"]
        and "code_challenge=" in auth["authorize_url"]
        and "state=" in auth["authorize_url"]
    )
else:
    assert status == 503 and auth["error"] == "github_auth_not_configured"
status, system = call("/api/system")
assert status == 200 and system["d1_schema"] == "v5"
status, run = call("/api/demo/runs", "POST", {"max_rps": 300})
if os.getenv("DEMO_REPOSITORY") and os.getenv("DEMO_GITHUB_TOKEN"):
    assert status == 202 and run["status"] == "QUEUED"
    status, loaded = call("/api/runs/" + run["id"])
    assert status == 200 and loaded["run"]["id"] == run["id"]
    status, events = call("/api/runs/" + run["id"] + "/events")
    assert status == 200 and (
        not events["events"] or events["events"][0]["type"] == "RUN_STARTED"
    )
    status, cancelled = call("/api/runs/" + run["id"] + "/cancel", "POST")
    assert (
        status == 200
        and cancelled["cancelled"] is True
        and cancelled["run"]["status"] == "CANCELLED"
    )
    status, events = call("/api/runs/" + run["id"] + "/events")
    assert status == 200 and events["events"][-1]["type"] == "RUN_CANCELLED"
else:
    assert status == 503 and run["error"] == "demo_runner_not_configured"
print("worker API smoke passed")
