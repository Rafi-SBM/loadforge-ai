import re

from ..experiments.sla import evaluate_sla
from ..schemas import EvidencePacket, ExperimentSummary, ObjectiveSpec


def normalize_k6_summary(
    experiment_id: str,
    raw: dict,
    target_rps: int,
    objective: ObjectiveSpec | None = None,
    runner: dict | None = None,
) -> ExperimentSummary:
    metrics = raw.get("metrics", raw)

    def value(name, default=0.0, field="value"):
        item = metrics.get(name, default)
        if not isinstance(item, dict):
            return float(item)
        values = item.get("values", item)
        return float(values.get(field, values.get("value", default)))

    p50 = value("http_req_duration", value("p50_ms"), "p(50)")
    p90 = value("http_req_duration", value("p90_ms"), "p(90)")
    p95 = value("http_req_duration", value("p95_ms"), "p(95)")
    p99 = value("http_req_duration", value("p99_ms"), "p(99)")
    error = value("http_req_failed", value("error_rate"), "rate")
    requests = value("http_reqs", target_rps, "count")
    achieved = value("http_reqs", target_rps, "rate")
    checks = value("checks", 0.0, "rate")
    check_failure_rate = max(0.0, min(1.0, 1.0 - checks)) if checks else 0.0
    connect = value("http_req_connecting", value("connect_ms_p95"), "p(95)")
    tls = value("http_req_tls_handshaking", value("tls_ms_p95"), "p(95)")
    ttfb = value("http_req_waiting", value("ttfb_ms_p95"), "p(95)")
    passed = bool(raw.get("sla_pass", False))
    decision = None
    runner_saturated = bool(runner and float(runner.get("host_load_pct", 0)) >= 90)
    if objective:
        decision = evaluate_sla(
            p95_ms=p95,
            error_rate=error,
            objective=objective,
            request_count=int(requests),
            check_failure_rate=check_failure_rate if checks else None,
        )
        passed = decision.passed and not runner_saturated
    match = re.search(r"(\d+)$", experiment_id)
    evidence_start = ((int(match.group(1)) - 1) * 3 + 1) if match else 1
    return ExperimentSummary(
        experiment_id=experiment_id,
        target_rps=target_rps,
        achieved_rps=achieved,
        request_count=int(requests),
        p50_ms=p50,
        p90_ms=p90,
        p95_ms=p95,
        p99_ms=p99,
        error_rate=error,
        check_failure_rate=check_failure_rate,
        connect_ms_p95=connect,
        tls_ms_p95=tls,
        ttfb_ms_p95=ttfb,
        valid_sample=(decision.valid_sample if decision else True)
        and not runner_saturated,
        runner_saturated=runner_saturated,
        sla_pass=passed,
        evidence_ids=[
            f"E{evidence_start:03d}",
            f"E{evidence_start + 1:03d}",
            f"E{evidence_start + 2:03d}",
        ],
    )


def evidence_packet(
    summary: ExperimentSummary,
    runner: dict | None = None,
    containers: dict | None = None,
    postgres: dict | None = None,
    redis: dict | None = None,
) -> EvidencePacket:
    ids = summary.evidence_ids or [f"E{n:03d}" for n in range(1, 4)]
    return EvidencePacket(
        experiment_id=summary.experiment_id,
        load={
            "target_rps": float(summary.target_rps),
            "achieved_rps": summary.achieved_rps,
            "request_count": float(summary.request_count),
        },
        http={
            "p50_ms": summary.p50_ms,
            "p90_ms": summary.p90_ms,
            "p95_ms": summary.p95_ms,
            "p99_ms": summary.p99_ms,
            "error_rate": summary.error_rate,
            "check_failure_rate": summary.check_failure_rate,
            "connect_ms_p95": summary.connect_ms_p95,
            "tls_ms_p95": summary.tls_ms_p95,
            "ttfb_ms_p95": summary.ttfb_ms_p95,
            "runner_saturated": 1.0 if summary.runner_saturated else 0.0,
        },
        runner=runner or {},
        containers=containers or {},
        postgres=postgres or {},
        redis=redis or {},
        evidence_ids=ids,
    )
