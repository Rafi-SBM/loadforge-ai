from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ObjectiveSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario_id: str = Field(min_length=1, max_length=64)
    objective: Literal["find_boundary", "validate_sla", "spike_resilience"] = (
        "find_boundary"
    )
    p95_ms: int = Field(gt=0, le=60_000)
    max_error_rate: float = Field(ge=0, le=1)
    max_rps: int = Field(gt=0, le=10_000)
    notes: str | None = Field(default=None, max_length=1000)


class FaultSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: Literal[
        "healthy",
        "db_pool",
        "db_query",
        "cpu",
        "payment_latency",
        "redis_down",
        "retry_storm",
        "rate_limit",
    ]
    dependency: Literal["payment", "redis", "postgres", "none"] = "none"


class MutationSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    knob: Literal["db_pool_size", "request_timeout_ms"]
    value: int = Field(gt=0, le=1000)


HypothesisCategory = Literal[
    "cpu_saturation",
    "memory_pressure",
    "db_connection_saturation",
    "db_query_bottleneck",
    "downstream_latency",
    "rate_limit_or_gateway",
    "cache_degradation",
    "network_or_connection",
    "unknown",
]


class HypothesisProposal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: HypothesisCategory
    supporting_evidence_ids: list[str] = Field(default_factory=list)
    contradicting_evidence_ids: list[str] = Field(default_factory=list)
    rationale: str = Field(max_length=1500)


class ExperimentSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["load", "fault", "validation"] = "load"
    executor: Literal["constant_arrival_rate", "ramping_arrival_rate"] = (
        "constant_arrival_rate"
    )
    target_rps: int = Field(gt=0, le=10_000)
    duration_seconds: int = Field(gt=0, le=300)
    scenario_id: str
    fault: FaultSpec | None = None
    mutation: MutationSpec | None = None


class EvidencePacket(BaseModel):
    model_config = ConfigDict(extra="forbid")
    experiment_id: str
    load: dict[str, float]
    http: dict[str, float]
    runner: dict[str, float] = {}
    containers: dict[str, float] = {}
    postgres: dict[str, float] = {}
    redis: dict[str, float] = {}
    evidence_ids: list[str] = Field(min_length=1)


class ExperimentSummary(BaseModel):
    experiment_id: str
    target_rps: int
    achieved_rps: float
    request_count: int = Field(default=0, ge=0)
    p50_ms: float = Field(default=0, ge=0)
    p90_ms: float = Field(default=0, ge=0)
    p95_ms: float
    p99_ms: float = Field(default=0, ge=0)
    error_rate: float
    check_failure_rate: float = Field(default=0, ge=0, le=1)
    connect_ms_p95: float = Field(default=0, ge=0)
    tls_ms_p95: float = Field(default=0, ge=0)
    ttfb_ms_p95: float = Field(default=0, ge=0)
    valid_sample: bool = True
    runner_saturated: bool = False
    sla_pass: bool
    evidence_ids: list[str]


class BoundaryEstimate(BaseModel):
    low_rps: int
    high_rps: int
    estimate_rps: int
    confidence: float = Field(ge=0, le=1)


class ValidatedHypothesis(BaseModel):
    category: HypothesisCategory
    status: Literal["SUPPORTED", "POSSIBLE", "REJECTED", "INCONCLUSIVE"]
    confidence: float = Field(ge=0, le=1)
    evidence_ids: list[str]
    rationale: str


class RunResult(BaseModel):
    run_id: str
    status: Literal["COMPLETE", "INCONCLUSIVE", "FAILED", "CANCELLED"]
    boundary: BoundaryEstimate | None
    experiments: list[ExperimentSummary]
    hypotheses: list[ValidatedHypothesis]
    report_markdown: str
    engine_version: str
    commit_sha: str | None = None
