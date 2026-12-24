from __future__ import annotations

from dataclasses import dataclass
from statistics import mean, median
from time import perf_counter

from .experiments import run_investigation
from .schemas import ObjectiveSpec

EXPECTED = {
    "healthy": "unknown",
    "db_pool": "db_connection_saturation",
    "db_query": "db_query_bottleneck",
    "cpu": "cpu_saturation",
    "payment_latency": "downstream_latency",
    "redis_down": "cache_degradation",
    "retry_storm": "downstream_latency",
    "rate_limit": "rate_limit_or_gateway",
}


@dataclass(frozen=True)
class EvaluationMetrics:
    total: int
    correct: int
    accuracy: float
    false_positive_rate: float
    inconclusive_rate: float
    macro_f1: float
    mean_boundary_error_rps: float
    median_experiments: float
    median_wall_clock_seconds: float
    mean_llm_calls: float
    evidence_citation_validity: float
    trajectory_correctness: float


def _ground_truth_boundary(scenario: str, max_rps: int) -> int:
    """Return the fixture's boundary from a deterministic sweep, not the run."""
    low, high = 0, max_rps
    while high - low > 1:
        target = (low + high) // 2
        if scenario == "healthy":
            p95, error = 105 + target * 0.32, 0.0 if target <= 250 else 0.002
        else:
            threshold = 175
            p95 = 104 + target * 0.34 + max(0, target - threshold) * 6.2
            error = (
                0.0 if target <= threshold else min(0.24, (target - threshold) / 1900)
            )
        if p95 < 400 and error <= 0.01:
            low = target
        else:
            high = target
    return low


def _macro_f1(rows: list[dict]) -> float:
    labels = sorted({row["expected"] for row in rows} | {row["actual"] for row in rows})
    if not labels:
        return 0.0
    scores = []
    for label in labels:
        true_positive = sum(
            row["expected"] == label and row["actual"] == label for row in rows
        )
        false_positive = sum(
            row["expected"] != label and row["actual"] == label for row in rows
        )
        false_negative = sum(
            row["expected"] == label and row["actual"] != label for row in rows
        )
        precision = (
            true_positive / (true_positive + false_positive)
            if true_positive + false_positive
            else 0
        )
        recall = (
            true_positive / (true_positive + false_negative)
            if true_positive + false_negative
            else 0
        )
        scores.append(
            2 * precision * recall / (precision + recall) if precision + recall else 0
        )
    return mean(scores)


def evaluate_scenarios(
    scenarios: list[str] | None = None,
) -> tuple[EvaluationMetrics, list[dict]]:
    selected = scenarios or list(EXPECTED)
    rows = []
    for scenario in selected:
        started = perf_counter()
        result = run_investigation(
            "eval_" + scenario,
            ObjectiveSpec(
                scenario_id=scenario, p95_ms=400, max_error_rate=0.01, max_rps=300
            ),
        )
        actual = result.hypotheses[0].category
        expected = EXPECTED.get(scenario, "unknown")
        status = result.hypotheses[0].status
        expected_boundary = _ground_truth_boundary(scenario, 300)
        actual_boundary = result.boundary.estimate_rps if result.boundary else None
        evidence_ids = set(result.experiments[-1].evidence_ids)
        cited_ids = set(result.hypotheses[0].evidence_ids)
        trajectory_correct = all(
            0 < item.target_rps <= 300 and len(result.experiments) <= 6
            for item in result.experiments
        )
        rows.append(
            {
                "scenario": scenario,
                "expected": expected,
                "actual": actual,
                "status": status,
                "correct": actual == expected,
                "experiments": len(result.experiments),
                "llm_calls": 1,
                "boundary_error_rps": (
                    abs(actual_boundary - expected_boundary)
                    if actual_boundary is not None
                    else None
                ),
                "wall_clock_seconds": perf_counter() - started,
                "evidence_citation_valid": cited_ids.issubset(evidence_ids),
                "trajectory_correct": trajectory_correct,
            }
        )
    total = len(rows)
    correct = sum(row["correct"] for row in rows)
    healthy = [row for row in rows if row["scenario"] == "healthy"]
    false_positives = sum(row["actual"] != "unknown" for row in healthy)
    inconclusive = sum(row["status"] == "INCONCLUSIVE" for row in rows)
    metrics = EvaluationMetrics(
        total=total,
        correct=correct,
        accuracy=correct / total if total else 0,
        false_positive_rate=false_positives / len(healthy) if healthy else 0,
        inconclusive_rate=inconclusive / total if total else 0,
        macro_f1=_macro_f1(rows),
        mean_boundary_error_rps=mean(
            row["boundary_error_rps"]
            for row in rows
            if row["boundary_error_rps"] is not None
        )
        if any(row["boundary_error_rps"] is not None for row in rows)
        else 0,
        median_experiments=median(row["experiments"] for row in rows) if rows else 0,
        median_wall_clock_seconds=median(row["wall_clock_seconds"] for row in rows)
        if rows
        else 0,
        mean_llm_calls=sum(row["llm_calls"] for row in rows) / total if total else 0,
        evidence_citation_validity=(
            mean(row["evidence_citation_valid"] for row in rows) if rows else 0
        ),
        trajectory_correctness=(
            mean(row["trajectory_correct"] for row in rows) if rows else 0
        ),
    )
    return metrics, rows
