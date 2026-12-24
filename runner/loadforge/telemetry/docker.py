from __future__ import annotations

import json
import os
import re
import resource
import subprocess
from typing import Any

_SAFE_PROJECT = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$")
_SAFE_SERVICE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$")
_SAFE_CONTAINER = re.compile(r"^[a-f0-9]{12,64}$")
_SIZE_UNITS = {
    "b": 1,
    "kb": 1_000,
    "mb": 1_000_000,
    "gb": 1_000_000_000,
    "kib": 1_024,
    "mib": 1_048_576,
    "gib": 1_073_741_824,
}


def _bytes(value: object) -> float:
    match = re.fullmatch(
        r"\s*([0-9]+(?:\.[0-9]+)?)\s*([kmgt]?i?b)\s*",
        str(value),
        re.IGNORECASE,
    )
    if not match:
        return 0.0
    return float(match.group(1)) * _SIZE_UNITS[match.group(2).lower()]


def _io_pair(value: object) -> tuple[float, float]:
    parts = str(value).split("/")
    return (_bytes(parts[0]), _bytes(parts[1])) if len(parts) == 2 else (0.0, 0.0)


def _container_id(project: str, service: str) -> str | None:
    if not _SAFE_PROJECT.fullmatch(project) or not _SAFE_SERVICE.fullmatch(service):
        raise ValueError("invalid Compose project or service name")
    result = subprocess.run(
        [
            "docker",
            "ps",
            "--filter",
            f"label=com.docker.compose.project={project}",
            "--filter",
            f"label=com.docker.compose.service={service}",
            "--format",
            "{{.ID}}",
        ],
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    )
    return result.stdout.split()[0] if result.stdout.split() else None


def collect_container_stats(project: str) -> list[dict[str, Any]]:
    if not _SAFE_PROJECT.fullmatch(project):
        raise ValueError("invalid compose project name")
    ids = subprocess.run(
        [
            "docker",
            "ps",
            "--filter",
            f"label=com.docker.compose.project={project}",
            "--format",
            "{{.ID}}",
        ],
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    ).stdout.split()
    if not ids:
        return []
    result = subprocess.run(
        ["docker", "stats", "--no-stream", "--format", "{{json .}}", *ids],
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    )
    rows = []
    for line in result.stdout.splitlines():
        try:
            item = json.loads(line)
            rows.append(
                {
                    "name": item.get("Name"),
                    "cpu_pct": float(str(item.get("CPUPerc", "0")).rstrip("%")),
                    "memory_usage": item.get("MemUsage"),
                    "memory_pct": float(str(item.get("MemPerc", "0")).rstrip("%")),
                    "network_io": item.get("NetIO"),
                    "block_io": item.get("BlockIO"),
                }
            )
        except (ValueError, json.JSONDecodeError):
            continue
    return rows


def normalize_container_stats(rows: list[dict[str, Any]]) -> dict[str, float]:
    """Reduce Docker's per-container output to stable, report-safe metrics."""
    if not rows:
        return {"container_count": 0.0, "cpu_pct_sum": 0.0, "memory_pct_max": 0.0}
    result = {
        "container_count": float(len(rows)),
        "cpu_pct_sum": round(sum(float(row.get("cpu_pct", 0.0)) for row in rows), 3),
        "cpu_pct_max": round(max(float(row.get("cpu_pct", 0.0)) for row in rows), 3),
        "memory_pct_max": round(
            max(float(row.get("memory_pct", 0.0)) for row in rows), 3
        ),
    }
    network = [_io_pair(row.get("network_io", "")) for row in rows]
    block = [_io_pair(row.get("block_io", "")) for row in rows]
    result.update(
        {
            "network_rx_bytes": round(sum(item[0] for item in network), 3),
            "network_tx_bytes": round(sum(item[1] for item in network), 3),
            "block_read_bytes": round(sum(item[0] for item in block), 3),
            "block_write_bytes": round(sum(item[1] for item in block), 3),
        }
    )
    # Preserve stable service-specific aliases used by diagnostic rules while
    # keeping arbitrary container names out of the uploaded evidence shape.
    api_rows = [row for row in rows if "api" in str(row.get("name", "")).lower()]
    if api_rows:
        result["api_cpu_pct"] = round(float(api_rows[0].get("cpu_pct", 0.0)), 3)
        result["api_mem_pct"] = round(float(api_rows[0].get("memory_pct", 0.0)), 3)
    return result


def collect_runner_stats() -> dict[str, float]:
    """Return process/host indicators without collecting environment variables."""
    usage = resource.getrusage(resource.RUSAGE_SELF)
    result = {
        "process_cpu_seconds": round(float(usage.ru_utime + usage.ru_stime), 3),
        "process_memory_max_mb": round(
            float(usage.ru_maxrss)
            / (1024 * 1024 if os.uname().sysname == "Darwin" else 1024),
            3,
        ),
    }
    try:
        load = float(os.getloadavg()[0])
        cpu_count = max(1, os.cpu_count() or 1)
        result["host_load_1m"] = round(load, 3)
        result["host_cpu_count"] = float(cpu_count)
        result["host_load_pct"] = round(load / cpu_count * 100, 3)
    except (AttributeError, OSError):
        pass
    return result


def collect_postgres_stats(project: str, service: str = "postgres") -> dict[str, float]:
    """Run one fixed, read-only query; never accepts SQL from config or a model."""
    container = _container_id(project, service)
    if not container:
        return {"available": 0.0}
    if not _SAFE_CONTAINER.fullmatch(container):
        raise ValueError("invalid container id")
    query = (
        "SELECT count(*) FILTER (WHERE state='active')::float, "
        "count(*) FILTER (WHERE state='idle')::float, "
        "count(*) FILTER (WHERE wait_event IS NOT NULL)::float, "
        "current_setting('max_connections')::float "
        "FROM pg_stat_activity"
    )
    result = subprocess.run(
        [
            "docker",
            "exec",
            container,
            "psql",
            "-U",
            "postgres",
            "-d",
            "demoshop",
            "-Atc",
            query,
        ],
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    )
    values = result.stdout.strip().split("|")
    if len(values) != 4:
        return {"available": 1.0}
    return {
        "available": 1.0,
        "connections_active": float(values[0]),
        "connections_idle": float(values[1]),
        "connections_waiting": float(values[2]),
        "connections_max": float(values[3]),
    }


def collect_redis_stats(project: str, service: str = "redis") -> dict[str, float]:
    """Collect a fixed subset of Redis INFO fields and discard raw output."""
    container = _container_id(project, service)
    if not container:
        return {"available": 0.0}
    if not _SAFE_CONTAINER.fullmatch(container):
        raise ValueError("invalid container id")
    result = subprocess.run(
        [
            "docker",
            "exec",
            container,
            "redis-cli",
            "INFO",
            "clients",
            "stats",
            "memory",
        ],
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    )
    allowed = {
        "connected_clients",
        "instantaneous_ops_per_sec",
        "keyspace_hits",
        "keyspace_misses",
        "evicted_keys",
        "used_memory",
        "used_memory_peak",
        "maxmemory",
    }
    values = {}
    for line in result.stdout.splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        if key in allowed:
            try:
                values[key] = float(value.strip())
            except ValueError:
                pass
    values["available"] = 1.0
    return values
