import { route } from "./api";
import { Store } from "./store";
export type Env = {
  DB?: any;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  VERSION?: string;
  LAST_DEPLOYMENT_COMMIT?: string;
  LAST_SMOKE_AT?: string;
  SYSTEM_SMOKE_TOKEN?: string;
  MODEL_PROVIDER_STATUS?: string;
  MAX_GLOBAL_DEMO_RUNS?: string;
  MAX_DAILY_DEMO_RUNS?: string;
  MAX_USER_DAILY_RUNS?: string;
  DEMO_REPOSITORY?: string;
  DEMO_REPOSITORY_ID?: string;
  DEMO_WORKFLOW?: string;
  DEMO_GITHUB_TOKEN?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  ACCESS_MODE?: string;
  DEMO_MODE?: string;
  ADMIN_GITHUB_USER_IDS?: string;
  DEMO_COOLDOWN_MINUTES?: string;
  TURNSTILE_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  SESSION_HMAC_SECRET?: string;
  GITHUB_APP_SLUG?: string;
  DEMO_EVENT_RETENTION_DAYS?: string;
  AUTH_SESSION_RETENTION_DAYS?: string;
};
const store = new Store();
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") && env.ASSETS)
      return env.ASSETS.fetch(request);
    return route(request, env, env.DB ? new Store(env.DB) : store);
  },
  async scheduled(_controller: any, env: Env) {
    if (!env.DB) return;
    const demoDays = Math.max(1, Number(env.DEMO_EVENT_RETENTION_DAYS || 7));
    const sessionDays = Math.max(
      1,
      Number(env.AUTH_SESSION_RETENTION_DAYS || 90),
    );
    const demoCutoff = new Date(Date.now() - demoDays * 86400000).toISOString();
    const now = new Date().toISOString();
    const sessionCutoff = new Date(
      Date.now() - sessionDays * 86400000,
    ).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM run_events WHERE created_at<? AND run_id IN (SELECT id FROM runs WHERE project_id='demo')",
      ).bind(demoCutoff),
      env.DB.prepare(
        "DELETE FROM reports WHERE created_at<? AND run_id IN (SELECT id FROM runs WHERE project_id='demo')",
      ).bind(demoCutoff),
      env.DB.prepare(
        "DELETE FROM experiments WHERE run_id IN (SELECT id FROM runs WHERE project_id='demo' AND updated_at<? AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED'))",
      ).bind(demoCutoff),
      env.DB.prepare(
        "DELETE FROM hypotheses WHERE run_id IN (SELECT id FROM runs WHERE project_id='demo' AND updated_at<? AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED'))",
      ).bind(demoCutoff),
      env.DB.prepare(
        "DELETE FROM runs WHERE updated_at<? AND project_id='demo' AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED')",
      ).bind(demoCutoff),
      env.DB.prepare(
        "DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE project_id!='demo' AND updated_at<? AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED'))",
      ).bind(sessionCutoff),
      env.DB.prepare(
        "DELETE FROM experiments WHERE run_id IN (SELECT id FROM runs WHERE project_id!='demo' AND updated_at<? AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED'))",
      ).bind(sessionCutoff),
      env.DB.prepare(
        "DELETE FROM hypotheses WHERE run_id IN (SELECT id FROM runs WHERE project_id!='demo' AND updated_at<? AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED'))",
      ).bind(sessionCutoff),
      env.DB.prepare(
        "DELETE FROM reports WHERE run_id IN (SELECT id FROM runs WHERE project_id!='demo' AND updated_at<? AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED'))",
      ).bind(sessionCutoff),
      env.DB.prepare(
        "DELETE FROM runs WHERE updated_at<? AND project_id!='demo' AND status IN ('COMPLETE','INCONCLUSIVE','FAILED','CANCELLED')",
      ).bind(sessionCutoff),
      env.DB.prepare("DELETE FROM demo_limits WHERE expires_at<?").bind(now),
      // Sessions are security credentials: delete them at expiry rather than
      // retaining them for the longer authenticated-run retention window.
      env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM github_callback_tokens WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM device_codes WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM system_smokes WHERE created_at<?").bind(
        sessionCutoff,
      ),
    ]);
  },
};
