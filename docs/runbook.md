# LoadForge operator runbook

This runbook covers the zero-cost reference deployment and the local execution plane. LoadForge fails closed when a required capability or quota is unavailable; it never upgrades to paid infrastructure automatically.

## Release and deployment

1. Build the static Next.js export: `npm run build --prefix web`.
2. Apply D1 migrations: `npm run migrate:remote --prefix worker`.
3. Deploy the Worker and `web/out` assets: `npm run deploy --prefix worker`.
4. Confirm `GET /api/health` returns `ok: true`.
5. Confirm the protected production smoke completes a bounded DemoShop run and persists a report. The deploy workflow records the commit-specific result in `system_smokes`.

Required deployment configuration is listed in `.env.example` and `worker/wrangler.jsonc`. Keep GitHub, Turnstile, session, and smoke tokens in Worker secrets. Keep model keys in the execution plane only.

## Stuck demo queue

1. Open `/system` and check active/queued counts and the latest smoke commit.
2. Inspect the configured GitHub workflow run for the matching `run_id`.
3. If the runner is still active, allow its cleanup path to finish. If the job is gone, cancel the run through `POST /api/runs/:id/cancel`.
4. Confirm the demo lease is released and that a new run can be reserved.

Never delete an active run’s lease manually while its GitHub job may still be running.

## Quotas and cost controls

If D1, Worker, GitHub Actions, or model-provider quotas are exhausted, stop new runs and keep the static site and read-only system page available. Expire old demo events through the scheduled cleanup, then wait for the provider’s reset. Do not add paid fallbacks or bypass the global demo cap.

## GitHub integration failures

- `github_auth_not_configured`: verify OAuth client secrets and callback URL.
- `github_app_not_configured`: verify App ID, slug, and private key secrets.
- `github_repository_not_in_installation`: reinstall the App on the selected repository and select it again.
- `project_readiness_required`: run repository readiness and fix every failed check before dispatch.
- OIDC callback rejection: verify `LOADFORGE_CONTROL_URL`, `id-token: write`, repository/workflow claims, and the audience requested by the runner.

Do not retry GitHub API failures in a tight loop. Check App installation scope and rate limits first.

## Model-provider failures

The deterministic engine can run without a model provider. A provider failure must leave measurements and evidence intact and produce an `INCONCLUSIVE` or deterministic report; it must not copy a user key into D1. Authenticated users can use a runner-local `GEMINI_API_KEY` or local model configuration.

## Runner and cleanup failures

The runner always attempts Compose cleanup in `finally`. If cleanup fails, record the run ID and Compose project name, then run the scoped command from the runner workspace:

```bash
docker compose -p <loadforge-run-project> -f <compose-file> down -v --remove-orphans
```

Only use the exact run project name. Do not remove unrelated Docker projects or volumes.

## Smoke failure and rollback

Never label a deployment healthy unless the commit-specific production smoke is `PASS`. If health works but the end-to-end smoke fails, leave the system page degraded, stop new demo dispatches, inspect the workflow callback and D1 state, and redeploy the last known-good commit through the normal deployment workflow.

## Local verification

```bash
make test
make build
make compose-config
python3 -m runner.loadforge.cli demo --scenario hidden
```

For browser checks, use the bundled Playwright runtime and the smoke command documented in `README.md`.
