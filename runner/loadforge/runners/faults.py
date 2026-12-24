"""Allowlisted, local Toxiproxy controls for the fixed DemoShop lab."""

from __future__ import annotations

import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

TOXIPROXY_URL = "http://127.0.0.1:8474"
PAYMENT_PROXY = "payment"
REDIS_PROXY = "redis"


def configure_faults(scenario: str, base_url: str = TOXIPROXY_URL) -> None:
    """Apply only the typed toxic associated with an allowlisted scenario."""
    if scenario not in {"healthy", "payment_latency", "redis_down", "retry_storm"}:
        return
    root = base_url.rstrip("/")
    _delete_if_present(
        f"{root}/proxies/{PAYMENT_PROXY}/toxics/loadforge_payment_latency"
    )
    _delete_if_present(f"{root}/proxies/{REDIS_PROXY}/toxics/loadforge_redis_down")
    if scenario == "payment_latency":
        _request(
            "POST",
            f"{root}/proxies/{PAYMENT_PROXY}/toxics",
            {
                "name": "loadforge_payment_latency",
                "type": "latency",
                "attributes": {"latency": 150, "jitter": 25},
            },
        )
    elif scenario == "redis_down":
        _request(
            "POST",
            f"{root}/proxies/{REDIS_PROXY}/toxics",
            {
                "name": "loadforge_redis_down",
                "type": "timeout",
                "attributes": {"timeout": 1000},
            },
        )


def _request(
    method: str, target: str, payload: dict[str, object] | None = None
) -> None:
    body = json.dumps(payload).encode() if payload is not None else None
    request = Request(
        target,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"} if body else {},
    )
    try:
        with urlopen(request, timeout=5) as response:
            if not 200 <= response.status < 300:
                raise RuntimeError(f"Toxiproxy returned HTTP {response.status}")
    except (HTTPError, URLError, OSError) as exc:
        raise RuntimeError(
            f"Toxiproxy fault configuration failed: {type(exc).__name__}"
        ) from exc


def _delete_if_present(target: str) -> None:
    try:
        _request("DELETE", target)
    except RuntimeError as exc:
        if "HTTPError" not in str(exc) and "HTTP 404" not in str(exc):
            raise
