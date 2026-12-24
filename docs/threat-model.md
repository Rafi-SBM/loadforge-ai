# LoadForge threat model

## Trust boundaries

The Cloudflare Worker stores identity, project metadata, run state, compact evidence, and reports. It never executes repository code, Docker, k6, model calls, or user target requests. The GitHub Actions job or registered local runner is the execution plane and owns source checkout, application secrets, telemetry credentials, and model keys.

## Assets

- GitHub identity, installation permissions, session tokens, and runner tokens.
- User repository contents, application credentials, model credentials, and telemetry.
- Control-plane integrity, run limits, event ordering, reports, and free-tier budget.

## Abuse paths and mitigations

| Threat | Mitigation |
| --- | --- |
| Public denial-of-service testing | Demo target is fixed to DemoShop; no arbitrary URL; hard RPS/VU/time caps; Turnstile and cooldown belong at the edge. |
| Model-generated command injection | Models return typed Pydantic-compatible data; deterministic compilers and enumerated adapters execute operations. |
| Callback spoofing/replay | GitHub callbacks validate OIDC issuer, audience, repository and workflow claims; local runners use revocable token hashes. |
| Secret exfiltration | No raw environment dumps or headers in events; redaction is applied before upload; secrets stay in the execution plane. |
| Malicious repository | Repository code runs only in the user’s own GitHub job/account or explicitly trusted local runner; Worker never builds it. |
| False diagnosis | Evidence IDs are mandatory; categories and supporting features are validated; unsupported results are `unknown`/`INCONCLUSIVE`. |

Remote target mode is explicitly deferred. If enabled later it must require ownership proof, conservative black-box limits, and a user acknowledgement.
