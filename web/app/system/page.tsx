"use client";
import { useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Database,
  GitBranch,
  Server,
  ShieldCheck,
} from "lucide-react";
import { controlApiUrl } from "../lib/api";
type SystemStatus = {
  control_plane?: string;
  d1_schema?: string;
  demo_runner?: string;
  demo_mode?: string;
  active_demo_runs?: number;
  max_demo_runs?: number;
  model_provider?: string;
  deployment_commit?: string;
  last_smoke_at?: string | null;
  last_smoke_status?: string;
  last_smoke_commit?: string;
  queued?: number;
  active?: number;
};
export default function SystemPage() {
  const [status, setStatus] = useState<SystemStatus>({});
  useEffect(() => {
    fetch(controlApiUrl("/api/system"))
      .then((response) => (response.ok ? response.json() : {}))
      .then(setStatus)
      .catch(() => {});
  }, []);
  return (
    <main className="standalone-page">
      <div className="standalone-top">
        <a href="/">← Back to dashboard</a>
        <span className="live-pill">
          <i /> Read-only system status
        </span>
      </div>
      <div className="eyebrow">
        <span className="eyebrow-line" /> OPERATIONS{" "}
        <span className="eyebrow-line" />
      </div>
      <h1>
        System <em>status.</em>
      </h1>
      <p className="lede">
        A public, read-only view of the LoadForge control plane and recruiter
        demo readiness.
      </p>
      <div className="system-grid">
        <Status
          icon={<Activity />}
          title="Control API"
          detail="Worker health endpoint"
          value={status.control_plane || "CHECKING"}
        />
        <Status
          icon={<Database />}
          title="D1 schema"
          detail="Migration state"
          value={status.d1_schema || "CHECKING"}
        />
        <Status
          icon={<GitBranch />}
          title="Demo runner"
          detail="GitHub Actions executor"
          value={status.demo_runner || "CHECKING"}
        />
        <Status
          icon={<ShieldCheck />}
          title="Public demo"
          detail="Operator execution switch"
          value={status.demo_mode || "CHECKING"}
        />
        <Status
          icon={<ShieldCheck />}
          title="Policy gate"
          detail="Fixed target · bounded load"
          value="ENFORCED"
        />
        <Status
          icon={<Server />}
          title="Model provider"
          detail="Owner-managed demo key"
          value={status.model_provider || "CHECKING"}
        />
        <Status
          icon={<CheckCircle2 />}
          title="Demo capacity"
          detail="Active reservations"
          value={`${status.active_demo_runs ?? 0} / ${status.max_demo_runs ?? 1}`}
        />
        <Status
          icon={<Activity />}
          title="Run queue"
          detail="Active / queued investigations"
          value={`${status.active ?? 0} / ${status.queued ?? 0}`}
        />
        <Status
          icon={<Server />}
          title="Deployment"
          detail="Current Worker commit"
          value={status.deployment_commit || "dev"}
        />
        <Status
          icon={<CheckCircle2 />}
          title="Last smoke"
          detail={status.last_smoke_commit || "Production smoke timestamp"}
          value={
            status.last_smoke_status ||
            (status.last_smoke_at ? "PASS" : "PENDING")
          }
        />
      </div>
      <div className="panel system-note">
        <span className="label">COST &amp; SAFETY</span>
        <h2>Fail closed at free-tier limits</h2>
        <p>
          LoadForge does not enable paid fallbacks, accept arbitrary public
          URLs, or persist application secrets and model keys in the control
          plane.
        </p>
      </div>
    </main>
  );
}
function Status({
  icon,
  title,
  detail,
  value,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  value: string;
}) {
  return (
    <div className="panel status-card">
      <div className="status-icon">{icon}</div>
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
      <span className="status-value">{value}</span>
    </div>
  );
}
