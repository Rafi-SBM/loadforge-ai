import type { Env } from "./index";
import type { EventEnvelope, Project, Run } from "./contracts";
import {
  authenticatedLimits,
  demoLimits,
  validateEvent,
  validateObjective,
} from "./policy";
import {
  bearer,
  cookieValue,
  pkceChallenge,
  randomToken,
  safeCookie,
  sha256,
  transientCookie,
} from "./security";
import { Store } from "./store";
import { verifyGitHubOidc } from "./github";
import { checkRepositoryReadiness } from "./readiness";

const json = (
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    },
  });
async function body(request: Request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 128000) throw new Error("request body too large");
  return (await request.json()) as Record<string, any>;
}
function now() {
  return new Date().toISOString();
}
function isAdmin(userId: string, env: Env) {
  return (env.ADMIN_GITHUB_USER_IDS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(userId);
}
function id(prefix: string) {
  return `${prefix}_${randomToken(12)}`;
}
async function applyEventState(store: Store, event: EventEnvelope, env: Env) {
  const run = await store.getRun(event.run_id);
  if (!run) throw new Error("invalid_run");
  const terminal = ["COMPLETE", "INCONCLUSIVE", "FAILED", "CANCELLED"];
  if (terminal.includes(run.status)) return;
  const transition = async (next: any) => {
    const current = await store.getRun(event.run_id);
    if (current && current.status !== next)
      await store.transitionRun(event.run_id, next);
  };
  switch (event.type) {
    case "RUN_STARTED":
      if (run.status === "QUEUED") await transition("PROVISIONING");
      break;
    case "PREFLIGHT_COMPLETED":
      if (run.status === "PROVISIONING") await transition("PREFLIGHT");
      if (
        event.payload.passed === true &&
        (await store.getRun(event.run_id))?.status === "PREFLIGHT"
      )
        await transition("BASELINE");
      break;
    case "BASELINE":
      if (run.status === "BASELINE") await transition("BOUNDARY_DISCOVERY");
      break;
    case "EXPERIMENT_COMPLETED":
      if (run.status === "BOUNDARY_DISCOVERY") await transition("DIAGNOSING");
      break;
    case "HYPOTHESIS_VALIDATED":
      if (run.status === "DIAGNOSING")
        await transition("VALIDATING_HYPOTHESIS");
      break;
    case "REPORT_READY":
      if (run.status === "DIAGNOSING" || run.status === "VALIDATING_HYPOTHESIS")
        await transition("REPORTING");
      break;
    case "RUN_FINISHED": {
      const current = await store.getRun(event.run_id);
      if (current?.status === "REPORTING") await transition("CLEANUP");
      const terminalStatus =
        event.payload.status === "INCONCLUSIVE"
          ? "INCONCLUSIVE"
          : event.payload.status === "FAILED"
            ? "FAILED"
            : "COMPLETE";
      if ((await store.getRun(event.run_id))?.status === "CLEANUP")
        await transition(terminalStatus);
      await store.releaseDemo(event.run_id);
      break;
    }
    case "RUN_FAILED":
      await transition("FAILED");
      await store.releaseDemo(event.run_id);
      break;
    case "RUN_CANCELLED":
      await transition("CANCELLED");
      await store.releaseDemo(event.run_id);
      break;
  }
}

/**
 * Validate the lifecycle position before persisting a runner event. Returns
 * false for an exact duplicate so callback retries remain idempotent.
 */
async function assertEventState(
  store: Store,
  event: EventEnvelope,
): Promise<boolean> {
  const existing = (await store.getEvents(event.run_id)).find(
    (item: EventEnvelope) => item.seq === event.seq,
  );
  if (existing) {
    if (
      existing.type === event.type &&
      JSON.stringify(existing.payload) === JSON.stringify(event.payload)
    )
      return false;
    throw new Error("event sequence conflict");
  }
  const run = await store.getRun(event.run_id);
  if (!run) throw new Error("invalid_run");
  const terminal = ["COMPLETE", "INCONCLUSIVE", "FAILED", "CANCELLED"];
  if (terminal.includes(run.status)) throw new Error("run_is_terminal");
  const allowed: Record<string, Run["status"][]> = {
    RUN_STARTED: ["QUEUED", "PROVISIONING"],
    PREFLIGHT_COMPLETED: ["PROVISIONING"],
    BASELINE: ["BASELINE"],
    EXPERIMENT_COMPLETED: [
      "BOUNDARY_DISCOVERY",
      "DIAGNOSING",
      "VALIDATING_HYPOTHESIS",
    ],
    HYPOTHESIS_VALIDATED: ["DIAGNOSING", "VALIDATING_HYPOTHESIS"],
    REPORT_READY: ["DIAGNOSING", "VALIDATING_HYPOTHESIS"],
    RUN_FINISHED: ["REPORTING"],
    RUN_FAILED: [
      "QUEUED",
      "PROVISIONING",
      "PREFLIGHT",
      "BASELINE",
      "BOUNDARY_DISCOVERY",
      "DIAGNOSING",
      "VALIDATING_HYPOTHESIS",
      "REPORTING",
      "CLEANUP",
    ],
    RUN_CANCELLED: [
      "QUEUED",
      "PROVISIONING",
      "PREFLIGHT",
      "BASELINE",
      "BOUNDARY_DISCOVERY",
      "DIAGNOSING",
      "VALIDATING_HYPOTHESIS",
    ],
  };
  if (!allowed[event.type]?.includes(run.status))
    throw new Error(`invalid event state ${event.type} for ${run.status}`);
  return true;
}
async function persistReportEvent(store: Store, event: EventEnvelope, env: Env) {
  if (event.type !== "REPORT_READY" || typeof event.payload.markdown !== "string")
    return;
  const payloadSummary = event.payload.summary;
  await store.saveReport({
    run_id: event.run_id,
    summary: {
      run_id: event.run_id,
      engine_version:
        event.payload.engine_version ||
        (payloadSummary &&
        typeof payloadSummary === "object" &&
        "engine_version" in payloadSummary
          ? payloadSummary.engine_version
          : env.VERSION || "unknown"),
      ...(payloadSummary && typeof payloadSummary === "object"
        ? payloadSummary
        : {}),
    },
    markdown: event.payload.markdown,
    created_at: event.timestamp,
  });
}
async function bindGitHubCallbackToken(
  env: Env,
  claims: { jti?: string; exp?: number; run_id?: string },
  runId: string,
  seq: number,
) {
  if (!env.DB || !claims.jti || !claims.exp)
    throw new Error("OIDC replay binding unavailable");
  if (!claims.run_id || claims.run_id !== runId)
    throw new Error("OIDC workflow run ID mismatch");
  const run = await env.DB.prepare(
    "SELECT github_workflow_run_id FROM runs WHERE id=?",
  ).bind(runId).first();
  if (!run) throw new Error("run not found");
  const boundWorkflowRunId = run.github_workflow_run_id
    ? String(run.github_workflow_run_id)
    : "";
  if (boundWorkflowRunId && boundWorkflowRunId !== claims.run_id)
    throw new Error("OIDC workflow run already bound to another run");
  if (!boundWorkflowRunId) {
    const bound = await env.DB.prepare(
      "UPDATE runs SET github_workflow_run_id=? WHERE id=? AND github_workflow_run_id IS NULL",
    ).bind(claims.run_id, runId).run();
    if (!bound.meta?.changes) {
      const current = await env.DB.prepare(
        "SELECT github_workflow_run_id FROM runs WHERE id=?",
      ).bind(runId).first();
      if (String(current?.github_workflow_run_id || "") !== claims.run_id)
        throw new Error("OIDC workflow run already bound to another run");
    }
  }
  const jtiHash = await sha256(claims.jti);
  const existing = await env.DB.prepare(
    "SELECT run_id,last_seq FROM github_callback_tokens WHERE jti_hash=? AND expires_at>?",
  ).bind(jtiHash, now()).first();
  if (existing && String(existing.run_id) !== runId)
    throw new Error("OIDC token already bound to another run");
  if (!existing) {
    await env.DB.prepare(
      "INSERT INTO github_callback_tokens (jti_hash,run_id,last_seq,expires_at,created_at) VALUES (?,?,?,?,?)",
    ).bind(jtiHash, runId, seq, new Date(claims.exp * 1000).toISOString(), now()).run();
    return;
  }
  if (seq > 0 && seq < Number(existing.last_seq || 0))
    throw new Error("OIDC event sequence replayed");
  if (seq > Number(existing.last_seq || 0))
    await env.DB.prepare(
      "UPDATE github_callback_tokens SET last_seq=? WHERE jti_hash=? AND last_seq<?",
    ).bind(seq, jtiHash, seq).run();
}
function compactPersistedEvent(event: EventEnvelope): EventEnvelope {
  const forbidden = /^(authorization|cookie|token|secret|password|api[_-]?key|request[_-]?body|environment|env|result[_-]?rows)$/i;
  const inspect = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(inspect);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (forbidden.test(key)) throw new Error(`sensitive event field rejected: ${key}`);
      inspect(child);
    }
  };
  const safePayload = { ...event.payload };
  delete safePayload.k6_summary;
  inspect(safePayload);
  if (event.type !== "EXPERIMENT_COMPLETED") return event;
  return { ...event, payload: safePayload };
}
async function verifyTurnstile(
  token: string | undefined,
  env: Env,
  request: Request,
) {
  // Local Wrangler runs without a configured demo repository may skip the
  // external challenge. A hosted demo must fail closed if verification is
  // not configured, rather than silently becoming unauthenticated.
  if (!env.TURNSTILE_SECRET) return !env.DEMO_REPOSITORY;
  if (!token) return false;
  const response = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET,
        response: token,
        remoteip: request.headers.get("CF-Connecting-IP"),
      }),
    },
  );
  return ((await response.json()) as { success?: boolean }).success === true;
}
async function verifySystemSmoke(request: Request, env: Env) {
  const supplied = bearer(request);
  return Boolean(
    env.SYSTEM_SMOKE_TOKEN &&
      supplied &&
      (await sha256(supplied)) === (await sha256(env.SYSTEM_SMOKE_TOKEN)),
  );
}
async function userId(request: Request, env: Env) {
  const token = request.headers
    .get("cookie")
    ?.match(/(?:^|; )lf_session=([^;]+)/)?.[1];
  if (!token) return undefined;
  const hash = await sha256(token);
  if (!env.DB) return hash;
  const item = await env.DB.prepare(
    "SELECT user_id,expires_at FROM sessions WHERE token_hash=?",
  )
    .bind(hash)
    .first();
  return item && Date.parse(item.expires_at) > Date.now()
    ? (item.user_id as string)
    : undefined;
}
async function approvedUserId(request: Request, env: Env) {
  const uid = await userId(request, env);
  if (!uid) return undefined;
  if (env.ACCESS_MODE !== "invite_only" || !env.DB || isAdmin(uid, env)) return uid;
  const grant = await env.DB.prepare(
    "SELECT status,expires_at FROM access_grants WHERE user_id=?",
  )
    .bind(uid)
    .first();
  return grant?.status === "APPROVED" &&
    (!grant.expires_at || Date.parse(grant.expires_at) > Date.now())
    ? uid
    : undefined;
}
type RunnerIdentity = { id: string; owner_user_id: string };
async function runnerIdentity(request: Request, env: Env): Promise<RunnerIdentity | undefined> {
  const token = bearer(request);
  if (!token) return undefined;
  if (!env.DB) return token.length >= 32 ? { id: "memory", owner_user_id: "memory" } : undefined;
  const hash = await sha256(token);
  const runner = await env.DB.prepare(
    "SELECT id,owner_user_id FROM runners WHERE token_hash=? AND status=?",
  )
    .bind(hash, "ACTIVE")
    .first();
  return runner ? { id: String(runner.id), owner_user_id: String(runner.owner_user_id) } : undefined;
}
export async function route(request: Request, env: Env, store: Store) {
  const url = new URL(request.url);
  const method = request.method;
  try {
    if (method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": url.origin,
          "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
          "access-control-allow-headers": "content-type,authorization",
          "access-control-allow-credentials": "true",
          "access-control-max-age": "86400",
        },
      });
    if (url.pathname === "/api/health" && method === "GET")
      return json({
        ok: true,
        service: "loadforge-control",
        version: env.VERSION || "dev",
      });
    if (url.pathname === "/api/system" && method === "GET") {
      const smoke = env.DB
        ? await env.DB.prepare(
            "SELECT commit_sha,status,created_at FROM system_smokes ORDER BY created_at DESC LIMIT 1",
          ).first()
        : undefined;
      return json({
        control_plane: "PASS",
        d1_schema: env.DB ? "v5" : "memory",
        demo_mode: env.DEMO_MODE === "disabled" ? "DISABLED" : "ENABLED",
        demo_runner: env.DEMO_REPOSITORY ? "CONFIGURED" : "LOCAL_ONLY",
        model_provider: env.MODEL_PROVIDER_STATUS || "BYOK_READY",
        active_demo_runs: await store.activeDemoCount(),
        max_demo_runs: Number(env.MAX_GLOBAL_DEMO_RUNS || 1),
        ...(await store.runCounts()),
        deployment_commit: env.LAST_DEPLOYMENT_COMMIT || env.VERSION || "dev",
        last_smoke_at: smoke?.created_at || env.LAST_SMOKE_AT || null,
        last_smoke_status:
          smoke?.status || (env.LAST_SMOKE_AT ? "PASS" : "PENDING"),
        last_smoke_commit:
          smoke?.commit_sha ||
          env.LAST_DEPLOYMENT_COMMIT ||
          env.VERSION ||
          "dev",
      });
    }
    if (url.pathname === "/api/internal/system-smokes" && method === "POST") {
      const supplied = bearer(request);
      if (
        !env.DB ||
        !env.SYSTEM_SMOKE_TOKEN ||
        !supplied ||
        (await sha256(supplied)) !== (await sha256(env.SYSTEM_SMOKE_TOKEN))
      )
        return json({ error: "unauthorized" }, 401);
      const input = await body(request);
      const status = String(input.status || "");
      const commit = String(input.commit_sha || "");
      if (
        !commit ||
        commit.length > 128 ||
        !["PASS", "DEGRADED", "FAIL"].includes(status)
      )
        return json({ error: "invalid_smoke_result" }, 400);
      await env.DB.prepare(
        "INSERT INTO system_smokes (id,commit_sha,status,details_json,created_at) VALUES (?,?,?,?,?)",
      )
        .bind(
          id("smoke"),
          commit,
          status,
          JSON.stringify(input.details || {}),
          now(),
        )
        .run();
      return json({ ok: true, status, commit_sha: commit }, 201);
    }
    if (url.pathname === "/api/me" && method === "GET") {
      const uid = await userId(request, env);
      let accessStatus = "PENDING";
      if (uid && (isAdmin(uid, env) || env.ACCESS_MODE !== "invite_only" || !env.DB)) {
        accessStatus = "APPROVED";
      } else if (uid && env.DB) {
        const grant = await env.DB.prepare(
          "SELECT status,expires_at FROM access_grants WHERE user_id=?",
        )
          .bind(uid)
          .first();
        accessStatus =
          grant?.status === "APPROVED" &&
          (!grant.expires_at || Date.parse(grant.expires_at) > Date.now())
            ? "APPROVED"
            : grant?.status === "APPROVED"
              ? "EXPIRED"
              : String(grant?.status || "PENDING");
      }
      return uid
        ? json({
            user: { id: uid },
            access: isAdmin(uid, env)
              ? "admin"
              : env.ACCESS_MODE === "invite_only"
                ? "invite_only"
                : "open",
            access_status: accessStatus,
          })
        : json({ user: null, access: "invite_only" });
    }
    const adminGrant = url.pathname.match(
      /^\/api\/admin\/access-grants(?:\/([^/]+))?$/,
    );
    if (adminGrant && (method === "GET" || method === "DELETE")) {
      const uid = await userId(request, env);
      if (!uid || !isAdmin(uid, env)) return json({ error: "admin_required" }, 403);
      if (!env.DB) return json({ error: "d1_required" }, 503);
      if (method === "DELETE") {
        if (!adminGrant[1] || !/^\d+$/.test(adminGrant[1]))
          return json({ error: "github_user_id_required" }, 400);
        const changed = await env.DB.prepare(
          "UPDATE access_grants SET status='REVOKED',granted_by=? WHERE user_id=?",
        )
          .bind(uid, adminGrant[1])
          .run();
        return json({ revoked: Number(changed.meta?.changes || 0) === 1 });
      }
      const grants = await env.DB.prepare(
        "SELECT g.user_id,g.status,g.granted_by,g.expires_at,u.login FROM access_grants g LEFT JOIN users u ON u.id=g.user_id ORDER BY u.login",
      ).all();
      return json({ grants: grants.results || [] });
    }
    if (url.pathname === "/api/admin/access-grants" && method === "POST") {
      const uid = await userId(request, env);
      if (!uid || !isAdmin(uid, env)) return json({ error: "admin_required" }, 403);
      if (!env.DB) return json({ error: "d1_required" }, 503);
      const input = await body(request);
      const target = String(input.user_id || input.github_user_id || "").trim();
      if (!/^\d+$/.test(target)) return json({ error: "github_user_id_required" }, 400);
      const expiresAt = input.expires_at ? String(input.expires_at) : null;
      if (expiresAt && Number.isNaN(Date.parse(expiresAt)))
        return json({ error: "expires_at_invalid" }, 400);
      const user = await env.DB.prepare("SELECT id,login FROM users WHERE id=? OR github_user_id=?")
        .bind(target, target)
        .first();
      if (!user) return json({ error: "user_not_found" }, 404);
      await env.DB.prepare(
        "INSERT INTO access_grants (user_id,status,granted_by,expires_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET status=excluded.status,granted_by=excluded.granted_by,expires_at=excluded.expires_at",
      )
        .bind(String(user.id), "APPROVED", uid, expiresAt)
        .run();
      return json(
        { user_id: String(user.id), login: user.login, status: "APPROVED", expires_at: expiresAt },
        201,
      );
    }
    if (url.pathname === "/api/github/installations" && method === "GET") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      if (!env.DB) return json({ installations: [] });
      const result = await env.DB.prepare(
        "SELECT id,owner_login,installation_id FROM github_installations WHERE created_by=? ORDER BY owner_login",
      )
        .bind(uid)
        .all();
      return json({ installations: result.results || [] });
    }
    if (url.pathname === "/api/github/install" && method === "GET") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      if (!env.GITHUB_APP_SLUG || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
        return json({ error: "github_app_not_configured" }, 503);
      const state = randomToken(24);
      const target = new URL(
        `https://github.com/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new`,
      );
      target.searchParams.set("state", state);
      target.searchParams.set("redirect_url", `${url.origin}/api/github/install/callback`);
      const response = json({ install_url: target.toString() });
      response.headers.append(
        "set-cookie",
        transientCookie("lf_install_state", state, 600, url.protocol === "https:"),
      );
      return response;
    }
    if (url.pathname === "/api/github/install/callback" && method === "GET") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      const state = url.searchParams.get("state");
      const installationId = url.searchParams.get("installation_id");
      if (!state || state !== cookieValue(request, "lf_install_state"))
        return json({ error: "github_install_state_mismatch" }, 400);
      if (!installationId || !/^\d+$/.test(installationId))
        return json({ error: "github_installation_id_invalid" }, 400);
      if (!env.DB || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
        return json({ error: "github_app_not_configured" }, 503);
      const { appInstallation } = await import("./github-app");
      const installation = await appInstallation(
        env.GITHUB_APP_ID,
        env.GITHUB_APP_PRIVATE_KEY,
        installationId,
      );
      if (String(installation.id) !== installationId || !installation.account?.login)
        return json({ error: "github_installation_invalid" }, 400);
      await env.DB.prepare(
        "INSERT INTO github_installations (id,owner_login,installation_id,created_by) VALUES (?,?,?,?) ON CONFLICT(installation_id) DO UPDATE SET owner_login=excluded.owner_login,created_by=excluded.created_by",
      )
        .bind(`gh_${installationId}`, installation.account.login, installationId, uid)
        .run();
      const response = new Response(null, { status: 302, headers: { location: "/projects" } });
      response.headers.append(
        "set-cookie",
        transientCookie("lf_install_state", "", 0, url.protocol === "https:"),
      );
      return response;
    }
    const installationRepos = url.pathname.match(
      /^\/api\/github\/installations\/([^/]+)\/repositories$/,
    );
    if (installationRepos && method === "GET") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      if (!env.DB || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
        return json({ error: "github_app_not_configured" }, 503);
      const installation = await env.DB.prepare(
        "SELECT installation_id FROM github_installations WHERE installation_id=? AND created_by=?",
      )
        .bind(installationRepos[1], uid)
        .first();
      if (!installation) return json({ error: "installation_not_found" }, 404);
      const { installationToken, githubFetch } = await import("./github-app");
      const token = await installationToken(
        env.GITHUB_APP_ID,
        env.GITHUB_APP_PRIVATE_KEY,
        String(installation.installation_id),
      );
      const data = (await githubFetch(
        `/installation/repositories?per_page=100`,
        token,
      )) as {
        repositories?: Array<{
          id?: number;
          full_name?: string;
          name?: string;
          owner?: { login?: string };
          default_branch?: string;
          private?: boolean;
        }>;
      };
      return json({
        repositories: (data.repositories || [])
          .filter((repo) => repo.full_name && repo.owner?.login && repo.name)
          .map((repo) => ({
            id: repo.id,
            full_name: repo.full_name,
            owner: repo.owner?.login,
            name: repo.name,
            default_branch: repo.default_branch || "main",
            private: Boolean(repo.private),
          })),
      });
    }
    if (url.pathname === "/api/auth/logout" && method === "POST") {
      const sessionToken = cookieValue(request, "lf_session");
      if (env.DB && sessionToken)
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?")
          .bind(await sha256(sessionToken))
          .run();
      return json({ ok: true }, 200, {
        "set-cookie": `lf_session=; HttpOnly;${url.protocol === "https:" ? " Secure;" : ""} SameSite=Lax; Path=/; Max-Age=0`,
      });
    }
    if (url.pathname === "/api/auth/github/start" && method === "GET") {
      if (!env.GITHUB_CLIENT_ID)
        return json({ error: "github_auth_not_configured" }, 503);
      const state = randomToken(24);
      const verifier = randomToken(32);
      const challenge = await pkceChallenge(verifier);
      const callback = `${url.origin}/api/auth/github/callback`;
      const target = new URL("https://github.com/login/oauth/authorize");
      target.searchParams.set("client_id", env.GITHUB_CLIENT_ID || "");
      target.searchParams.set("redirect_uri", callback);
      target.searchParams.set("scope", "read:user read:org");
      target.searchParams.set("state", state);
      target.searchParams.set("code_challenge", challenge);
      target.searchParams.set("code_challenge_method", "S256");
      const response = json({ authorize_url: target.toString() }, 200, {
        "cache-control": "no-store",
      });
      response.headers.append(
        "set-cookie",
        transientCookie("lf_oauth_state", state, 600, url.protocol === "https:"),
      );
      response.headers.append(
        "set-cookie",
        transientCookie("lf_oauth_verifier", verifier, 600, url.protocol === "https:"),
      );
      return response;
    }
    if (url.pathname === "/api/auth/github/callback" && method === "GET") {
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (!code || !state) return json({ error: "missing_code_or_state" }, 400);
      if (state !== cookieValue(request, "lf_oauth_state"))
        return json({ error: "oauth_state_mismatch" }, 400);
      const verifier = cookieValue(request, "lf_oauth_verifier");
      if (!verifier) return json({ error: "oauth_verifier_missing" }, 400);
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET)
        return json({ error: "github_auth_not_configured" }, 503);
      const tokenResponse = await fetch(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            code,
            code_verifier: verifier,
          }),
        },
      );
      const token = (await tokenResponse.json()) as { access_token?: string };
      if (!token.access_token)
        return json({ error: "github_token_exchange_failed" }, 401);
      const profile = (await fetch("https://api.github.com/user", {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "loadforge-control",
          authorization: `Bearer ${token.access_token}`,
        },
      }).then((response) => response.json())) as {
        id?: number;
        login?: string;
        avatar_url?: string;
      };
      if (!profile.id || !profile.login)
        return json({ error: "github_profile_failed" }, 401);
      const session = randomToken();
      const expires = new Date(Date.now() + 604800000).toISOString();
      if (env.DB)
        await env.DB.prepare(
          "INSERT INTO users (id,github_user_id,login,avatar_url,created_at) VALUES (?,?,?,?,?) ON CONFLICT(github_user_id) DO UPDATE SET login=excluded.login,avatar_url=excluded.avatar_url",
        )
          .bind(
            String(profile.id),
            String(profile.id),
            profile.login,
            profile.avatar_url || "",
            now(),
          )
          .run();
      if (env.DB) {
        try {
          const installations = (await fetch(
            "https://api.github.com/user/installations",
            {
              headers: {
                accept: "application/vnd.github+json",
                "user-agent": "loadforge-control",
                authorization: `Bearer ${token.access_token}`,
              },
            },
          ).then((response) => response.json())) as {
            installations?: Array<{
              id?: number;
              account?: { login?: string };
            }>;
          };
          for (const installation of installations.installations || []) {
            if (!installation.id || !installation.account?.login) continue;
            await env.DB.prepare(
              "INSERT INTO github_installations (id,owner_login,installation_id,created_by) VALUES (?,?,?,?) ON CONFLICT(installation_id) DO UPDATE SET owner_login=excluded.owner_login,created_by=excluded.created_by",
            )
              .bind(
                `gh_${installation.id}`,
                installation.account.login,
                String(installation.id),
                String(profile.id),
              )
              .run();
          }
        } catch {
          /* Installation discovery is retried by the authenticated installations route. */
        }
      }
      if (env.DB)
        await env.DB.prepare(
          "INSERT INTO sessions (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)",
        )
          .bind(id("sess"), String(profile.id), await sha256(session), expires)
          .run();
      const redirect = new Response(null, {
        status: 302,
        headers: {
          location: "/",
          "set-cookie": safeCookie(session, 604800, url.protocol === "https:"),
        },
      });
      const secure = url.protocol === "https:";
      redirect.headers.append("set-cookie", transientCookie("lf_oauth_state", "", 0, secure));
      redirect.headers.append("set-cookie", transientCookie("lf_oauth_verifier", "", 0, secure));
      return redirect;
    }
    if (url.pathname === "/api/demo/runs" && method === "POST") {
      if (env.DEMO_MODE === "disabled")
        return json({ error: "demo_disabled" }, 503);
      const input = await body(request);
      const systemSmoke = await verifySystemSmoke(request, env);
      if (!env.DEMO_REPOSITORY || !env.DEMO_GITHUB_TOKEN)
        return json({ error: "demo_runner_not_configured" }, 503);
      if (!systemSmoke &&
        !(await verifyTurnstile(input.turnstile_token, env, request)))
        return json({ error: "turnstile_required" }, 403);
      const clientHash = await sha256(
        request.headers.get("CF-Connecting-IP") ||
          request.headers.get("x-forwarded-for") ||
          "anonymous",
      );
      const runId = id("demo");
      const reservation = await store.reserveDemo(
        clientHash,
        runId,
        Math.max(1, Number(env.MAX_GLOBAL_DEMO_RUNS || 1)),
        Math.max(1, Number(env.DEMO_COOLDOWN_MINUTES || 15)),
        Math.max(1, Number(env.MAX_DAILY_DEMO_RUNS || 10)),
        systemSmoke,
      );
      if (!reservation.ok) return json({ error: reservation.reason }, 429);
      const objective = validateObjective({
        scenario_id: "checkout",
        objective: "find_boundary",
        p95_ms: Number(input.p95_ms || 400),
        max_error_rate: Number(input.max_error_rate ?? 0.01),
        max_rps: Math.min(Number(input.max_rps || 300), demoLimits.max_rps),
      });
      const run: Run = {
        id: runId,
        project_id: "demo",
        mode: "demo",
        status: "QUEUED",
        objective,
        limits: demoLimits,
        created_at: now(),
        updated_at: now(),
      };
      await store.createRun(run);
      if (env.DEMO_REPOSITORY && env.DEMO_GITHUB_TOKEN) {
        const { dispatchWorkflow } = await import("./github");
        try {
          await dispatchWorkflow(
            env.DEMO_GITHUB_TOKEN,
            env.DEMO_REPOSITORY,
            env.DEMO_WORKFLOW || "live-investigation.yml",
            "main",
            {
              run_id: run.id,
              scenario: "hidden",
              p95_ms: String(objective.p95_ms),
              max_error_rate: String(objective.max_error_rate),
              max_rps: String(objective.max_rps),
            },
          );
        } catch (error) {
          const failure: EventEnvelope = {
            run_id: run.id,
            seq: 2,
            type: "RUN_FAILED",
            timestamp: now(),
            payload: {
              code: "GITHUB_DISPATCH_FAILED",
              message: error instanceof Error ? error.message : "GitHub workflow dispatch failed",
            },
          };
          await store.appendEvent(failure);
          await applyEventState(store, failure, env);
          return json({ error: "github_dispatch_failed", run: await store.getRun(run.id) }, 502);
        }
      }
      return json(run, 202);
    }
    if (url.pathname === "/api/projects" && method === "GET") {
      const uid = await approvedUserId(request, env);
      if (!uid) return json({ error: "unauthorized_or_access_pending" }, 401);
      return json({ projects: await store.listProjects(uid) });
    }
    if (url.pathname === "/api/projects" && method === "POST") {
      const uid = await approvedUserId(request, env);
      if (!uid) return json({ error: "unauthorized_or_access_pending" }, 401);
      const input = await body(request);
      if (!["github_compose", "local_runner"].includes(input.type || ""))
        return json({ error: "unsupported_project_type" }, 400);
      if (input.type === "local_runner" && typeof input.runner_id !== "string")
        return json({ error: "runner_id_required" }, 400);
      if (
        input.type === "github_compose" &&
        (!input.repo ||
          typeof input.repo.owner !== "string" ||
          typeof input.repo.name !== "string" ||
          !Number.isInteger(Number(input.repo.id)) ||
          Number(input.repo.id) <= 0 ||
          !/^[A-Za-z0-9_.-]+$/.test(input.repo.owner) ||
          !/^[A-Za-z0-9_.-]+$/.test(input.repo.name))
      )
        return json({ error: "github_repository_required" }, 400);
      if (
        input.type === "github_compose" &&
        input.repo.id !== undefined &&
        (!Number.isInteger(Number(input.repo.id)) || Number(input.repo.id) <= 0)
      )
        return json({ error: "github_repository_id_invalid" }, 400);
      let verifiedRepo = input.repo;
      if (input.type === "github_compose") {
        if (!env.DB || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY ||
          typeof input.installation_id !== "string" || !/^\d+$/.test(input.installation_id))
          return json({ error: "github_app_installation_required" }, 409);
        const installation = await env.DB.prepare(
          "SELECT installation_id,owner_login FROM github_installations WHERE installation_id=? AND owner_login=? AND created_by=?",
        ).bind(input.installation_id, input.repo.owner, uid).first();
        if (!installation) return json({ error: "github_repository_not_in_installation" }, 403);
        const { githubFetch, installationToken } = await import("./github-app");
        const token = await installationToken(
          env.GITHUB_APP_ID,
          env.GITHUB_APP_PRIVATE_KEY,
          String(installation.installation_id),
        );
        const remote = await githubFetch(
          `/repos/${encodeURIComponent(input.repo.owner)}/${encodeURIComponent(input.repo.name)}`,
          token,
        ) as { id?: number; full_name?: string; default_branch?: string };
        if (Number(remote.id) !== Number(input.repo.id) ||
          remote.full_name?.toLowerCase() !== `${input.repo.owner}/${input.repo.name}`.toLowerCase())
          return json({ error: "github_repository_metadata_mismatch" }, 409);
        verifiedRepo = {
          owner: input.repo.owner,
          name: input.repo.name,
          id: Number(remote.id),
          default_branch: remote.default_branch || input.repo.default_branch,
          installation_id: String(installation.installation_id),
        };
      }
      const project: Project = {
        id: id("proj"),
        owner_user_id: uid,
        type: input.type,
        name: String(input.name || "Untitled project").slice(0, 80),
        status: "PENDING",
        repo: verifiedRepo,
        runner_id: input.runner_id,
      };
      if (input.type === "local_runner") {
        if (!env.DB) return json({ error: "d1_required" }, 503);
        const runner = await env.DB.prepare(
          "SELECT id FROM runners WHERE id=? AND owner_user_id=? AND status='ACTIVE'",
        ).bind(input.runner_id, uid).first();
        if (!runner) return json({ error: "runner_not_owned_or_active" }, 403);
      }
      return json(await store.createProject(project), 201);
    }
    const projectMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch) {
      const uid = await approvedUserId(request, env);
      if (!uid) return json({ error: "unauthorized_or_access_pending" }, 401);
      const projects = await store.listProjects(uid);
      const project = projects.find((item: any) => item.id === projectMatch[1]);
      if (!project) return json({ error: "not_found" }, 404);
      if (method === "GET") return json(project);
      if (method === "PATCH") {
        const input = await body(request);
        if (project.type === "github_compose" && input.repo !== undefined)
          return json({ error: "repository_reselection_required" }, 409);
        if (project.type === "local_runner" && input.runner_id && env.DB) {
          const runner = await env.DB.prepare(
            "SELECT id FROM runners WHERE id=? AND owner_user_id=? AND status='ACTIVE'",
          ).bind(input.runner_id, uid).first();
          if (!runner) return json({ error: "runner_not_owned_or_active" }, 403);
        }
        const updated = await store.updateProject(project.id, uid, {
          name: input.name ? String(input.name).slice(0, 80) : project.name,
          repo: input.repo || project.repo,
          runner_id: input.runner_id || project.runner_id,
        });
        return json(updated);
      }
      if (method === "DELETE") {
        await store.deleteProject(project.id, uid);
        return json({ ok: true });
      }
    }
    const projectRun = url.pathname.match(/^\/api\/projects\/([^/]+)\/runs$/);
    if (projectRun && method === "POST") {
      const uid = await approvedUserId(request, env);
      if (!uid) return json({ error: "unauthorized_or_access_pending" }, 401);
      const project = (await store.listProjects(uid)).find(
        (item: any) => item.id === projectRun[1],
      ) as Project | undefined;
      if (!project) return json({ error: "not_found" }, 404);
      if (project.type === "github_compose" && project.status !== "READY")
        return json({ error: "project_readiness_required" }, 409);
      const input = await body(request);
      if (
        (await store.dailyUserRunCount(uid)) >=
        Math.max(1, Number(env.MAX_USER_DAILY_RUNS || 20))
      )
        return json({ error: "user_daily_limit" }, 429);
      const objective = validateObjective(
        {
          scenario_id: String(input.scenario_id || "checkout"),
          objective: input.objective || "find_boundary",
          p95_ms: Number(input.p95_ms || 400),
          max_error_rate: Number(input.max_error_rate ?? 0.01),
          max_rps: Number(input.max_rps || 300),
        },
        {
          ...authenticatedLimits,
          max_rps: Math.min(
            authenticatedLimits.max_rps,
            Number(input.max_rps || 300),
          ),
        },
      );
      const run: Run = {
        id: id("run"),
        project_id: project.id,
        requested_by: uid,
        mode: project.type,
        status: "QUEUED",
        objective,
        limits: authenticatedLimits,
        created_at: now(),
        updated_at: now(),
      };
      if (project.type === "github_compose") {
        if (!env.DB || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
          return json({ error: "github_app_not_configured" }, 503);
        const repository = `${project.repo?.owner}/${project.repo?.name}`;
        const installation = await env.DB.prepare(
          "SELECT installation_id FROM github_installations WHERE installation_id=? AND owner_login=? AND created_by=?",
        )
          .bind(project.repo?.installation_id, project.repo?.owner, uid)
          .first();
        if (!installation)
          return json({ error: "github_app_installation_required" }, 409);
        const { installationToken } = await import("./github-app");
        const { dispatchWorkflow } = await import("./github");
        const installationAccessToken = await installationToken(
          env.GITHUB_APP_ID,
          env.GITHUB_APP_PRIVATE_KEY,
          String(installation.installation_id),
        );
        await store.createRun(run);
        try {
          await dispatchWorkflow(
            installationAccessToken,
            repository,
            "live-investigation.yml",
            project.repo?.default_branch || "main",
            {
              run_id: run.id,
              scenario: objective.scenario_id,
              p95_ms: String(objective.p95_ms),
              max_error_rate: String(objective.max_error_rate),
              max_rps: String(objective.max_rps),
            },
          );
        } catch (error) {
          const failure: EventEnvelope = {
            run_id: run.id,
            seq: 1,
            type: "RUN_FAILED",
            timestamp: now(),
            payload: {
              code: "GITHUB_DISPATCH_FAILED",
              message: error instanceof Error ? error.message : "GitHub workflow dispatch failed",
            },
          };
          await store.appendEvent(failure);
          await applyEventState(store, failure, env);
          return json({ error: "github_dispatch_failed", run: await store.getRun(run.id) }, 502);
        }
      }
      if (project.type !== "github_compose") await store.createRun(run);
      return json(run, 202);
    }
    const readiness = url.pathname.match(
      /^\/api\/projects\/([^/]+)\/readiness$/,
    );
    if (readiness && method === "POST") {
      const uid = await approvedUserId(request, env);
      if (!uid) return json({ error: "unauthorized_or_access_pending" }, 401);
      const project = (await store.listProjects(uid)).find(
        (item: any) => item.id === readiness[1],
      ) as Project | undefined;
      if (!project || !project.repo)
        return json({ error: "repository_not_configured" }, 400);
      if (!env.DB || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
        return json({ error: "github_app_not_configured" }, 503);
      const installation = await env.DB.prepare(
        "SELECT installation_id FROM github_installations WHERE installation_id=? AND owner_login=? AND created_by=?",
      ).bind(project.repo.installation_id, project.repo.owner, uid).first();
      if (!installation) return json({ error: "github_app_installation_required" }, 409);
      const { installationToken } = await import("./github-app");
      const token = await installationToken(env.GITHUB_APP_ID,env.GITHUB_APP_PRIVATE_KEY,String(installation.installation_id));
      const result = await checkRepositoryReadiness(project.repo, token);
      await store.updateProject(project.id, uid, {
        status: result.status === "READY" ? "READY" : "DEGRADED",
      });
      return json(result);
    }
    if (url.pathname === "/api/runners/device-codes" && method === "POST") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      const code = randomToken(4).toUpperCase().slice(0, 8);
      const expires = new Date(Date.now() + 600000).toISOString();
      if (env.DB)
        await env.DB.prepare(
          "INSERT INTO device_codes (code,user_id,expires_at,status) VALUES (?,?,?,?)",
        )
          .bind(code, uid, expires, "PENDING")
          .run();
      return json(
        {
          code,
          expires_at: expires,
          approval_url: `${url.origin}/device?code=${code}`,
        },
        201,
      );
    }
    const approve = url.pathname.match(
      /^\/api\/runners\/device-codes\/([A-F0-9]+)\/approve$/,
    );
    if (approve && method === "POST") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      if (!env.DB) return json({ error: "d1_required" }, 503);
      const changed = await env.DB.prepare(
        "UPDATE device_codes SET status='APPROVED' WHERE code=? AND user_id=? AND status='PENDING' AND expires_at>?",
      )
        .bind(approve[1], uid, now())
        .run();
      return (changed.meta?.changes || 0) > 0
        ? json({ ok: true, status: "APPROVED" })
        : json({ error: "invalid_or_expired_device_code" }, 409);
    }
    if (url.pathname === "/api/internal/runners/claim" && method === "POST") {
      const input = await body(request);
      if (!env.DB) return json({ error: "d1_required" }, 503);
      const code = String(input.code || "").toUpperCase();
      const device = await env.DB.prepare(
        "SELECT code,user_id FROM device_codes WHERE code=? AND status='APPROVED' AND expires_at>?",
      )
        .bind(code, now())
        .first();
      if (!device)
        return json({ error: "invalid_or_unapproved_device_code" }, 409);
      const claimed = await env.DB.prepare(
        "UPDATE device_codes SET status='USED' WHERE code=? AND status='APPROVED' AND expires_at>?",
      )
        .bind(code, now())
        .run();
      if (Number(claimed.meta?.changes || 0) !== 1)
        return json({ error: "device_code_already_claimed" }, 409);
      const token = randomToken();
      const runnerId = id("runner");
      await env.DB.prepare(
        "INSERT INTO runners (id,owner_user_id,name,token_hash,status,capabilities_json,last_seen_at) VALUES (?,?,?,?,?,?,?)",
      ).bind(
        runnerId,
        device.user_id,
        String(input.name || "workstation").slice(0, 80),
        await sha256(token),
        "ACTIVE",
        JSON.stringify(input.capabilities || []),
        now(),
      ).run();
      return json(
        {
          runner_id: runnerId,
          token,
          warning:
            "Store this token in the runner only; it will not be shown again.",
        },
        201,
      );
    }
    if (url.pathname === "/api/runners" && method === "GET") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      if (!env.DB) return json({ runners: [] });
      const result = await env.DB.prepare(
        "SELECT id,name,status,capabilities_json,last_seen_at FROM runners WHERE owner_user_id=? ORDER BY name",
      )
        .bind(uid)
        .all();
      return json({ runners: result.results || [] });
    }
    const revoke = url.pathname.match(/^\/api\/runners\/([^/]+)\/revoke$/);
    if (revoke && method === "POST") {
      const uid = await userId(request, env);
      if (!uid) return json({ error: "unauthorized" }, 401);
      if (env.DB)
        await env.DB.prepare(
          "UPDATE runners SET status=? WHERE id=? AND owner_user_id=?",
        )
          .bind("REVOKED", revoke[1], uid)
          .run();
      return json({ ok: true });
    }
    const runMatch = url.pathname.match(
      /^\/api\/runs\/([^/]+)(?:\/(events|report))?$/,
    );
    const cancelMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
    if (cancelMatch && method === "POST") {
      const run = await store.getRun(cancelMatch[1]);
      if (!run) return json({ error: "not_found" }, 404);
      if (run.project_id !== "demo") {
        const uid = await userId(request, env);
        if (!uid || run.requested_by !== uid)
          return json({ error: "unauthorized" }, 401);
      }
      if (run.status === "CANCELLED") return json({ run, cancelled: true });
      if (["COMPLETE", "INCONCLUSIVE", "FAILED"].includes(run.status))
        return json({ run, cancelled: false });
      const cancellationEvent: EventEnvelope = {
        run_id: run.id,
        seq: (await store.getEvents(run.id)).length + 1,
        type: "RUN_CANCELLED",
        timestamp: now(),
        payload: { reason: "requested_by_user" },
      };
      await assertEventState(store, cancellationEvent);
      await store.appendEvent(cancellationEvent);
      await applyEventState(store, cancellationEvent, env);
      return json({ run: await store.getRun(run.id), cancelled: true });
    }
    if (runMatch) {
      const [, runId, sub] = runMatch;
      const run = await store.getRun(runId);
      if (!run) return json({ error: "not_found" }, 404);
      if (run.project_id !== "demo") {
        const uid = await userId(request, env);
        if (!uid || run.requested_by !== uid)
          return json({ error: "unauthorized" }, 401);
      }
      if (sub === "events")
        return json({
          events: await store.getEvents(
            runId,
            Number(url.searchParams.get("after") || 0),
          ),
        });
      if (sub === "report") {
        const report = await store.getReport(runId);
        return report ? json(report) : json({ error: "report_not_ready" }, 404);
      }
      return json({ run, events: await store.getEvents(runId) });
    }
    if (url.pathname === "/api/internal/github/events" && method === "POST") {
      const token = bearer(request);
      if (!token) return json({ error: "unauthorized" }, 401);
      const input = await body(request);
      const runId = String(input.run_id || "");
      const run = await store.getRun(runId);
      if (!run) return json({ error: "invalid_run" }, 409);
      if (["COMPLETE", "FAILED", "CANCELLED", "INCONCLUSIVE"].includes(run.status))
        return json({ error: "run_is_terminal" }, 409);
      let expectedRepository = "";
      let expectedRepositoryId = "";
      let expectedRef = "refs/heads/main";
      if (run.project_id === "demo")
        expectedRepository = env.DEMO_REPOSITORY || "";
      if (run.project_id === "demo") expectedRepositoryId = env.DEMO_REPOSITORY_ID || "";
      else if (env.DB) {
        const project = await env.DB.prepare(
          "SELECT repo_json FROM projects WHERE id=?",
        )
          .bind(run.project_id)
          .first();
        if (project?.repo_json) {
          const repo = JSON.parse(project.repo_json);
          expectedRepository = repo.owner + "/" + repo.name;
          expectedRepositoryId = repo.id ? String(repo.id) : "";
          expectedRef = `refs/heads/${repo.default_branch || "main"}`;
        }
      }
      if (!expectedRepository)
        return json({ error: "run_repository_not_configured" }, 409);
      const claims = await verifyGitHubOidc(token, {
        repository: expectedRepository,
        repositoryId: expectedRepositoryId || undefined,
        workflow:
          run.project_id === "demo"
            ? env.DEMO_WORKFLOW || "live-investigation.yml"
            : "live-investigation.yml",
        ref: expectedRef,
      });
      const event = input.event as EventEnvelope;
      validateEvent(event);
      if (event.run_id !== runId) return json({ error: "run_mismatch" }, 409);
      await bindGitHubCallbackToken(env, claims, runId, event.seq);
      const persistedEvent = compactPersistedEvent(event);
      const shouldPersist = await assertEventState(store, persistedEvent);
      if (!shouldPersist) return json({ accepted: true, duplicate: true });
      await store.appendEvent(persistedEvent);
      await persistReportEvent(store, event, env);
      await applyEventState(store, event, env);
      return json({ accepted: true });
    }
    const githubRunStatus = url.pathname.match(
      /^\/api\/internal\/github\/runs\/([^/]+)\/status$/,
    );
    if (githubRunStatus && method === "GET") {
      const token = bearer(request);
      if (!token) return json({ error: "unauthorized" }, 401);
      const run = await store.getRun(githubRunStatus[1]);
      if (!run) return json({ error: "invalid_run" }, 409);
      let expectedRepository = "";
      let expectedRepositoryId = "";
      let expectedRef = "refs/heads/main";
      if (run.project_id === "demo") {
        expectedRepository = env.DEMO_REPOSITORY || "";
        expectedRepositoryId = env.DEMO_REPOSITORY_ID || "";
      } else if (env.DB) {
        const project = await env.DB.prepare(
          "SELECT repo_json FROM projects WHERE id=?",
        )
          .bind(run.project_id)
          .first();
        if (project?.repo_json) {
          const repo = JSON.parse(project.repo_json);
          expectedRepository = repo.owner + "/" + repo.name;
          expectedRepositoryId = repo.id ? String(repo.id) : "";
          expectedRef = `refs/heads/${repo.default_branch || "main"}`;
        }
      }
      if (!expectedRepository)
        return json({ error: "run_repository_not_configured" }, 409);
      const claims = await verifyGitHubOidc(token, {
        repository: expectedRepository,
        repositoryId: expectedRepositoryId || undefined,
        workflow:
          run.project_id === "demo"
            ? env.DEMO_WORKFLOW || "live-investigation.yml"
            : "live-investigation.yml",
        ref: expectedRef,
      });
      await bindGitHubCallbackToken(env, claims, run.id, 0);
      return json({ run_id: run.id, status: run.status });
    }
    if (url.pathname === "/api/internal/runner/lease" && method === "POST") {
      const identity = await runnerIdentity(request, env);
      if (!identity)
        return json({ error: "unauthorized" }, 401);
      if (!env.DB) return json({ run: null });
      const result = await env.DB.prepare(
        "SELECT r.* FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.status='QUEUED' AND r.mode='local_runner' AND p.runner_id=? AND p.owner_user_id=? ORDER BY r.created_at LIMIT 1",
      ).bind(identity.id, identity.owner_user_id).first();
      if (result)
        await env.DB.prepare(
          "UPDATE runs SET status='PROVISIONING',updated_at=? WHERE id=? AND status='QUEUED'",
        )
          .bind(now(), result.id)
          .run();
      if (!result) return json({ run: null });
      return json({
        run: {
          id: result.id,
          project_id: result.project_id,
          requested_by: result.requested_by,
          mode: result.mode,
          status: "PROVISIONING",
          objective: JSON.parse(result.objective_json),
          limits: JSON.parse(result.limits_json),
          created_at: result.created_at,
          updated_at: now(),
        },
      });
    }
    const runnerRunStatus = url.pathname.match(
      /^\/api\/internal\/runner\/runs\/([^/]+)\/status$/,
    );
    if (runnerRunStatus && method === "GET") {
      const identity = await runnerIdentity(request, env);
      if (!identity) return json({ error: "unauthorized" }, 401);
      const run = await store.getRun(runnerRunStatus[1]);
      if (!run) return json({ error: "not_found" }, 404);
      if (env.DB) {
        const assigned = await env.DB.prepare(
          "SELECT 1 FROM projects WHERE id=? AND runner_id=? AND owner_user_id=?",
        )
          .bind(run.project_id, identity.id, identity.owner_user_id)
          .first();
        if (!assigned) return json({ error: "runner_not_assigned" }, 403);
      }
      return json({ run_id: run.id, status: run.status });
    }
    if (
      url.pathname.startsWith("/api/internal/runner/events") &&
      method === "POST"
    ) {
      const identity = await runnerIdentity(request, env);
      if (!identity)
        return json({ error: "unauthorized" }, 401);
      const event = (await body(request)) as unknown as EventEnvelope;
      validateEvent(event);
      const run = await store.getRun(event.run_id);
      if (
        !run ||
        ["COMPLETE", "FAILED", "CANCELLED", "INCONCLUSIVE"].includes(run.status)
      )
        return json({ error: "invalid_run" }, 409);
      if (env.DB) {
        const assigned = await env.DB.prepare(
          "SELECT 1 FROM projects WHERE id=? AND runner_id=? AND owner_user_id=?",
        ).bind(run.project_id, identity.id, identity.owner_user_id).first();
        if (!assigned) return json({ error: "runner_not_assigned" }, 403);
      }
      const persistedEvent = compactPersistedEvent(event);
      const shouldPersist = await assertEventState(store, persistedEvent);
      if (!shouldPersist) return json({ accepted: true, duplicate: true });
      await store.appendEvent(persistedEvent);
      await persistReportEvent(store, event, env);
      try {
        await applyEventState(store, event, env);
      } catch (error) {
        return json(
          {
            error:
              error instanceof Error ? error.message : "invalid_transition",
          },
          409,
        );
      }
      return json({ accepted: true });
    }
    return json({ error: "not_found" }, 404);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : "invalid_request" },
      400,
    );
  }
}
