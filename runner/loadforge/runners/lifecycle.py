from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from .. import ENGINE_VERSION
from ..config import load_config
from ..experiments import run_investigation
from ..experiments.engine import result_from_measurements
from ..experiments.k6 import run_k6
from ..experiments.search import adaptive_boundary
from ..preflight import run_preflight
from ..schemas import ExperimentSpec
from ..schemas.runner import RunnerEvent, RunSpec
from ..telemetry import (
    collect_container_stats,
    collect_postgres_stats,
    collect_redis_stats,
    collect_runner_stats,
    evidence_packet,
    normalize_container_stats,
    normalize_k6_summary,
)
from .compose import ComposeLab
from .errors import RunCancelled
from .faults import configure_faults
from .readiness import ReadinessFailure, probe_scenario, wait_for_health


class RunnerLifecycle:
    def __init__(self, emit: Callable[[RunnerEvent], None] | None = None):
        self.emit = emit or (lambda event: None)
        self.seq = 0

    def _emit(self, spec, kind, payload):
        self.seq += 1
        event = RunnerEvent(
            run_id=spec.run_id, seq=self.seq, type=kind, payload=payload
        )
        self.emit(event)
        return event

    def execute(
        self,
        spec: RunSpec,
        workspace: str | Path = ".",
        is_cancelled: Callable[[], bool] | None = None,
    ):
        run_dir = Path(tempfile.mkdtemp(prefix=f"loadforge-{spec.run_id}-"))
        deadline = time.monotonic() + spec.limits.max_run_seconds

        def guard_deadline() -> int:
            remaining = int(deadline - time.monotonic())
            if remaining <= 0:
                raise RuntimeError("RUN_LIMIT: max_run_seconds exceeded")
            return remaining

        def guard_cancelled() -> None:
            if is_cancelled and is_cancelled():
                raise RunCancelled("run cancelled by control plane")

        self._emit(
            spec, "RUN_STARTED", {"engine_version": ENGINE_VERSION, "mode": spec.mode}
        )
        try:
            preflight = run_preflight(spec, workspace)
            guard_cancelled()
            guard_deadline()
            self._emit(spec, "PREFLIGHT_COMPLETED", preflight.model_dump())
            if not preflight.passed:
                raise RuntimeError(
                    "FAILED_PREFLIGHT: "
                    + "; ".join(
                        c.message for c in preflight.checks if c.status == "FAIL"
                    )
                )
            if os.getenv("LOADFORGE_EXECUTE_REAL") == "1" and spec.mode in {
                "github_compose",
                "local_runner",
            }:
                config = load_config(Path(workspace) / "loadforge.yaml")
                with ComposeLab(
                    Path(workspace) / config.service.compose_file,
                    spec.run_id,
                    workspace,
                    scenario=spec.objective.scenario_id,
                    max_run_seconds=guard_deadline(),
                ) as compose_lab:
                    guard_cancelled()
                    guard_deadline()
                    if config.faults.enabled:
                        configure_faults(spec.objective.scenario_id)
                    base_url = os.getenv(
                        "LOADFORGE_BASE_URL"
                    ) or compose_lab.host_base_url(
                        config.service.base_url,
                        config.service.target_service,
                    )
                    parsed_base_url = urlparse(base_url)
                    allowed_hosts = {
                        "localhost",
                        "127.0.0.1",
                        "::1",
                        config.service.target_service,
                        config.service.name,
                    }
                    if (
                        parsed_base_url.scheme != "http"
                        or parsed_base_url.username
                        or parsed_base_url.password
                        or parsed_base_url.query
                        or parsed_base_url.fragment
                        or parsed_base_url.hostname not in allowed_hosts
                    ):
                        raise ReadinessFailure(
                            "FAILED_PREFLIGHT: effective base_url must target the local Compose network"
                        )
                    health = wait_for_health(
                        base_url,
                        config.service.health_path,
                        config.service.startup_timeout_seconds,
                    )
                    guard_cancelled()
                    scenario = config.scenarios.get(spec.objective.scenario_id)
                    if scenario is None:
                        raise ReadinessFailure(
                            "FAILED_PREFLIGHT: requested scenario is not declared in loadforge.yaml"
                        )
                    body = None
                    if scenario.body_fixture:
                        fixture = (Path(workspace) / scenario.body_fixture).resolve()
                        if not fixture.is_relative_to(Path(workspace).resolve()):
                            raise ReadinessFailure(
                                "FAILED_PREFLIGHT: scenario fixture escaped workspace"
                            )
                        body = fixture.read_bytes()
                    scenario_probe = probe_scenario(
                        base_url,
                        scenario.method,
                        scenario.path,
                        body,
                        scenario.expected_status,
                    )
                    self._emit(
                        spec,
                        "BASELINE",
                        {
                            "status": "Compose services started",
                            "target": config.service.target_service,
                            "health": health,
                            "scenario_probe": scenario_probe,
                        },
                    )
                    compose_project = compose_lab.project
                    real_experiments = []
                    latest_telemetry = {}
                    telemetry_gaps: list[str] = []

                    def note_telemetry_gap(name: str) -> None:
                        if name not in telemetry_gaps:
                            telemetry_gaps.append(name)

                    def measure(
                        target_rps: int, kind: Literal["load", "validation"] = "load"
                    ) -> bool:
                        nonlocal latest_telemetry
                        guard_cancelled()
                        remaining = guard_deadline()
                        experiment_spec = ExperimentSpec(
                            kind=kind,
                            target_rps=target_rps,
                            duration_seconds=min(
                                10, spec.limits.max_experiment_seconds
                            ),
                            scenario_id=spec.objective.scenario_id,
                        )
                        raw = run_k6(
                            experiment_spec,
                            base_url,
                            workspace,
                            timeout=min(
                                remaining,
                                experiment_spec.duration_seconds + 30,
                            ),
                            should_cancel=is_cancelled,
                        )
                        guard_cancelled()
                        runner = collect_runner_stats()
                        summary = normalize_k6_summary(
                            f"real_{len(real_experiments) + 1:03d}",
                            raw,
                            target_rps,
                            spec.objective,
                            runner=runner,
                        )
                        try:
                            containers = normalize_container_stats(
                                collect_container_stats(compose_project)
                            )
                            telemetry_status = {"status": "PASS"}
                            if containers.get("container_count", 0) == 0:
                                note_telemetry_gap("Docker container telemetry")
                        except (
                            OSError,
                            ValueError,
                            RuntimeError,
                            subprocess.SubprocessError,
                        ) as exc:
                            containers = {}
                            telemetry_status = {
                                "status": "UNAVAILABLE",
                                "reason": type(exc).__name__,
                            }
                            note_telemetry_gap("Docker container telemetry")
                        postgres = {}
                        redis = {}
                        if config.telemetry.postgres.enabled:
                            try:
                                postgres = collect_postgres_stats(
                                    compose_project, config.telemetry.postgres.service
                                )
                                if postgres.get("available", 1) == 0:
                                    note_telemetry_gap("PostgreSQL telemetry")
                            except (
                                OSError,
                                ValueError,
                                RuntimeError,
                                subprocess.SubprocessError,
                            ):
                                postgres = {"available": 0.0}
                                note_telemetry_gap("PostgreSQL telemetry")
                        if config.telemetry.redis.enabled:
                            try:
                                redis = collect_redis_stats(
                                    compose_project, config.telemetry.redis.service
                                )
                                if redis.get("available", 1) == 0:
                                    note_telemetry_gap("Redis telemetry")
                            except (
                                OSError,
                                ValueError,
                                RuntimeError,
                                subprocess.SubprocessError,
                            ):
                                redis = {"available": 0.0}
                                note_telemetry_gap("Redis telemetry")
                        latest_telemetry = {
                            "runner": runner,
                            "containers": containers,
                            "postgres": postgres,
                            "redis": redis,
                        }
                        real_experiments.append(summary)
                        self._emit(
                            spec,
                            "EXPERIMENT_COMPLETED",
                            {
                                "summary": summary.model_dump(),
                                "spec": experiment_spec.model_dump(),
                                "evidence": evidence_packet(
                                    summary,
                                    runner=runner,
                                    containers=containers,
                                    postgres=postgres,
                                    redis=redis,
                                ).model_dump(),
                                "k6_summary": raw,
                                "telemetry": {
                                    **telemetry_status,
                                    "postgres": postgres,
                                    "redis": redis,
                                },
                            },
                        )
                        return summary.sla_pass

                    search = adaptive_boundary(
                        spec.objective.max_rps,
                        measure,
                        initial_rps=min(10, spec.objective.max_rps),
                        max_experiments=max(2, spec.limits.max_experiments - 1),
                    )
                    guard_cancelled()
                    if len(real_experiments) < spec.limits.max_experiments:
                        confirmation_rps = (
                            search.high_fail_rps + search.low_pass_rps
                        ) // 2
                        measure(max(1, confirmation_rps), kind="validation")
                    result = result_from_measurements(
                        spec.run_id,
                        spec.objective,
                        real_experiments,
                        latest_telemetry,
                        spec.limits.max_experiments,
                    )
                    if telemetry_gaps:
                        result = result.model_copy(
                            update={
                                "report_markdown": result.report_markdown
                                + "\n\n## Diagnostic capability\n\n"
                                + "Optional telemetry was unavailable: "
                                + ", ".join(telemetry_gaps)
                                + ". The performance boundary remains measured, "
                                + "but diagnostic confidence is downgraded.\n"
                            }
                        )
            else:
                guard_cancelled()
                self._emit(
                    spec,
                    "BASELINE",
                    {
                        "status": "Deterministic baseline ready",
                        "target_rps": min(10, spec.objective.max_rps),
                    },
                )
                result = run_investigation(
                    spec.run_id, spec.objective, spec.limits.max_experiments
                )
            if spec.commit_sha:
                result = result.model_copy(update={"commit_sha": spec.commit_sha})
            if os.getenv("LOADFORGE_EXECUTE_REAL") != "1" or spec.mode not in {
                "github_compose",
                "local_runner",
            }:
                for experiment in result.experiments:
                    self._emit(
                        spec,
                        "EXPERIMENT_COMPLETED",
                        {
                            **experiment.model_dump(),
                            "spec": ExperimentSpec(
                                kind="validation"
                                if experiment.experiment_id
                                == result.experiments[-1].experiment_id
                                and len(result.experiments) > 1
                                else "load",
                                target_rps=experiment.target_rps,
                                duration_seconds=min(
                                    20, spec.limits.max_experiment_seconds
                                ),
                                scenario_id=spec.objective.scenario_id,
                            ).model_dump(),
                        },
                    )
            for hypothesis in result.hypotheses:
                guard_cancelled()
                self._emit(spec, "HYPOTHESIS_VALIDATED", hypothesis.model_dump())
            guard_cancelled()
            self._emit(
                spec,
                "REPORT_READY",
                {
                    "markdown": result.report_markdown,
                    "summary": {
                        "run_id": result.run_id,
                        "status": result.status,
                        "boundary": result.boundary.model_dump()
                        if result.boundary
                        else None,
                        "hypotheses": [item.model_dump() for item in result.hypotheses],
                        "experiments": [
                            item.model_dump() for item in result.experiments
                        ],
                        "evidence_ids": sorted(
                            {
                                evidence_id
                                for item in result.experiments
                                for evidence_id in item.evidence_ids
                            }
                        ),
                        "engine_version": result.engine_version,
                        "commit_sha": result.commit_sha,
                    },
                },
            )
            self._emit(
                spec,
                "RUN_FINISHED",
                {
                    "status": result.status,
                    "boundary": result.boundary.model_dump()
                    if result.boundary
                    else None,
                },
            )
            return result
        except RunCancelled:
            raise
        except Exception as exc:
            self._emit(
                spec,
                "RUN_FAILED",
                {
                    "code": "FAILED_PREFLIGHT"
                    if isinstance(exc, (ReadinessFailure,))
                    or "FAILED_PREFLIGHT" in str(exc)
                    else "RUNNER_ERROR",
                    "message": str(exc),
                },
            )
            raise
        finally:
            shutil.rmtree(run_dir, ignore_errors=True)
