from __future__ import annotations

import time
from typing import Literal
from urllib.error import URLError
from urllib.request import Request, urlopen


class ReadinessFailure(RuntimeError):
    """A lab could not become ready; this is not a performance result."""


def wait_for_health(
    base_url: str, health_path: str, timeout_seconds: int
) -> dict[str, object]:
    """Probe only the configured local service health endpoint until ready."""
    target = base_url.rstrip("/") + "/" + health_path.lstrip("/")
    deadline = time.monotonic() + timeout_seconds
    attempts = 0
    last_error = "health endpoint did not respond"
    while time.monotonic() < deadline:
        attempts += 1
        try:
            response = urlopen(Request(target, method="GET"), timeout=3)
            if 200 <= response.status < 300:
                # Require two successful observations to avoid starting a load
                # test during a transient container restart.
                second = urlopen(Request(target, method="GET"), timeout=3)
                if 200 <= second.status < 300:
                    return {"status": "PASS", "url": target, "attempts": attempts}
                last_error = f"health returned HTTP {second.status} on confirmation"
                continue
            last_error = f"health returned HTTP {response.status}"
        except (OSError, URLError) as exc:
            last_error = type(exc).__name__
        time.sleep(1)
    raise ReadinessFailure(
        f"FAILED_PREFLIGHT: health check failed after {attempts} attempts: {last_error}"
    )


def probe_scenario(
    base_url: str,
    method: Literal["GET", "POST", "PUT", "PATCH"],
    path: str,
    body: bytes | None,
    expected_status: list[int],
) -> dict[str, object]:
    """Run one configured functional request before any performance traffic."""
    target = base_url.rstrip("/") + "/" + path.lstrip("/")
    request = Request(
        target,
        data=body if method != "GET" else None,
        method=method,
        headers={"Content-Type": "application/json"} if body else {},
    )
    try:
        with urlopen(request, timeout=5) as response:
            status = response.status
    except URLError as exc:
        raise ReadinessFailure(
            f"FAILED_PREFLIGHT: scenario probe could not reach {path}: {type(exc).__name__}"
        ) from exc
    if status not in expected_status:
        raise ReadinessFailure(
            f"FAILED_PREFLIGHT: scenario probe returned HTTP {status}; expected {expected_status}"
        )
    return {"status": "PASS", "url": target, "http_status": status}
