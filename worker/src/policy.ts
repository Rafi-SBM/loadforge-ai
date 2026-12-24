import type { ObjectiveSpec, RunLimits } from "./contracts";
export const demoLimits: RunLimits = {
  max_run_seconds: 480,
  max_experiments: 4,
  max_llm_calls: 8,
  max_experiment_seconds: 30,
  max_rps: 300,
  max_vus: 100,
};
export const authenticatedLimits: RunLimits = {
  max_run_seconds: 900,
  max_experiments: 6,
  max_llm_calls: 12,
  max_experiment_seconds: 30,
  max_rps: 1000,
  max_vus: 100,
};
export const eventTypes = new Set([
  "RUN_STARTED",
  "PREFLIGHT_COMPLETED",
  "BASELINE",
  "EXPERIMENT_COMPLETED",
  "HYPOTHESIS_VALIDATED",
  "REPORT_READY",
  "RUN_FINISHED",
  "RUN_FAILED",
  "RUN_CANCELLED",
]);
export function validateObjective(
  objective: ObjectiveSpec,
  limits = demoLimits,
) {
  if (!objective.scenario_id || objective.scenario_id.length > 64)
    throw new Error("scenario_id is required");
  if (!Number.isFinite(objective.p95_ms) || objective.p95_ms <= 0 || objective.p95_ms > 60000)
    throw new Error("p95_ms is outside policy");
  if (!Number.isFinite(objective.max_error_rate) || objective.max_error_rate < 0 || objective.max_error_rate > 1)
    throw new Error("max_error_rate is outside policy");
  if (!Number.isFinite(objective.max_rps) || objective.max_rps <= 0 || objective.max_rps > limits.max_rps)
    throw new Error(`max_rps must be between 1 and ${limits.max_rps}`);
  return objective;
}
export function validateEvent(event: {
  run_id?: string;
  seq?: number;
  type?: string;
  payload?: unknown;
}) {
  if (
    !event.run_id ||
    typeof event.seq !== "number" ||
    !Number.isInteger(event.seq) ||
    event.seq < 1 ||
    !event.type ||
    !eventTypes.has(event.type) ||
    !event.payload ||
    typeof event.payload !== "object" ||
    Array.isArray(event.payload)
  )
    throw new Error("invalid event envelope");
  if (JSON.stringify(event).length > 64000)
    throw new Error("event exceeds 64 KiB");
  const payload=event.payload as Record<string,unknown>;
  const required=(key:string)=>typeof payload[key] === "string" && String(payload[key]).length > 0;
  const objectField=(key:string)=>Boolean(payload[key] && typeof payload[key] === "object" && !Array.isArray(payload[key]));
  const arrayField=(key:string)=>Array.isArray(payload[key]);
  if (event.type === "RUN_STARTED" && !required("mode"))
    throw new Error("started event is missing mode");
  if (event.type === "PREFLIGHT_COMPLETED" &&
      (typeof payload.passed !== "boolean" || !arrayField("checks") || !arrayField("capabilities")))
    throw new Error("preflight event has invalid result shape");
  if (event.type === "BASELINE" && !required("status"))
    throw new Error("baseline event is missing status");
  if (event.type === "EXPERIMENT_COMPLETED" && !required("experiment_id") && !payload.summary)
    throw new Error("experiment event is missing a summary");
  if (event.type === "EXPERIMENT_COMPLETED" && payload.summary && !objectField("summary"))
    throw new Error("experiment summary must be an object");
  if (event.type === "HYPOTHESIS_VALIDATED" && (!required("category") || !required("status") || !Array.isArray(payload.evidence_ids)))
    throw new Error("hypothesis event is missing validated fields");
  if (event.type === "HYPOTHESIS_VALIDATED" && typeof payload.confidence !== "number")
    throw new Error("hypothesis event is missing confidence");
  if (event.type === "REPORT_READY" && !required("markdown"))
    throw new Error("report event is missing markdown");
  if (event.type === "RUN_FINISHED" && !["COMPLETE","INCONCLUSIVE","FAILED"].includes(String(payload.status)))
    throw new Error("finished event has invalid status");
  if (event.type === "RUN_FAILED" && (!required("code") || !required("message")))
    throw new Error("failed event is missing code or message");
  if (event.type === "RUN_CANCELLED" && !required("reason"))
    throw new Error("cancelled event is missing reason");
}
