export type RunStatus = 'QUEUED'|'PROVISIONING'|'PREFLIGHT'|'BASELINE'|'BOUNDARY_DISCOVERY'|'DIAGNOSING'|'VALIDATING_HYPOTHESIS'|'REPORTING'|'CLEANUP'|'COMPLETE'|'INCONCLUSIVE'|'FAILED'|'CANCELLED';
export type ProjectType = 'demo'|'github_compose'|'local_runner'|'remote_verified';
export interface ObjectiveSpec { scenario_id:string; objective:'find_boundary'|'validate_sla'|'spike_resilience'; p95_ms:number; max_error_rate:number; max_rps:number; notes?:string; }
export interface RunLimits { max_run_seconds:number; max_experiments:number; max_llm_calls:number; max_experiment_seconds:number; max_rps:number; max_vus:number; }
export interface Project { id:string; owner_user_id:string; type:ProjectType; name:string; status:'PENDING'|'READY'|'DEGRADED'; repo?:{owner:string;name:string;id?:number;default_branch?:string;installation_id?:string}; runner_id?:string; }
export interface Run { id:string; project_id:string; requested_by?:string; mode:ProjectType; status:RunStatus; objective:ObjectiveSpec; limits:RunLimits; created_at:string; updated_at:string; }
export interface EventEnvelope { run_id:string; seq:number; type:string; timestamp:string; payload:Record<string,unknown>; }
export interface Report { run_id:string; summary:Record<string,unknown>; markdown:string; created_at:string; }
