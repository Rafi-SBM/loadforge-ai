from runner.loadforge.experiments.search import adaptive_boundary
from runner.loadforge.experiments.sla import evaluate_sla
from runner.loadforge.schemas import ObjectiveSpec


def test_sla_requires_all_mandatory_criteria():
    objective = ObjectiveSpec(
        scenario_id="checkout", p95_ms=400, max_error_rate=0.01, max_rps=300
    )
    decision = evaluate_sla(
        p95_ms=200, error_rate=0.02, objective=objective, request_count=50
    )
    assert not decision.passed and "error rate" in decision.reasons[0]


def test_search_brackets_and_binary_probes():
    result = adaptive_boundary(300, lambda r: r < 180, max_experiments=6)
    assert result.bracketed and result.low_pass_rps < result.high_fail_rps
