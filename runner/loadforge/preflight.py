from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import yaml
from pydantic import ValidationError

from .config import load_config
from .schemas.runner import PreflightCheck, PreflightResult, RunSpec


def _check(name, ok, message, remediation=None):
    return PreflightCheck(
        name=name,
        status="PASS" if ok else "FAIL",
        message=message,
        remediation=remediation,
    )


def _available_memory_mb() -> int | None:
    try:
        pages = os.sysconf("SC_AVPHYS_PAGES")
        size = os.sysconf("SC_PAGE_SIZE")
        return int(pages * size / (1024 * 1024))
    except (AttributeError, OSError, ValueError):
        return None


class ModelProviderSmokeError(RuntimeError):
    """The configured model provider did not pass the connectivity smoke."""


def _probe_model_provider(model: str) -> str:
    """Run a minimal provider-only smoke without sending repository data.

    The provider SDK is optional. It is imported only for an explicitly
    configured model, so deterministic runs and ordinary CI never make a
    network call. Google GenAI supports both ``GEMINI_API_KEY`` and its ADC /
    Vertex configuration through the default client constructor.
    """
    try:
        from google import genai
    except ImportError as exc:
        raise ModelProviderSmokeError(
            "Google GenAI SDK is unavailable; install the ADK/model dependencies"
        ) from exc

    try:
        api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        client_kwargs = {"api_key": api_key} if api_key else {}
        client = genai.Client(**client_kwargs)
        response = client.models.generate_content(
            model=model,
            contents=(
                'Return exactly this JSON object and no markdown: {"ok":true}. '
                "This is a provider connectivity smoke; do not use tools or external data."
            ),
        )
        text = (getattr(response, "text", None) or "").strip()
        payload = json.loads(text)
        if payload != {"ok": True}:
            raise ValueError("model provider smoke response failed schema validation")
    except ModelProviderSmokeError:
        raise
    except Exception as exc:
        detail = str(exc) or "provider request failed"
        raise ModelProviderSmokeError(f"model provider smoke failed: {detail}") from exc
    return "Provider responded to the typed JSON smoke"


def run_preflight(spec: RunSpec, workspace: str | Path = ".") -> PreflightResult:
    root = Path(workspace).resolve()
    checks = []
    capabilities = []
    try:
        config = load_config(root / "loadforge.yaml")
        compose = (root / config.service.compose_file).resolve()
        safe = compose.is_relative_to(root)
        checks.append(
            _check(
                "config",
                safe and compose.exists(),
                "loadforge.yaml and repository-relative Compose path are valid",
                "Fix loadforge.yaml paths",
            )
        )
        if safe and compose.exists():
            capabilities.append("compose")
            try:
                subprocess.run(
                    ["docker", "compose", "-f", str(compose), "config", "--quiet"],
                    cwd=root,
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                checks.append(
                    _check(
                        "compose_config", True, "Docker Compose configuration is valid"
                    )
                )
            except (OSError, subprocess.SubprocessError) as exc:
                checks.append(
                    _check(
                        "compose_config",
                        False,
                        f"Compose configuration is invalid: {exc}",
                        "Fix the configured Compose file",
                    )
                )
    except (OSError, TypeError, ValueError, yaml.YAMLError, ValidationError) as exc:
        checks.append(
            _check(
                "config",
                False,
                str(exc),
                "Fix loadforge.yaml before starting a performance test",
            )
        )
    docker = shutil.which("docker") is not None
    checks.append(
        _check(
            "docker",
            docker,
            "Docker executable is available",
            "Install Docker Engine and Docker Compose",
        )
    )
    if docker:
        try:
            subprocess.run(
                ["docker", "compose", "version"],
                cwd=root,
                check=True,
                capture_output=True,
                text=True,
                timeout=10,
            )
            capabilities.append("docker_compose")
            checks.append(_check("compose_cli", True, "Docker Compose is available"))
        except (OSError, subprocess.SubprocessError) as exc:
            checks.append(
                _check(
                    "compose_cli",
                    False,
                    f"Compose unavailable: {exc}",
                    "Install the Docker Compose plugin",
                )
            )
    disk = shutil.disk_usage(root)
    checks.append(
        _check(
            "disk",
            disk.free >= 512 * 1024 * 1024,
            f"{disk.free // (1024 * 1024)} MiB free disk available",
            "Free at least 512 MiB before starting a run",
        )
    )
    memory = _available_memory_mb()
    if memory is not None:
        checks.append(
            _check(
                "memory",
                memory >= 1024,
                f"{memory} MiB available memory",
                "Free at least 1024 MiB before starting a run",
            )
        )
    else:
        checks.append(
            PreflightCheck(
                name="memory",
                status="WARN",
                message="Available memory could not be measured",
                remediation="Run on a host with memory telemetry",
            )
        )
    k6 = shutil.which("k6") is not None
    checks.append(
        _check(
            "k6",
            k6,
            "k6 executable is available",
            "Install k6 in the runner environment",
        )
    )
    if k6:
        capabilities.append("k6")
        try:
            subprocess.run(
                ["k6", "version"],
                cwd=root,
                check=True,
                capture_output=True,
                text=True,
                timeout=10,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            checks.append(
                _check(
                    "k6_runtime",
                    False,
                    f"k6 cannot run: {exc}",
                    "Install a working k6 binary",
                )
            )
    checks.append(
        _check(
            "policy",
            spec.objective.max_rps <= spec.limits.max_rps,
            "Requested objective is within runner limits",
            "Lower max_rps or update the approved project policy",
        )
    )
    model = os.getenv("LOADFORGE_MODEL")
    if model:
        try:
            provider_message = _probe_model_provider(model)
        except ModelProviderSmokeError as exc:
            checks.append(
                _check(
                    "model",
                    False,
                    f"Model provider smoke failed: {type(exc).__name__}: {exc}",
                    "Verify the runner-only provider credential, model ID, and network access",
                )
            )
        else:
            capabilities.append("model_provider")
            checks.append(
                _check(
                    "model",
                    True,
                    f"Configured model provider {model}: {provider_message}",
                    "Verify provider credentials in the execution plane",
                )
            )
    else:
        checks.append(
            PreflightCheck(
                name="model",
                status="WARN",
                message="Deterministic model adapter active; no provider call required",
                remediation="Set LOADFORGE_MODEL and the runner-only provider credential for model-backed interpretation",
            )
        )
    # WARN means a capability could not be measured, not that the environment
    # is known to be unsafe. Hard failures remain fail-closed.
    passed = all(item.status != "FAIL" for item in checks)
    return PreflightResult(passed=passed, checks=checks, capabilities=capabilities)
