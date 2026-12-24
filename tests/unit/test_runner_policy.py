import pytest

from runner.loadforge.config import load_config
from runner.loadforge.policy import validate_experiment
from runner.loadforge.schemas import ExperimentSpec, MutationSpec


def test_policy_rejects_oversized_experiment():
    with pytest.raises(ValueError):
        validate_experiment(
            ExperimentSpec(target_rps=301, duration_seconds=20, scenario_id="checkout")
        )


def test_typed_fault_and_mutation_are_strictly_allowlisted():
    spec = ExperimentSpec(
        target_rps=10,
        duration_seconds=20,
        scenario_id="checkout",
        fault={"scenario": "payment_latency", "dependency": "payment"},
        mutation={"knob": "db_pool_size", "value": 20},
    )
    assert spec.fault.scenario == "payment_latency"
    assert spec.mutation.value == 20


def test_mutation_policy_requires_explicit_knob_permission():
    from runner.loadforge.policy import validate_mutation

    mutation = MutationSpec(knob="db_pool_size", value=20)
    assert (
        validate_mutation(mutation, enabled=True, allowed_knobs=["db_pool_size"])
        == mutation
    )
    with pytest.raises(ValueError):
        validate_mutation(mutation, enabled=False, allowed_knobs=["db_pool_size"])
    with pytest.raises(ValueError):
        validate_mutation(mutation, enabled=True, allowed_knobs=[])


def test_config_rejects_remote_target(tmp_path):
    path = tmp_path / "loadforge.yaml"
    path.write_text(
        """version: 1\nservice:\n  name: api\n  compose_file: compose.yml\n  target_service: api\n  base_url: https://example.com\n  health_path: /health\n  startup_timeout_seconds: 30\nscenarios:\n  checkout: {method: GET, path: /health, expected_status: [200]}\nsla_defaults: {p95_ms: 400, max_error_rate: 0.01}\nlimits: {max_rps: 10, max_vus: 1, max_run_seconds: 30}\n"""
    )
    with pytest.raises(ValueError):
        load_config(path)


def test_config_rejects_missing_fixture(tmp_path):
    path = tmp_path / "loadforge.yaml"
    path.write_text(
        """version: 1
service:
  name: api
  compose_file: compose.yml
  target_service: api
  base_url: http://api:8000
  health_path: /health
  startup_timeout_seconds: 30
scenarios:
  checkout: {method: POST, path: /checkout, body_fixture: fixtures/missing.json, expected_status: [200]}
sla_defaults: {p95_ms: 400, max_error_rate: 0.01}
limits: {max_rps: 10, max_vus: 1, max_run_seconds: 30}
"""
    )
    with pytest.raises(ValueError, match="fixture does not exist"):
        load_config(path)


def test_config_rejects_credential_shaped_fixture(tmp_path):
    fixture = tmp_path / "fixtures" / "checkout.json"
    fixture.parent.mkdir()
    fixture.write_text('{"access_token":"do-not-commit"}')
    path = tmp_path / "loadforge.yaml"
    path.write_text(
        """version: 1
service:
  name: api
  compose_file: compose.yml
  target_service: api
  base_url: http://api:8000
  health_path: /health
  startup_timeout_seconds: 30
scenarios:
  checkout: {method: POST, path: /checkout, body_fixture: fixtures/checkout.json, expected_status: [200]}
sla_defaults: {p95_ms: 400, max_error_rate: 0.01}
limits: {max_rps: 10, max_vus: 1, max_run_seconds: 30}
"""
    )
    with pytest.raises(ValueError, match="credential-shaped"):
        load_config(path)


def test_config_rejects_arbitrary_telemetry_commands(tmp_path):
    path = tmp_path / "loadforge.yaml"
    path.write_text("""version: 1
service:
  name: api
  compose_file: compose.yml
  target_service: api
  base_url: http://api:8000
  health_path: /health
  startup_timeout_seconds: 30
scenarios:
  checkout: {method: POST, path: /checkout, expected_status: [201]}
sla_defaults: {p95_ms: 400, max_error_rate: 0.01}
limits: {max_rps: 10, max_vus: 1, max_run_seconds: 30}
telemetry: {docker: true, command: "curl https://attacker.invalid"}
""")
    with pytest.raises(ValueError):
        load_config(path)
