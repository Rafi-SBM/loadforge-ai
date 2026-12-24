from typing import Literal

from .. import ENGINE_VERSION
from ..agents import DeterministicModel, InvestigationGraph, get_model_adapter
from ..policy import validate_experiment, validate_mutation
from ..schemas.core import *
from ..telemetry import evidence_packet
from .sla import evaluate_sla


def _experiment_evidence(experiments: list[ExperimentSummary]) -> str:
    rows = [
        "## Experiment evidence",
        "",
        "| Experiment | Target RPS | Requests | p50 | p95 | p99 | Error rate | SLA | Evidence IDs |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    ]
    for item in experiments:
        rows.append(
            f"| `{item.experiment_id}` | {item.target_rps} | {item.request_count} | "
            f"{item.p50_ms:g} ms | {item.p95_ms:g} ms | {item.p99_ms:g} ms | "
            f"{item.error_rate:.2%} | {'PASS' if item.sla_pass else 'FAIL'} | "
            f"{', '.join(item.evidence_ids)} |"
        )
    return "\n".join(rows) + "\n"


def _measure(
    rps: int, scenario: str, mutation: MutationSpec | None = None
) -> tuple[float, float]:
    # Deterministic DemoShop fixture: db_pool fault saturates after 180 RPS.
    if scenario == "healthy":
        return (105 + rps * 0.32, 0.0 if rps <= 250 else 0.002)
    threshold = 175
    if scenario == "db_pool" and mutation and mutation.knob == "db_pool_size":
        threshold = 240 if mutation.value >= 32 else 175
    p95 = 104 + rps * 0.34 + max(0, rps - threshold) * 6.2
    errors = 0.0 if rps <= threshold else min(0.24, (rps - threshold) / 1900)
    return p95, errors


def _experiment(
    run_id: str,
    n: int,
    rps: int,
    obj: ObjectiveSpec,
    kind: Literal["load", "validation"] = "load",
    mutation: MutationSpec | None = None,
) -> ExperimentSummary:
    spec = validate_experiment(
        ExperimentSpec(
            kind=kind,
            target_rps=rps,
            duration_seconds=20,
            scenario_id=obj.scenario_id,
            mutation=mutation,
        )
    )
    p95, error = _measure(spec.target_rps, obj.scenario_id, spec.mutation)
    passed = evaluate_sla(
        p95_ms=p95, error_rate=error, objective=obj, request_count=max(20, rps)
    ).passed
    ids = [f"E{n:03d}", f"E{n + 1:03d}", f"E{n + 2:03d}"]
    return ExperimentSummary(
        experiment_id=f"exp_{n:03d}",
        target_rps=rps,
        achieved_rps=round(rps * 0.992, 1),
        request_count=max(20, rps),
        p50_ms=round(p95 * 0.62, 1),
        p90_ms=round(p95 * 0.86, 1),
        p95_ms=round(p95, 1),
        p99_ms=round(p95 * 1.18, 1),
        error_rate=round(error, 4),
        sla_pass=passed,
        evidence_ids=ids,
    )


def run_investigation(
    run_id: str, objective: ObjectiveSpec, max_experiments: int = 6
) -> RunResult:
    if max_experiments < 2:
        raise ValueError(
            "at least two experiments are required to establish a boundary"
        )
    experiments: list[ExperimentSummary] = []
    search_budget = max(2, max_experiments - 1)
    baseline = _experiment(run_id, 1, min(10, objective.max_rps), objective)
    experiments.append(baseline)
    if not baseline.sla_pass:
        packet = evidence_packet(baseline)
        hypothesis = InvestigationGraph(
            get_model_adapter(), max_llm_calls=1
        ).hypothesis_node(objective, packet)
        report = (
            f"""# LoadForge investigation report\n\n**Baseline SLA failure:** the service failed the requested SLA at the initial {baseline.target_rps} RPS baseline. Boundary search stopped with `BASELINE_SLA_FAILURE`.\n\n**Observation:** p95 was {baseline.p95_ms:g} ms and error rate was {baseline.error_rate:.2%}; no capacity boundary is inferred.\n\n**Caveat:** this result is lab-relative and requires remediation or a lower objective before capacity search.\n\n"""
            + _experiment_evidence(experiments)
        )
        return RunResult(
            run_id=run_id,
            status="INCONCLUSIVE",
            boundary=None,
            experiments=experiments,
            hypotheses=[hypothesis],
            report_markdown=report,
            engine_version=ENGINE_VERSION,
        )
    exponential = []
    for rps in [40, 80, 160, objective.max_rps]:
        if rps > baseline.target_rps and rps not in exponential:
            exponential.append(rps)
    for i, rps in enumerate(exponential, 2):
        if len(experiments) >= search_budget:
            break
        item = _experiment(run_id, i * 3, rps, objective)
        experiments.append(item)
        if not item.sla_pass:
            break
    passing = max((x.target_rps for x in experiments if x.sla_pass), default=0)
    failing = next(
        (x.target_rps for x in experiments if not x.sla_pass), objective.max_rps
    )
    while len(experiments) < search_budget and failing - passing > 10:
        rps = round((passing + failing) * 0.5)
        probe = _experiment(run_id, len(experiments) * 3 + 1, rps, objective)
        experiments.append(probe)
        if probe.sla_pass:
            passing = rps
        else:
            failing = rps
    boundary = BoundaryEstimate(
        low_rps=passing,
        high_rps=failing,
        estimate_rps=round((passing + failing) / 2),
        confidence=0.86 if failing > passing else 0.45,
    )
    confirmation = None
    validation_mutation = None
    if objective.scenario_id == "db_pool":
        validation_mutation = validate_mutation(
            MutationSpec(knob="db_pool_size", value=32),
            enabled=True,
            allowed_knobs=["db_pool_size"],
        )
    if len(experiments) < max_experiments:
        confirmation = _experiment(
            run_id,
            len(experiments) * 3 + 2,
            boundary.estimate_rps,
            objective,
            kind="validation",
            mutation=validation_mutation,
        )
        experiments.append(confirmation)
    telemetry = {
        "containers": {"api_cpu_pct": 95 if objective.scenario_id == "cpu" else 48},
        "postgres": {
            "connections_active": 50 if objective.scenario_id == "db_pool" else 22,
            "connections_max": 50,
            "wait_ms_p95": 280 if objective.scenario_id == "db_pool" else 12,
            "query_wait_ms_p95": 240 if objective.scenario_id == "db_query" else 8,
        },
        "redis": {
            "latency_ms_p95": 180
            if objective.scenario_id in {"payment_latency", "retry_storm"}
            else 3,
            "evictions": 4 if objective.scenario_id == "redis_down" else 0,
            "miss_rate": 0.85 if objective.scenario_id == "redis_down" else 0.1,
        },
    }
    packet = evidence_packet(
        experiments[-1],
        containers=telemetry["containers"],
        postgres=telemetry["postgres"],
        redis=telemetry["redis"],
    )
    if objective.scenario_id == "rate_limit":
        packet.http["429_rate"] = 0.08
    hypotheses = [
        InvestigationGraph(get_model_adapter(), max_llm_calls=1).hypothesis_node(
            objective, packet
        )
    ]
    confirmation_note = (
        f"**Confirmation experiment:** {confirmation.target_rps} RPS · "
        f"{'PASS' if confirmation.sla_pass else 'FAIL'}.\n\n"
        if confirmation
        else ""
    )
    mutation_note = (
        "The validation used the explicitly allowed `db_pool_size` knob (32) in the ephemeral lab.\n\n"
        if validation_mutation and confirmation
        else ""
    )
    report = (
        f"""# LoadForge investigation report\n\n**Reliability boundary:** approximately **{boundary.low_rps}–{boundary.high_rps} RPS** in this lab under p95 < {objective.p95_ms} ms and error rate ≤ {objective.max_error_rate:.0%}.\n\n{confirmation_note}{mutation_note}**Supported hypothesis:** {hypotheses[0].category.replace("_", " ")} ({hypotheses[0].confidence:.0%} confidence).\n\n**Evidence:** {", ".join(hypotheses[0].evidence_ids)}. The result is lab-relative and is not a production capacity guarantee.\n\n"""
        + _experiment_evidence(experiments)
    )
    return RunResult(
        run_id=run_id,
        status="COMPLETE",
        boundary=boundary,
        experiments=experiments,
        hypotheses=hypotheses,
        report_markdown=report,
        engine_version=ENGINE_VERSION,
    )


def result_from_measurements(
    run_id: str,
    objective: ObjectiveSpec,
    experiments: list[ExperimentSummary],
    telemetry: dict[str, dict[str, float]],
    max_experiments: int,
) -> RunResult:
    """Build a bounded report from real k6 summaries and normalized telemetry."""
    if not experiments:
        raise ValueError("at least one real experiment is required")
    packet = evidence_packet(
        experiments[-1],
        runner=telemetry.get("runner"),
        containers=telemetry.get("containers"),
        postgres=telemetry.get("postgres"),
        redis=telemetry.get("redis"),
    )
    hypothesis = InvestigationGraph(
        get_model_adapter(), max_llm_calls=1
    ).hypothesis_node(objective, packet)
    baseline = experiments[0]
    if not baseline.sla_pass:
        return RunResult(
            run_id=run_id,
            status="INCONCLUSIVE",
            boundary=None,
            experiments=experiments,
            hypotheses=[hypothesis],
            report_markdown=f"""# LoadForge investigation report

**Baseline SLA failure:** the service failed at {baseline.target_rps} RPS; boundary search stopped with `BASELINE_SLA_FAILURE`.

**Observation:** p95 was {baseline.p95_ms:g} ms and error rate was {baseline.error_rate:.2%}. No capacity boundary is inferred.

**Caveat:** this result is lab-relative.
"""
            + _experiment_evidence(experiments),
            engine_version=ENGINE_VERSION,
        )
    passing = [item.target_rps for item in experiments if item.sla_pass]
    failing = [item.target_rps for item in experiments if not item.sla_pass]
    low = max(passing, default=baseline.target_rps)
    high = min(failing, default=objective.max_rps)
    boundary = BoundaryEstimate(
        low_rps=low,
        high_rps=high,
        estimate_rps=round((low + high) / 2),
        confidence=0.86 if failing else 0.55,
    )
    status = (
        "COMPLETE" if failing or len(experiments) >= max_experiments else "INCONCLUSIVE"
    )
    return RunResult(
        run_id=run_id,
        status=status,
        boundary=boundary,
        experiments=experiments,
        hypotheses=[hypothesis],
        report_markdown=f"""# LoadForge investigation report

**Reliability boundary:** approximately **{boundary.low_rps}–{boundary.high_rps} RPS** in this lab under p95 < {objective.p95_ms} ms and error rate ≤ {objective.max_error_rate:.0%}.

**Supported hypothesis:** {hypothesis.category.replace("_", " ")} ({hypothesis.confidence:.0%} confidence).

**Evidence:** {", ".join(hypothesis.evidence_ids)}. Measurements came from execution-plane k6 and configured telemetry adapters.

**Caveat:** this is a lab-relative capacity estimate, not a production guarantee.
"""
        + _experiment_evidence(experiments),
        engine_version=ENGINE_VERSION,
    )
