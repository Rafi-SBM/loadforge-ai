# LoadForge AI

LoadForge is a local-first reliability experimentation platform. The reference implementation keeps the control plane lightweight and runs deterministic experiments in an execution plane (local runner or GitHub Actions).

## Quick start

```bash
python3 -m runner.loadforge.cli demo --scenario db_pool
python3 -m runner.loadforge.cli evaluate
cd web && npm install && npm run dev
```

The demo runner prints a reproducible, typed report to stdout. The web app is a recruiter-safe dashboard with a fixed DemoShop target; it never accepts arbitrary public URLs.
The evaluation command emits diagnostic accuracy, macro-F1, false-positive and inconclusive rates, boundary error, median experiment/runtime measures, LLM-call count, evidence-citation validity, and trajectory-safety metrics for the eight bundled fault fixtures.

The optional ADK graph integration is pinned to `google-adk==2.7.1`; install it with `pip install -r runner/requirements-adk.lock` when exercising the ADK path.
With that optional dependency installed, `python -m runner.loadforge.cli adk-smoke` executes the bounded graph through ADK without making a provider call and prints the typed result plus node trace.

## Hosted control plane

Build the static Next.js export with `npm run build --prefix web`, apply the D1 migration set with `npm run migrate:remote --prefix worker`, and deploy `worker/wrangler.jsonc` with Wrangler. Bind the exported `web/out` directory as the `ASSETS` binding. Configure the public `TURNSTILE_SITE_KEY` repository variable together with the `TURNSTILE_SECRET` Worker secret, plus GitHub App OAuth credentials, `SESSION_HMAC_SECRET`, and `DEMO_REPOSITORY`; keep `GEMINI_API_KEY` only in the demo or user execution environment. User repositories should set the non-secret `LOADFORGE_RUNNER_REPOSITORY` Actions variable to the public LoadForge source repository so the setup workflow can install the runner package. The Worker routes API traffic and delegates every non-API request to static assets. The deploy workflow fails if D1 migration, Worker deploy, the production `/api/health` smoke, or the protected end-to-end DemoShop run/report smoke fails. The deployment smoke uses `SYSTEM_SMOKE_TOKEN` only as a server-side Turnstile bypass for that controlled check and records the exact commit status in D1.

Invite-only access is bootstrapped with the comma-separated `ADMIN_GITHUB_USER_IDS` Worker variable. After an administrator signs in, inspect grants with `GET /api/admin/access-grants`, approve a user who has completed GitHub login with `POST /api/admin/access-grants` and `{ "github_user_id": "..." }`, or revoke one with `DELETE /api/admin/access-grants/:github_user_id`; grants record the administrator and optional expiry. Set `DEMO_MODE=disabled` to stop new public demo runs while leaving the static site and read-only system status available.

GitHub workflow callbacks use short-lived Actions OIDC tokens with the GitHub issuer, audience, repository, workflow, ref, expiration, signature, and workflow `run_id` checked before an event is accepted; the verified Actions run ID is atomically bound to the D1 run. Local runner tokens are random, stored only on the runner and as SHA-256 hashes in D1, and can be revoked.

## Verification

```bash
make test
make build
make compose-config
python3 -m runner.loadforge.cli demo --scenario db_pool
```

Trusted private runners poll and execute jobs with `python3 -m runner.loadforge.cli runner-serve --control-url <worker-url> --token <runner-token> --workspace <repo>`. Add `--once` for a single-job smoke run.

The browser smoke uses the production static export and Playwright: `python3 /Users/rafi/.codex/skills/webapp-testing/scripts/with_server.py --server "npm run start --prefix web" --port 3000 -- python3 tests/smoke/ui_smoke.py`.

## Architecture

- `web/` — Next.js App Router dashboard exported as static assets for the Worker.
- `runner/` — typed Python schemas, policy validation, adaptive SLA search, evidence normalization, and report generation.
- `lab/` — deterministic DemoShop fault scenarios and Compose contract.
- `k6/` — trusted k6 template compiler output contract.
- `worker/` — D1 schema and API contract reference for the Cloudflare control plane.

Secrets stay in the execution plane. The LLM is optional for the deterministic path and may only propose typed objects; it never supplies shell or telemetry commands. Capacity results are lab-relative, not production guarantees.

## Configuration

See [`examples/sample-loadforge.yaml`](examples/sample-loadforge.yaml). User repositories must provide a compatible Compose environment, a health endpoint, and bounded scenario fixtures.

### `loadforge.yaml` reference

```yaml
version: 1
service:
  name: demoshop
  compose_file: compose.yml       # repository-relative; remote URLs are rejected
  target_service: api
  base_url: http://api:8000
  health_path: /health
  startup_timeout_seconds: 60
scenarios:
  checkout:
    method: POST
    path: /checkout
    body_fixture: scenarios/checkout.json
    expected_status: [200, 201]
sla_defaults: {p95_ms: 400, max_error_rate: 0.01}
limits: {max_rps: 300, max_vus: 100, max_run_seconds: 480}
telemetry:
  docker: true
  postgres: {enabled: true, service: postgres}
  redis: {enabled: true, service: redis}
  otel: {enabled: false}
faults: {enabled: false, dependencies: []}
mutations: {enabled: false, allowed_knobs: []}
```

`service` identifies the repository-relative Compose target and local health endpoint. Each `scenario` is an allowlisted HTTP request; fixtures must stay inside the repository. `sla_defaults` defines the pass/fail boundary. `limits` caps RPS, VUs, runtime, experiment count, and model calls. Telemetry adapters are opt-in and store normalized evidence only. Faults require configured Toxiproxy-compatible dependencies. Mutations are disabled by default and require an explicit typed knob allowlist such as `db_pool_size`. The public demo ignores user-supplied targets and uses only the bundled DemoShop configuration.

For GitHub execution, the control plane passes the requested scenario and SLA as workflow inputs. The runner also reads repository `sla_defaults` and `limits` when explicit inputs are omitted, and never raises a requested maximum above the repository policy.

Operational recovery procedures are in [`docs/runbook.md`](docs/runbook.md), including deployment smoke, GitHub/OIDC failures, quota handling, runner cleanup, and rollback guidance.

## Zero-cost caveat

The reference topology is designed for Cloudflare free limits, public GitHub Actions, k6, and optional BYOK Gemini/local inference. Third-party quotas and prices can change; the app fails closed rather than enabling paid fallback.
