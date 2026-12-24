from pathlib import Path

from ..policy import validate_experiment
from ..schemas import ExperimentSpec

SCENARIO_REQUESTS = {
    "checkout": ("POST", "/checkout", '{"cart_id":"loadforge-smoke","currency":"USD"}'),
    "healthy": ("POST", "/checkout", '{"cart_id":"loadforge-smoke","currency":"USD"}'),
    "db_pool": ("POST", "/checkout", '{"cart_id":"loadforge-smoke","currency":"USD"}'),
    "db_query": ("POST", "/checkout", '{"cart_id":"loadforge-smoke","currency":"USD"}'),
    "cpu": ("POST", "/checkout", '{"cart_id":"loadforge-smoke","currency":"USD"}'),
    "payment_latency": (
        "POST",
        "/checkout",
        '{"cart_id":"loadforge-smoke","currency":"USD"}',
    ),
    "redis_down": (
        "POST",
        "/checkout",
        '{"cart_id":"loadforge-smoke","currency":"USD"}',
    ),
    "retry_storm": (
        "POST",
        "/checkout",
        '{"cart_id":"loadforge-smoke","currency":"USD"}',
    ),
    "rate_limit": (
        "POST",
        "/checkout",
        '{"cart_id":"loadforge-smoke","currency":"USD"}',
    ),
}


def compile_k6(spec: ExperimentSpec, workspace: str | Path | None = None) -> str:
    spec = validate_experiment(spec)
    # This template is intentionally fixed: user/model values are data only.
    if spec.executor not in {"constant_arrival_rate", "ramping_arrival_rate"}:
        raise ValueError("executor is not allowlisted")

    method = "POST"
    path = "/checkout"
    payload = '{"cart_id":"loadforge-smoke","currency":"USD"}'

    if spec.scenario_id in SCENARIO_REQUESTS:
        method, path, payload = SCENARIO_REQUESTS[spec.scenario_id]
    elif workspace:
        root = Path(workspace).resolve()
        config_file = root / "loadforge.yaml"
        if config_file.exists():
            from ..config import load_config

            cfg = load_config(config_file)
            if spec.scenario_id in cfg.scenarios:
                sc = cfg.scenarios[spec.scenario_id]
                method = sc.method
                path = sc.path
                if sc.body_fixture:
                    fix_path = (root / sc.body_fixture).resolve()
                    if fix_path.is_relative_to(root) and fix_path.exists():
                        payload = fix_path.read_text(encoding="utf-8").strip()
                    else:
                        payload = "{}"
                else:
                    payload = "{}"
            else:
                raise ValueError(f"scenario_id is not allowlisted: {spec.scenario_id}")
        else:
            raise ValueError(f"scenario_id is not allowlisted: {spec.scenario_id}")
    else:
        raise ValueError(f"scenario_id is not allowlisted: {spec.scenario_id}")

    return f"""import http from 'k6/http';
export const options = {{ scenarios: {{ loadforge: {{ executor: '{spec.executor.replace("_", "-")}', rate: {spec.target_rps}, timeUnit: '1s', duration: '{spec.duration_seconds}s', preAllocatedVUs: 10, maxVUs: 100 }} }} }};
export default function () {{ http.request('{method}', 'http://target{path}', {payload!r}, {{ headers: {{ 'Content-Type': 'application/json' }} }}); }}
"""
