from __future__ import annotations

from dataclasses import dataclass

from ..schemas import ObjectiveSpec


@dataclass(frozen=True)
class SlaDecision:
    passed: bool
    reasons: tuple[str, ...]
    valid_sample: bool


def evaluate_sla(
    *,
    p95_ms: float,
    error_rate: float,
    objective: ObjectiveSpec,
    request_count: int = 0,
    p99_ms: float | None = None,
    check_failure_rate: float | None = None,
    min_requests: int = 20,
) -> SlaDecision:
    reasons = []
    if request_count and request_count < min_requests:
        reasons.append(
            f"insufficient sample ({request_count} < {min_requests} requests)"
        )
    if p95_ms >= objective.p95_ms:
        reasons.append(f"p95 {p95_ms:g} ms >= {objective.p95_ms} ms")
    if error_rate > objective.max_error_rate:
        reasons.append(f"error rate {error_rate:.2%} > {objective.max_error_rate:.2%}")
    if check_failure_rate is not None and check_failure_rate > objective.max_error_rate:
        reasons.append(f"check failure rate {check_failure_rate:.2%} > SLA")
    return SlaDecision(
        passed=not reasons,
        reasons=tuple(reasons),
        valid_sample=not (request_count and request_count < min_requests),
    )
