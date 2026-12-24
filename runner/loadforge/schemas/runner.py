from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .core import ObjectiveSpec


class RunLimits(BaseModel):
    model_config = ConfigDict(extra="forbid")
    max_run_seconds: int = Field(gt=0, le=3600)
    max_experiments: int = Field(gt=0, le=20)
    max_llm_calls: int = Field(ge=0, le=50)
    max_experiment_seconds: int = Field(gt=0, le=300)
    max_rps: int = Field(gt=0, le=10_000)
    max_vus: int = Field(gt=0, le=1000)


class RunSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    run_id: str = Field(min_length=1, max_length=128)
    mode: Literal["demo", "github_compose", "local_runner"]
    objective: ObjectiveSpec
    limits: RunLimits
    compose_file: str | None = None
    repository: str | None = None
    commit_sha: str | None = None


class PreflightCheck(BaseModel):
    name: str
    status: Literal["PASS", "FAIL", "SKIPPED", "WARN"]
    message: str
    remediation: str | None = None


class PreflightResult(BaseModel):
    passed: bool
    checks: list[PreflightCheck]
    capabilities: list[str]


class RunnerEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    run_id: str
    seq: int = Field(ge=1)
    type: Literal[
        "RUN_STARTED",
        "PREFLIGHT_COMPLETED",
        "BASELINE",
        "EXPERIMENT_COMPLETED",
        "HYPOTHESIS_VALIDATED",
        "REPORT_READY",
        "RUN_FINISHED",
        "RUN_FAILED",
        "RUN_CANCELLED",
    ]
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    payload: dict
