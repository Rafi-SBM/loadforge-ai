import pytest

from runner.loadforge.cli import objective_for_run, resolve_scenario
from runner.loadforge.experiments import run_investigation
from runner.loadforge.schemas import ObjectiveSpec


def test_demo_finds_bounded_boundary_and_evidence():
    result = run_investigation(
        "test_001",
        ObjectiveSpec(
            scenario_id="db_pool", p95_ms=400, max_error_rate=0.01, max_rps=300
        ),
    )
    assert result.status == "COMPLETE"
    assert result.boundary.low_rps < result.boundary.high_rps
    assert result.hypotheses[0].category == "db_connection_saturation"
    assert result.hypotheses[0].evidence_ids
    assert "Confirmation experiment" in result.report_markdown
    assert "## Experiment evidence" in result.report_markdown
    assert "| Experiment | Target RPS |" in result.report_markdown


def test_baseline_sla_failure_stops_boundary_search():
    result = run_investigation(
        "baseline_fail",
        ObjectiveSpec(
            scenario_id="healthy", p95_ms=50, max_error_rate=0.01, max_rps=300
        ),
    )
    assert result.status == "INCONCLUSIVE"
    assert result.boundary is None
    assert "BASELINE_SLA_FAILURE" in result.report_markdown
    assert len(result.experiments) == 1


def test_db_pool_validation_uses_allowed_knob():
    result = run_investigation(
        "mutation",
        ObjectiveSpec(
            scenario_id="db_pool", p95_ms=400, max_error_rate=0.01, max_rps=300
        ),
    )
    assert result.status == "COMPLETE"
    assert "db_pool_size" in result.report_markdown
    assert result.experiments[-1].sla_pass


def test_public_mystery_scenario_resolves_inside_runner():
    assert resolve_scenario("hidden") == "db_pool"
    assert resolve_scenario("checkout") == "checkout"


def test_run_objective_uses_repo_defaults_and_explicit_workflow_inputs(tmp_path):
    (tmp_path / "loadforge.yaml").write_text(
        """version: 1
service:
  name: api
  compose_file: compose.yml
  target_service: api
  base_url: http://api:8000
  health_path: /health
  startup_timeout_seconds: 30
scenarios:
  checkout: {method: GET, path: /health, expected_status: [200]}
sla_defaults: {p95_ms: 275, max_error_rate: 0.02}
limits: {max_rps: 180, max_vus: 10, max_run_seconds: 60}
"""
    )
    defaults = objective_for_run(tmp_path, "checkout")
    assert (defaults.p95_ms, defaults.max_error_rate, defaults.max_rps) == (
        275,
        0.02,
        180,
    )
    explicit = objective_for_run(tmp_path, "checkout", 150, 220, 0.01)
    assert (explicit.p95_ms, explicit.max_error_rate, explicit.max_rps) == (
        220,
        0.01,
        150,
    )


def test_run_objective_does_not_mask_invalid_zero_input(tmp_path):
    with pytest.raises(ValueError):
        objective_for_run(tmp_path, "checkout", 0, 0, 0)
