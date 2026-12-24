from runner.loadforge.config import load_config
from runner.loadforge.experiments.compiler import compile_k6
from runner.loadforge.schemas import ExperimentSpec
from runner.loadforge.workflow import validate_event


def test_sample_config_and_typed_compiler():
    config = load_config("examples/sample-loadforge.yaml")
    assert config.service.target_service == "api"
    script = compile_k6(
        ExperimentSpec(target_rps=10, duration_seconds=10, scenario_id="checkout")
    )
    assert (
        "shell" not in script
        and "rate: 10" in script
        and "/checkout" in script
        and "http.request" in script
    )


def test_event_size_and_schema_contract():
    event = validate_event(
        {"run_id": "r1", "seq": 1, "type": "RUN_STARTED", "payload": {"mode": "demo"}}
    )
    assert event.seq == 1


def test_custom_scenario_from_loadforge_yaml(tmp_path):
    config_content = """version: 1
service:
  name: custom-service
  compose_file: compose.yml
  target_service: web
  base_url: http://web:3000
  health_path: /health
  startup_timeout_seconds: 30
scenarios:
  custom_order:
    method: POST
    path: /api/orders
    body_fixture: fixture.json
    expected_status: [200, 201]
sla_defaults:
  p95_ms: 400
  max_error_rate: 0.01
limits:
  max_rps: 300
  max_vus: 100
  max_run_seconds: 480
"""
    (tmp_path / "loadforge.yaml").write_text(config_content)
    (tmp_path / "fixture.json").write_text('{"item":"book","qty":1}')

    script = compile_k6(
        ExperimentSpec(target_rps=50, duration_seconds=15, scenario_id="custom_order"),
        workspace=tmp_path,
    )
    assert "/api/orders" in script
    assert "rate: 50" in script
    assert '{"item":"book","qty":1}' in script


