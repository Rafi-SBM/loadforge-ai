import argparse
import json
import os
import pathlib
import time

from .callbacks import CallbackClient, github_oidc_token
from .config import load_config
from .evaluation import evaluate_scenarios
from .experiments import run_investigation
from .runners import RunnerLifecycle
from .runners.errors import RunCancelled
from .schemas import ObjectiveSpec
from .schemas.runner import RunLimits, RunSpec


def resolve_scenario(scenario: str) -> str:
    """Resolve the public mystery scenario only inside the execution plane."""
    return "db_pool" if scenario == "hidden" else scenario


def objective_for_run(
    workspace: str | pathlib.Path,
    scenario: str,
    max_rps: int | None = None,
    p95_ms: int | None = None,
    max_error_rate: float | None = None,
) -> ObjectiveSpec:
    """Build the execution objective from workflow inputs and repo policy."""
    configured = None
    config_path = pathlib.Path(workspace) / "loadforge.yaml"
    if config_path.exists():
        configured = load_config(config_path)
    scenario_id = resolve_scenario(scenario)
    if configured and scenario_id not in configured.scenarios:
        if scenario == "checkout" and len(configured.scenarios) == 1:
            scenario_id = next(iter(configured.scenarios))
        else:
            raise ValueError(
                f"scenario is not declared in loadforge.yaml: {scenario_id}"
            )
    configured_max_rps = configured.limits.max_rps if configured else 300
    effective_max_rps = min(
        max_rps if max_rps is not None else configured_max_rps,
        configured_max_rps,
    )
    effective_p95_ms = (
        p95_ms
        if p95_ms is not None
        else configured.sla_defaults.p95_ms
        if configured
        else 400
    )
    effective_error_rate = (
        max_error_rate
        if max_error_rate is not None
        else (configured.sla_defaults.max_error_rate if configured else 0.01)
    )
    return ObjectiveSpec(
        scenario_id=scenario_id,
        objective="find_boundary",
        p95_ms=effective_p95_ms,
        max_error_rate=effective_error_rate,
        max_rps=effective_max_rps,
    )


def _run_is_cancelled(control_url: str, token: str, run_id: str) -> bool:
    import httpx

    try:
        response = httpx.get(
            control_url.rstrip("/") + f"/api/internal/runner/runs/{run_id}/status",
            headers={"Authorization": f"Bearer {token}"},
            timeout=10,
        )
        return (
            response.status_code == 200 and response.json().get("status") == "CANCELLED"
        )
    except httpx.HTTPError:
        return False


def _github_run_is_cancelled(control_url: str, oidc: str, run_id: str) -> bool:
    import httpx

    try:
        response = httpx.get(
            control_url.rstrip("/") + f"/api/internal/github/runs/{run_id}/status",
            headers={"Authorization": f"Bearer {oidc}"},
            timeout=10,
        )
        return (
            response.status_code == 200 and response.json().get("status") == "CANCELLED"
        )
    except httpx.HTTPError:
        return False


def main():
    parser = argparse.ArgumentParser(prog="loadforge")
    sub = parser.add_subparsers(dest="command", required=True)
    demo = sub.add_parser("demo")
    demo.add_argument("--scenario", default="db_pool")
    demo.add_argument("--run-id", default="demo_local_001")
    run = sub.add_parser("run")
    run.add_argument("--run-id", required=True)
    run.add_argument("--scenario", default="checkout")
    run.add_argument("--workspace", default=".")
    run.add_argument("--max-rps", type=int, default=None)
    run.add_argument("--p95-ms", type=int, default=None)
    run.add_argument("--max-error-rate", type=float, default=None)
    run.add_argument(
        "--mode",
        choices=["github_compose", "local_runner", "demo"],
        default="local_runner",
    )
    run.add_argument("--control-url", default=os.getenv("LOADFORGE_CONTROL_URL"))
    run.add_argument("--repository", default=os.getenv("GITHUB_REPOSITORY", ""))
    run.add_argument("--workflow", default=os.getenv("GITHUB_WORKFLOW_REF", ""))
    register = sub.add_parser("runner-register")
    register.add_argument("--control-url", required=True)
    register.add_argument("--token", required=True)
    register.add_argument("--name", default="workstation")
    claim = sub.add_parser("runner-claim")
    claim.add_argument("--control-url", required=True)
    claim.add_argument("--device-code", required=True)
    claim.add_argument("--name", default="workstation")
    serve = sub.add_parser("runner-serve")
    serve.add_argument("--control-url", required=True)
    serve.add_argument("--token", required=True)
    serve.add_argument("--interval", type=int, default=20)
    serve.add_argument("--workspace", default=".")
    serve.add_argument("--once", action="store_true")
    evaluation = sub.add_parser("evaluate")
    evaluation.add_argument("--scenario", action="append")
    adk_smoke = sub.add_parser("adk-smoke")
    adk_smoke.add_argument("--run-id", default="adk_smoke")
    adk_smoke.add_argument("--scenario", default="db_pool")
    args = parser.parse_args()
    if args.command == "demo":
        result = run_investigation(
            args.run_id,
            ObjectiveSpec(
                scenario_id=resolve_scenario(args.scenario),
                p95_ms=400,
                max_error_rate=0.01,
                max_rps=300,
            ),
        )
        print(result.model_dump_json(indent=2))
    elif args.command == "run":
        objective = objective_for_run(
            args.workspace,
            args.scenario,
            args.max_rps,
            args.p95_ms,
            args.max_error_rate,
        )
        limits = RunLimits(
            max_run_seconds=900,
            max_experiments=6,
            max_llm_calls=12,
            max_experiment_seconds=30,
            max_rps=objective.max_rps,
            max_vus=100,
        )
        events = []
        callback = None
        if args.control_url:
            oidc = github_oidc_token()
            if not oidc:
                raise RuntimeError(
                    "control-url was supplied but GitHub Actions OIDC environment is unavailable"
                )
            callback = CallbackClient(
                args.control_url, oidc, args.repository, args.workflow
            )
        sent_events = 0

        def emit(event):
            nonlocal sent_events
            events.append(event)
            if callback:
                callback.send(event)
                sent_events = len(events)

        lifecycle = RunnerLifecycle(emit)
        result = None
        try:
            result = lifecycle.execute(
                RunSpec(
                    run_id=args.run_id,
                    mode=args.mode,
                    objective=objective,
                    limits=limits,
                    compose_file="lab/compose.yml"
                    if args.mode == "github_compose"
                    else None,
                    repository=args.repository or None,
                    commit_sha=os.getenv("GITHUB_SHA") or None,
                ),
                args.workspace,
                is_cancelled=(
                    (
                        lambda run_id=args.run_id: _github_run_is_cancelled(
                            args.control_url, oidc, run_id
                        )
                    )
                    if callback and oidc
                    else None
                ),
            )
        finally:
            if callback:
                for event in events[sent_events:]:
                    callback.send(event)
        if result is None:
            raise RuntimeError("runner did not produce a result")
        print(result.model_dump_json(indent=2))
    elif args.command == "runner-register":
        path = pathlib.Path.home() / ".loadforge-runner-token"
        path.write_text(args.token)
        path.chmod(0o600)
        print(
            json.dumps(
                {
                    "name": args.name,
                    "control_url": args.control_url,
                    "status": "REGISTERED",
                    "token_path": str(path),
                }
            )
        )
    elif args.command == "runner-claim":
        import httpx

        response = httpx.post(
            args.control_url.rstrip("/") + "/api/internal/runners/claim",
            json={
                "code": args.device_code,
                "name": args.name,
                "capabilities": ["compose", "k6", "docker"],
            },
            timeout=15,
        )
        response.raise_for_status()
        result = response.json()
        path = pathlib.Path.home() / ".loadforge-runner-token"
        path.write_text(result["token"])
        path.chmod(0o600)
        print(
            json.dumps(
                {
                    "runner_id": result["runner_id"],
                    "name": args.name,
                    "status": "REGISTERED",
                    "token_path": str(path),
                }
            )
        )
    elif args.command == "runner-serve":
        import httpx

        poll_interval = max(20, args.interval)
        backoff = poll_interval
        print(f"runner serving; polling every {poll_interval}s")
        while True:
            try:
                response = httpx.post(
                    args.control_url.rstrip("/") + "/api/internal/runner/lease",
                    headers={"Authorization": f"Bearer {args.token}"},
                    timeout=10,
                )
                if response.status_code < 500:
                    backoff = poll_interval
                else:
                    backoff = min(backoff * 2, 60)
                if response.status_code == 200 and response.json().get("run"):
                    leased = response.json()["run"]
                    objective = ObjectiveSpec.model_validate(
                        leased.get("objective") or json.loads(leased["objective_json"])
                    )
                    limits = RunLimits.model_validate(
                        leased.get("limits") or json.loads(leased["limits_json"])
                    )

                    def send(event):
                        callback = httpx.post(
                            args.control_url.rstrip("/")
                            + "/api/internal/runner/events",
                            headers={"Authorization": f"Bearer {args.token}"},
                            json=event.model_dump(mode="json"),
                            timeout=20,
                        )
                        callback.raise_for_status()

                    lifecycle = RunnerLifecycle(send)
                    spec = RunSpec(
                        run_id=leased["id"],
                        mode=leased.get("mode", "local_runner"),
                        objective=objective,
                        limits=limits,
                        compose_file=leased.get("compose_file"),
                        repository=leased.get("repository"),
                        commit_sha=leased.get("commit_sha"),
                    )
                    try:
                        result = lifecycle.execute(
                            spec,
                            args.workspace,
                            is_cancelled=lambda run_id=leased["id"]: _run_is_cancelled(
                                args.control_url, args.token, run_id
                            ),
                        )
                        print(result.model_dump_json())
                    except RunCancelled:
                        print(
                            json.dumps({"run_id": leased["id"], "status": "CANCELLED"})
                        )
                    except (OSError, RuntimeError, ValueError) as exc:
                        print(
                            json.dumps(
                                {
                                    "run_id": leased["id"],
                                    "status": "FAILED",
                                    "error": str(exc),
                                }
                            )
                        )
                    if args.once:
                        break
                elif args.once:
                    break
            except httpx.HTTPError:
                backoff = min(backoff * 2, 60)
            if args.once:
                break
            time.sleep(backoff)
    elif args.command == "evaluate":
        metrics, rows = evaluate_scenarios(args.scenario)
        print(json.dumps({"metrics": metrics.__dict__, "scenarios": rows}, indent=2))
    elif args.command == "adk-smoke":
        from .agents.adk_workflow import run_adk_deterministic_smoke

        result, trace, event_count = run_adk_deterministic_smoke(
            args.run_id, resolve_scenario(args.scenario)
        )
        print(
            json.dumps(
                {
                    "result": result.model_dump(),
                    "trace": trace,
                    "event_count": event_count,
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    main()
