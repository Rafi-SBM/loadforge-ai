# Release acceptance matrix

This matrix records what is verified locally and what still requires deployment credentials or an external GitHub/Cloudflare environment.

| Gate | Evidence | Status |
| --- | --- | --- |
| Next.js static UI builds | `npm run build --prefix web` | PASS |
| Frontend lint and test gates | `npm run lint --prefix web`; `npm test --prefix web` | PASS |
| Runner lint/format gate | `ruff check runner tests`; `ruff format --check runner tests` | PASS |
| Dependency and secret release gates | CI runs `pip-audit`, npm high-severity audits, and committed-secret pattern scan | PASS by workflow configuration; CI execution required |
| Runtime dependency pinning | Python runtime and optional ADK locks plus npm lockfiles are committed; package manifests use exact versions | PASS by repository inspection |
| Main UI routes and interactions | `tests/smoke/ui_smoke.py`, `tests/smoke/next_interactions.py`, and `tests/smoke/demo_guard.py` against the built Next.js static export; Playwright verifies live event rendering, project/report interactions, and fail-closed demo controls | PASS |
| Benchmark metrics dashboard | Next.js `/evaluation` renders the eight-scenario ground-truth matrix, measured release metrics, evidence-citation/trajectory guarantees, and deterministic-fixture caveat | PASS; browser smoke |
| Accessibility affordances | Next.js controls expose accessible labels, dialog semantics, and live status regions for authentication, device approval, investigation launch, cancellation, and operational messages | PASS by UI contract; browser smoke |
| Next.js project/runner onboarding interactions | `tests/smoke/next_interactions.py` verifies project-plane selection and runner registration surface | PASS |
| Next.js authenticated project run action | Project screen posts a bounded typed checkout objective to `/api/projects/:id/runs` and navigates to the persisted report/timeline | PASS by Next.js build/contract |
| GitHub readiness gate | Readiness persists `READY`/`DEGRADED`; the Next.js project row updates immediately; GitHub project dispatch is rejected until `READY` | PASS by Worker/UI contract |
| Missing-workflow onboarding | Readiness response includes a fixed copyable workflow template with control URL, runner package installation, real execution, OIDC, and bounded runner invocation rendered by the Next.js project screen | PASS by Worker/UI contract |
| Next.js report status fidelity | Report screen reads persisted run/report APIs and displays the actual terminal or loading state | PASS by Next.js build/contract |
| Next.js report availability polling | Report screen keeps polling a non-terminal run until the persisted report arrives or the bounded window expires; browser smoke verifies persisted report rendering | PASS by Next.js build/contract |
| Next.js live investigation timeline | Homepage polls `/api/runs/:id/events` for the bounded run window and renders persisted phases, timestamps, summaries, failures, terminal events, and a report/timeline link | PASS by Next.js build/contract |
| Next.js cancellation interaction | Active investigation view exposes a cancel action and renders the terminal `CANCELLED` state after the control-plane response | PASS; browser smoke |
| Worker health/system/API routes | `tests/smoke/worker_smoke.py` against Wrangler local | PASS |
| D1 schema applies locally | `npm run migrate:local --prefix worker` (schema v5) | PASS |
| D1 normalized result materialization | Runner event ingestion persists typed experiment specs plus summaries, validated hypotheses, and report summary metadata without raw telemetry | PASS in Worker contract |
| Raw k6 payload exclusion | Worker callback ingestion removes raw `k6_summary` exports before persisting experiment events while retaining normalized summary/spec/evidence fields | PASS by Worker contract |
| Worker sensitive-field guard | Callback persistence rejects secret/header/body/environment/result-row field names before D1 storage while retaining the compact normalized event contract | PASS by Worker contract |
| Demo abuse/cost guardrails | D1 reservation migration; atomic active-cap reservation, per-client cooldown, daily cap, live `/api/system` count | PASS locally |
| Missing demo executor fails closed | Public demo creation returns `503 demo_runner_not_configured` when GitHub execution is not configured, and the Next.js composer disables itself when `/api/system` reports `LOCAL_ONLY` | PASS by Worker/UI contract |
| Configurable authenticated retention | Scheduled cleanup removes terminal authenticated run events, experiments, hypotheses, reports, and runs after `AUTH_SESSION_RETENTION_DAYS` while preserving active investigations | PASS by Worker contract |
| Session credential retention | Scheduled cleanup deletes expired session rows at their expiry boundary (logout already revokes immediately), independently of run-result retention | PASS by Worker contract |
| Run cancellation and user quota | `POST /api/runs/:id/cancel` releases demo lease; assigned local runners poll cancellation, terminate in-flight k6, and clean up; authenticated runs enforce 900-second/6-experiment/12-call policy and daily cap | PASS in Worker/runner contract |
| Local runner ownership binding | Local projects require an owner-active runner; leases and callbacks are restricted to that runner | PASS in Worker contract |
| One-time device registration | Runner claim atomically consumes an approved device code before issuing a token, preventing concurrent double claims | PASS; Worker contract |
| Local runner idle/backoff policy | Idle polling starts at 20–30 seconds and doubles after transport errors, capped at 60 seconds | PASS by CLI contract |
| GitHub runner event delivery and cancellation | GitHub-mode CLI streams emitted events, flushes any unsent terminal events in `finally`, and polls an OIDC-authorized run status to stop cancelled jobs | PASS by CLI/Worker contract |
| Authenticated objective propagation | Worker persists the requested typed SLA/scenario/maximum RPS and passes those values as workflow inputs; the runner consumes explicit inputs and falls back to repository `loadforge.yaml` defaults within configured limits | PASS by Worker/workflow/CLI contract |
| Runner event lifecycle ordering | Worker accepts only state-valid lifecycle events, rejects out-of-order callbacks, and preserves exact-sequence duplicate idempotence | PASS by Worker contract |
| Compose DemoShop starts/health/checkouts/cleans | `tests/smoke/compose_smoke.sh` | PASS |
| Real dependency fault path | Checkout traverses `api → toxiproxy → payment`; payment-latency toxic is allowlisted and applied by the runner | PASS locally |
| Idempotent Toxiproxy cleanup | Allowlisted toxic removal tolerates missing toxics on a fresh/previously-clean lab while rejecting other configuration failures | PASS; unit coverage |
| Redis dependency fault path | Checkout traverses `api → toxiproxy → redis`; the allowlisted timeout toxic changes the real checkout response to `503 cache_unavailable` and is removable | PASS locally |
| Retry-storm fault path | Intermittent payment failures cause the API’s bounded three-attempt retry policy to amplify downstream requests without unbounded looping | PASS locally; real Compose smoke observed 1–3 attempts |
| DemoShop resource isolation | API and dependencies have explicit CPU/memory ceilings in Compose | PASS by Compose contract |
| k6 tiny smoke | 1 VU / 3 iterations in Compose smoke | PASS |
| Production smoke recording | Deploy workflow checks `/api/health`, reads the nested Worker run status correctly, runs a protected end-to-end DemoShop run through terminal report, bypasses only the per-client cooldown for that authenticated smoke, and writes PASS/FAIL with the exact commit to D1 | READY; deployment secret required |
| Typed objectives/config/events | Pydantic runner contracts plus Worker per-event/objective invariants (including finite numeric bounds) reject malformed lifecycle data before persistence | PASS; Python unit/contract and Worker typecheck |
| Fail-fast repository configuration | Typed `sla_defaults` rejects unknown/out-of-range fields; missing scenario fixtures and credential-shaped fixture fields fail before Compose startup | PASS; unit coverage |
| Typed hypothesis proposals | Model adapters return strict `HypothesisProposal`; evidence validation calculates final status/confidence, filters unknown IDs, and downgrades contradictory evidence to `POSSIBLE` | PASS; unit coverage |
| k6 compiler is allowlisted | compiler tests, explicit scenario request map, and `run_k6` | PASS |
| Deterministic boundary/evidence/hypothesis loop | runner tests and real bounded runner smoke | PASS |
| End-to-end run deadline | Runner enforces `max_run_seconds` with a monotonic deadline and propagates remaining time to Compose startup and k6 subprocess execution | PASS by runner contract |
| Real adaptive k6 boundary path | `LOADFORGE_EXECUTE_REAL=1` performs bounded adaptive k6 probes and builds the result from measured summaries | PASS |
| Compose target portability | GitHub/local execution resolves a declared Compose-network target to its published host port; the shared workflow has no DemoShop-specific port override | PASS; real runner smoke |
| Boundary confirmation experiment | Search reserves one bounded validation probe before finalizing the deterministic or real boundary report | PASS; unit/evaluation coverage |
| Typed follow-up mutation | `ExperimentSpec` carries strict `FaultSpec`/`MutationSpec`; DB-pool validation uses only the explicitly allowlisted `db_pool_size` knob and records it in the report | PASS; unit coverage |
| Baseline SLA guard | Baseline failure returns `INCONCLUSIVE` with `BASELINE_SLA_FAILURE` and performs no escalation | PASS |
| Failed preflight state fidelity | A failed `PREFLIGHT_COMPLETED` event does not advance to `BASELINE`; the subsequent `FAILED_PREFLIGHT` terminal event preserves readiness-failure semantics | PASS by Worker lifecycle contract |
| Runtime preflight readiness | Compose health requires repeated success and the configured scenario receives one functional request before baseline/load | PASS locally |
| Provisioning and cleanup failure handling | Compose teardown runs even when `docker compose up` fails during partial startup; teardown failures are surfaced with the isolated Compose project name so leaked resources are actionable | PASS; unit coverage |
| Model preflight capability | Preflight runs a minimal runner-only Google GenAI JSON smoke when `LOADFORGE_MODEL` is configured, validates the exact typed response, and otherwise keeps deterministic mode provider-free without sending ordinary CI calls | PASS locally; provider smoke unit coverage |
| Local runner lease/execute/event/report path | Fresh-D1 E2E: `runner-serve --once` + real Compose/k6; run `COMPLETE`, 11 events, persisted report | PASS |
| Real execution-plane telemetry/evidence attachment | Real Compose/k6 lifecycle records normalized HTTP percentiles/request counts/checks, connection/TTFB signals, runner resource, Docker CPU/memory/network/block I/O, PostgreSQL active/idle/waiting sessions, and Redis INFO telemetry; unavailable optional adapters remain non-fatal and are disclosed as downgraded diagnostic confidence | PASS |
| Real evidence ID materialization | k6 normalization assigns deterministic evidence IDs per experiment before persistence, so summaries, packets, hypotheses, and reports share stable references | PASS; unit coverage |
| Evidence-backed report detail | Deterministic and real reports include compact normalized experiment tables, percentile/error/SLA values, evidence IDs, and provenance summary fields while excluding raw k6 telemetry | PASS; unit/lifecycle contract |
| Reproducible result provenance | GitHub runner `RunSpec` carries `GITHUB_SHA` and repository metadata into the final typed `RunResult` alongside the engine version | PASS by CLI/lifecycle contract |
| Secrets excluded from evidence | redaction policy and threat model | PASS (unit scope) |
| BYOK privacy disclosure | Next.js login, projects, and runners surfaces disclose Gemini free-tier content use and instruct users to keep keys in the execution plane | PASS by UI contract |
| Effective target safety | Real runner validates `LOADFORGE_BASE_URL` after overrides and rejects remote hosts, credentials, queries, and fragments | PASS; runner contract |
| Hosted repository path safety | Worker readiness rejects absolute, backslash, percent-encoded, oversized, and `..`-traversal Compose paths before GitHub Contents API access | PASS by Worker contract |
| ADK 2.x graph execution | Pinned `google-adk==2.7.1`; `tests/unit/test_adk_optional.py` constructs the provider-capable graph and executes `adk-smoke` through ADK `Runner`/`InMemorySessionService`, returning a typed deterministic `RunResult` with a bounded event trace | PASS with isolated ADK environment; live provider intentionally not exercised |
| GitHub OAuth/App installation | PKCE OAuth exchange; signed-in installation state callback; App-JWT installation verification and owner-scoped D1 binding | READY; external credentials required for live exchange |
| OAuth start / device approval UI | `/login`, `/device`, Worker smoke | PASS for local route/contracts; GitHub identity required for exchange |
| Invite-only access administration | Bootstrap admin IDs can list, approve, and revoke authenticated GitHub access through owner-scoped Worker endpoints; grants record administrator and optional expiry and `/api/me` exposes status | PASS by Worker contract; live identity required |
| GitHub repository readiness | Worker readiness route uses the project’s exact selected App installation token and validates safe local `base_url`/`health_path`, config/Compose/workflow activity, runner package installation, required `run_id` input, real execution, and OIDC permissions | READY; selected installation token required |
| GitHub repository binding | Project creation requires the selected installation, verifies repository ID/name through its installation token, stores canonical repository metadata, and rejects unverified repository replacement through project updates | READY; selected installation token required |
| GitHub OIDC callback | verifier checks ES256 algorithm/key ID, issuer, custom audience, repository name/ID, selected workflow/ref, workflow `run_id`, expiry, signature, and D1-bound token `jti` replay state | READY; real Actions JWT required |
| GitHub report persistence | GitHub callback ingestion materializes `REPORT_READY` into the same compact report store used by local runners, making `/api/runs/:id/report` available after Actions completion | PASS by Worker contract |
| GitHub Actions callback fail-closed behavior | Workflow requires `LOADFORGE_CONTROL_URL`; CLI obtains an audience-scoped OIDC token before sending events | PASS by workflow/CLI contract |
| GitHub dispatch race/failure handling | Project runs are persisted before Actions dispatch; dispatch failures create a terminal `RUN_FAILED` event instead of leaving an orphaned queued run | PASS by Worker contract |
| Demo callback sequence ownership | Demo run creation leaves sequence 1 to the execution-plane runner, avoiding a synthetic event conflict with the real `RUN_STARTED` callback | PASS by Worker contract |
| Demo dispatch failure and lease cleanup | Demo dispatch failures persist `GITHUB_DISPATCH_FAILED`, transition the run to `FAILED`, release the active lease, and terminal success/failure/cancellation releases leases immediately | PASS by Worker contract |
| Public demo kill switch | `tests/smoke/demo_mode_smoke.py` against Wrangler with `--var DEMO_MODE:disabled`: rejects new public runs with `503 demo_disabled`, exposes `DISABLED` through `/api/system`, and disables the Next.js launch action while health/system/read-only routes remain available | PASS; Wrangler black-box smoke + UI contract |
| Turnstile abuse gate | Server-side verification plus Next.js composer widget; deploy injects `TURNSTILE_SITE_KEY` at build time, handles script-ready race, and disables submission until a configured challenge token exists | READY; site/site secret required |
| Production D1/Worker/static deployment | Deploy workflow builds Next.js assets, applies remote migrations, injects release metadata/demo repository variables, rejects the JSONC D1 placeholder, deploys Worker/assets, and runs commit-verified smoke checks | NOT RUN; Cloudflare account required |
| Recruiter demo from public URL | production dispatch + persisted report | NOT RUN; deployed URL/GitHub repo required |
| Hidden recruiter scenario resolution | Public demo dispatch uses `hidden`; the execution-plane CLI resolves it to the bundled allowlisted fault before preflight, so the control plane never exposes the selected fault | PASS; unit coverage |
| Benchmark evaluation metrics | `python -m runner.loadforge.cli evaluate` reports accuracy, macro-F1, false-positive/inconclusive rates, boundary error, median experiments/wall-clock time, LLM calls, evidence-citation validity, and trajectory correctness across all 8 hidden-fault fixtures | PASS for deterministic fixture; repeated live runs still pending |
| Operator runbook | `docs/runbook.md` covers deployment, smoke, queue, quota, GitHub/OIDC, provider, cleanup, and rollback procedures | PASS |
| Configuration reference | README documents the typed `loadforge.yaml` service, scenario, SLA, limits, telemetry, fault, and mutation fields plus safety rules | PASS |
