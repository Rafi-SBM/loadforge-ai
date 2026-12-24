"use client";

import { useEffect, useState } from "react";
import Script from "next/script";
import { useRouter } from "next/navigation";
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  CircleDashed,
  Database,
  Gauge,
  GitBranch,
  LockKeyhole,
  Play,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Waves,
  Zap,
} from "lucide-react";

type RunStatus = "COMPLETE" | "RUNNING" | "FAILED" | "CANCELLED" | "INCONCLUSIVE";

declare global {
  interface Window {
    turnstile?: {
      render: (
        element: string,
        options: { sitekey: string; callback: (token: string) => void },
      ) => unknown;
      remove?: (widget: unknown) => void;
    };
  }
}

type LiveEvent = {
  seq: number;
  type: string;
  timestamp: string;
  payload?: Record<string, unknown>;
};

type SystemCapacity = {
  active_demo_runs?: number;
  max_demo_runs?: number;
  demo_runner?: string;
  demo_mode?: string;
};

const SCENARIO_PRESETS: Record<
  string,
  {
    name: string;
    boundary: string;
    lastP95: string;
    confidence: string;
    evidenceCount: string;
    primaryHypothesis: string;
    primaryScore: string;
    primaryBody: string;
    secondaryHypothesis: string;
    secondaryScore: string;
    secondaryBody: string;
    chips: string[];
    pathData: string;
    curvePoints: [number, number][];
    chartNote: string;
  }
> = {
  db_pool: {
    name: "DB Pool Saturation",
    boundary: "195–220",
    lastP95: "352",
    confidence: "86",
    evidenceCount: "24",
    primaryHypothesis: "Database connection saturation",
    primaryScore: "86% supported",
    primaryBody:
      "Connection pool usage hit the configured limit as p95 rose. API CPU remained below saturation and Redis latency stayed stable.",
    secondaryHypothesis: "Downstream payment latency",
    secondaryScore: "18% possible",
    secondaryBody:
      "Not supported; downstream proxy response latency remained fast and uniform during failure bracket.",
    chips: ["E014 · DB connections at max", "E018 · wait_ms_p95 elevated", "E021 · API CPU < 50%"],
    pathData: "M0,193 L88,185 L176,170 L264,145 L352,87 L440,53 L528,20 L620,4",
    curvePoints: [
      [352, 87],
      [440, 53],
    ],
    chartNote: "Boundary found between 195–230 RPS",
  },
  payment_latency: {
    name: "Payment Proxy Latency",
    boundary: "160–185",
    lastP95: "378",
    confidence: "84",
    evidenceCount: "22",
    primaryHypothesis: "Downstream payment latency",
    primaryScore: "84% supported",
    primaryBody:
      "Toxiproxy payment service injected latency directly proportional to request duration. Local container CPU and memory remained low.",
    secondaryHypothesis: "Database connection saturation",
    secondaryScore: "12% inconclusive",
    secondaryBody:
      "PostgreSQL connection count remained below 20/50 throughout the run.",
    chips: ["E012 · Toxiproxy payment latency", "E015 · API CPU stable", "E019 · DB wait normal"],
    pathData: "M0,190 L88,180 L176,155 L264,110 L352,60 L440,30 L528,12 L620,2",
    curvePoints: [
      [264, 110],
      [352, 60],
    ],
    chartNote: "Boundary found between 160–185 RPS",
  },
  cpu: {
    name: "CPU Saturation",
    boundary: "140–165",
    lastP95: "389",
    confidence: "88",
    evidenceCount: "26",
    primaryHypothesis: "CPU saturation",
    primaryScore: "88% supported",
    primaryBody:
      "API container CPU reached 95%+ utilization while database and downstream caches reported normal latency.",
    secondaryHypothesis: "Memory pressure",
    secondaryScore: "15% possible",
    secondaryBody:
      "Memory usage stayed well within container limit with zero OOM events.",
    chips: ["E008 · API CPU > 95%", "E011 · DB queries fast", "E016 · Redis latency 2ms"],
    pathData: "M0,188 L88,172 L176,135 L264,80 L352,40 L440,18 L528,8 L620,2",
    curvePoints: [
      [176, 135],
      [264, 80],
    ],
    chartNote: "Boundary found between 140–165 RPS",
  },
  redis_down: {
    name: "Redis Cache Failure",
    boundary: "120–150",
    lastP95: "394",
    confidence: "82",
    evidenceCount: "20",
    primaryHypothesis: "Cache degradation",
    primaryScore: "82% supported",
    primaryBody:
      "Cache misses and timeout spikes observed; checkout endpoint experienced cache-fallback latency surge.",
    secondaryHypothesis: "Database query bottleneck",
    secondaryScore: "25% possible",
    secondaryBody:
      "Elevated DB queries occurred as a secondary consequence of cache unavailability.",
    chips: ["E006 · Redis timeout error", "E010 · Cache miss rate 85%", "E014 · Fallback latency"],
    pathData: "M0,185 L88,165 L176,115 L264,65 L352,28 L440,12 L528,5 L620,1",
    curvePoints: [
      [176, 115],
      [264, 65],
    ],
    chartNote: "Boundary found between 120–150 RPS",
  },
  healthy: {
    name: "Healthy Baseline",
    boundary: "280–300+",
    lastP95: "198",
    confidence: "95",
    evidenceCount: "18",
    primaryHypothesis: "Unknown / No bottleneck detected",
    primaryScore: "100% accurate",
    primaryBody:
      "Service cleanly satisfied p95 < 400ms SLA across all load steps up to maximum configured ceiling. No fault invented.",
    secondaryHypothesis: "CPU saturation",
    secondaryScore: "0% not present",
    secondaryBody: "All telemetry metrics remained in normal operational parameters.",
    chips: ["E003 · p95 latency 198ms", "E007 · 0% error rate", "E012 · Resources nominal"],
    pathData: "M0,198 L88,194 L176,188 L264,180 L352,170 L440,158 L528,142 L620,125",
    curvePoints: [
      [440, 158],
      [528, 142],
    ],
    chartNote: "SLA passed cleanly through max load (300 RPS)",
  },
};

const DEFAULT_TIMELINE = [
  ["09:41:08", "PREFLIGHT", "Compose, health, k6 and telemetry are ready.", "ok"],
  ["09:41:34", "BASELINE", "10 RPS · p95 102 ms · PASS", "ok"],
  ["09:42:06", "BOUNDARY", "160 RPS · p95 268 ms · PASS", "ok"],
  ["09:42:29", "BOUNDARY", "300 RPS · p95 1,250 ms · FAIL", "warn"],
  ["09:42:47", "DIAGNOSING", "Evidence packet built · 4 sources", "active"],
] as const;

const eventDescription = (event: LiveEvent) => {
  const payload = event.payload || {};
  if (typeof payload.error === "string") return payload.error;
  if (typeof payload.status === "string") return payload.status;
  if (payload.summary && typeof payload.summary === "object") {
    const summary = payload.summary as Record<string, unknown>;
    return `${String(summary.target_rps || "")} RPS · p95 ${String(summary.p95_ms || "")} ms · ${summary.sla_pass ? "PASS" : "FAIL"}`;
  }
  return "Persisted execution-plane event";
};

export default function HomePage() {
  const router = useRouter();
  const [status, setStatus] = useState<RunStatus>("COMPLETE");
  const [active, setActive] = useState("Overview");
  const [selectedScenario, setSelectedScenario] = useState("db_pool");
  const [runId, setRunId] = useState("run_01J8…K4M");
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const [objectiveText, setObjectiveText] = useState("Find maximum sustainable checkout throughput");
  const [composerScenario, setComposerScenario] = useState("checkout");
  const [maxRps, setMaxRps] = useState(300);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReady, setTurnstileReady] = useState(false);
  const [systemCapacity, setSystemCapacity] = useState<SystemCapacity | null>(null);

  const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";
  const controlUrl = process.env.NEXT_PUBLIC_CONTROL_URL || "";

  const demoCapacityAvailable =
    !systemCapacity ||
    (systemCapacity.active_demo_runs ?? 0) < (systemCapacity.max_demo_runs ?? 1);
  const demoRunnerAvailable = !systemCapacity || systemCapacity.demo_runner === "CONFIGURED";
  const demoModeEnabled = !systemCapacity || systemCapacity.demo_mode !== "DISABLED";
  const demoAvailable = demoCapacityAvailable && demoRunnerAvailable && demoModeEnabled;

  const currentPreset = SCENARIO_PRESETS[selectedScenario] || SCENARIO_PRESETS.db_pool;

  useEffect(() => {
    if (!composerOpen || !turnstileSiteKey || !turnstileReady || !window.turnstile) return;
    const widget = window.turnstile.render("turnstile-widget", {
      sitekey: turnstileSiteKey,
      callback: setTurnstileToken,
    });
    return () => {
      if (window.turnstile?.remove) window.turnstile.remove(widget);
    };
  }, [composerOpen, turnstileReady, turnstileSiteKey]);

  useEffect(() => {
    fetch(`${controlUrl}/api/system`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data) setSystemCapacity(data as SystemCapacity);
      })
      .catch(() => {});
  }, [controlUrl]);

  const openComposer = () => {
    if (!demoAvailable) return;
    setTurnstileToken("");
    setComposerOpen(true);
  };

  const start = async () => {
    if (!demoAvailable) return;
    setComposerOpen(false);
    setStatus("RUNNING");
    setLiveEvents([]);
    try {
      const response = await fetch(`${controlUrl}/api/demo/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scenario_id: composerScenario,
          notes: objectiveText,
          p95_ms: 400,
          max_error_rate: 0.01,
          max_rps: maxRps,
          turnstile_token: turnstileToken || undefined,
        }),
      });
      if (response.ok) {
        const run = await response.json();
        setRunId(run.id);
        if (Array.isArray(run.events)) setLiveEvents(run.events);
        for (let attempt = 0; attempt < 120; attempt++) {
          await new Promise((resolve) => window.setTimeout(resolve, 2500));
          const statusResponse = await fetch(
            `${controlUrl}/api/runs/${encodeURIComponent(run.id)}`,
          );
          if (!statusResponse.ok) break;
          const current = await statusResponse.json();
          const eventsResponse = await fetch(
            `${controlUrl}/api/runs/${encodeURIComponent(run.id)}/events`,
          );
          if (eventsResponse.ok) {
            const eventData = await eventsResponse.json();
            if (Array.isArray(eventData.events)) setLiveEvents(eventData.events);
          }
          if (
            ["COMPLETE", "FAILED", "CANCELLED", "INCONCLUSIVE"].includes(
              current.run?.status,
            )
          ) {
            setStatus(current.run.status as RunStatus);
            break;
          }
        }
      } else {
        setStatus("FAILED");
      }
    } catch {
      setStatus("FAILED");
    }
  };

  const cancelRun = async () => {
    if (status !== "RUNNING" || runId.includes("…")) return;
    try {
      const response = await fetch(
        `${controlUrl}/api/runs/${encodeURIComponent(runId)}/cancel`,
        { method: "POST" },
      );
      if (response.ok) setStatus("CANCELLED");
    } catch {
      // Keep report link available
    }
  };

  return (
    <div className="app-shell">
      {turnstileSiteKey && (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js"
          strategy="afterInteractive"
          onReady={() => setTurnstileReady(true)}
        />
      )}

      {/* SVG Gradient Definition */}
      <svg style={{ position: "absolute", width: 0, height: 0 }} aria-hidden="true">
        <defs>
          <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e88052" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#e88052" stopOpacity="0.0" />
          </linearGradient>
        </defs>
      </svg>

      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Waves size={18} />
          </div>
          <span>loadforge</span>
          <small>AI</small>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <div className="workspace">
          <div className="workspace-avatar">LF</div>
          <div>
            <strong>Reliability lab</strong>
            <span>Autonomous engine</span>
          </div>
          <span className="chevron">⌄</span>
        </div>
        <nav>
          {[
            ["Overview", Activity],
            ["Projects", Terminal],
            ["Runners", GitBranch],
            ["Evaluation", BarChart3],
          ].map(([item, I], i) => {
            const Icon = I as typeof Activity;
            return (
              <button
                key={item as string}
                className={active === item ? "nav-item selected" : "nav-item"}
                onClick={() => {
                  setActive(item as string);
                  if (item === "Projects") router.push("/projects");
                  if (item === "Runners") router.push("/runners");
                  if (item === "Evaluation") router.push("/evaluation");
                }}
              >
                <Icon size={17} />
                <span>{item as string}</span>
                {i === 0 && <b>live</b>}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <button className="nav-item" onClick={() => router.push("/system")}>
            <ShieldCheck size={17} />
            <span>System status</span>
            <i className="status-dot" />
          </button>
          <button className="nav-item" onClick={() => router.push("/login")}>
            <LockKeyhole size={17} />
            <span>BYOK & Auth</span>
          </button>
          <div className="profile">
            <div className="profile-avatar">AR</div>
            <div>
              <strong>Alex Rivera</strong>
              <span>Lead SRE</span>
            </div>
            <span className="more">···</span>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="crumb">
            Workspace <span>/</span> {active}
          </div>
          <div className="top-actions">
            <span className="live-pill">
              <i /> Deterministic Lab
            </span>
            <button
              className="icon-button"
              aria-label="System status"
              onClick={() => router.push("/system")}
            >
              ?
            </button>
            <button
              className="avatar-button"
              aria-label="Open account"
              onClick={() => router.push("/login")}
            >
              AR
            </button>
          </div>
        </header>

        <section className="content">
          <div className="eyebrow">
            <span className="eyebrow-line" /> RELIABILITY PLATFORM{" "}
            <span className="eyebrow-line" />
          </div>

          <div className="hero-row">
            <div>
              <h1>
                Reliability, <em>measured.</em>
              </h1>
              <p className="lede">
                Turn a high-level SLA objective into evidence. LoadForge probes
                the boundary with adaptive k6 tests, identifies the bottleneck with
                typed hypotheses, and verifies with follow-up experiments.
              </p>
            </div>
            <button
              className="primary-button"
              onClick={openComposer}
              disabled={!demoAvailable}
            >
              <Play size={16} fill="currentColor" /> Run investigation{" "}
              <ArrowUpRight size={15} />
            </button>
          </div>

          {/* Interactive Benchmark Scenario Switcher */}
          <div className="scenario-selector-bar" role="tablist" aria-label="Scenario selector">
            <span className="label" style={{ paddingRight: 6 }}>
              SCENARIO:
            </span>
            {Object.entries(SCENARIO_PRESETS).map(([key, item]) => (
              <button
                key={key}
                role="tab"
                aria-selected={selectedScenario === key}
                className={`scenario-tab ${selectedScenario === key ? "active" : ""}`}
                onClick={() => setSelectedScenario(key)}
              >
                {item.name}
              </button>
            ))}
          </div>

          <div className="metric-grid">
            <Metric
              label="SLA boundary"
              value={currentPreset.boundary}
              unit="RPS"
              note="lab-relative estimate"
              accent="orange"
            />
            <Metric
              label="Last p95"
              value={currentPreset.lastP95}
              unit="ms"
              note="threshold: 400 ms"
              accent="blue"
            />
            <Metric
              label="Confidence"
              value={currentPreset.confidence}
              unit="%"
              note="validated with evidence"
              accent="green"
            />
            <Metric
              label="Evidence"
              value={currentPreset.evidenceCount}
              unit="signals"
              note="multi-source packet"
              accent="purple"
            />
          </div>

          <div className="section-heading">
            <div>
              <span className="section-kicker">ACTIVE INVESTIGATION</span>
              <h2>DemoShop / {currentPreset.name}</h2>
            </div>
            <div className="run-meta">
              <span
                className={
                  status === "COMPLETE"
                    ? "status-badge complete"
                    : status === "RUNNING"
                      ? "status-badge running"
                      : "status-badge warning"
                }
              >
                {status === "COMPLETE" ? (
                  <CheckCircle2 size={14} />
                ) : (
                  <CircleDashed size={14} />
                )}{" "}
                {status === "COMPLETE" ? "Complete" : status === "RUNNING" ? "Running" : status}
              </span>
              <a className="run-link" href={`/report?run_id=${encodeURIComponent(runId)}`}>
                {runId}
              </a>
              <span>Today, 09:41 UTC</span>
              {status === "RUNNING" && !runId.includes("…") && (
                <button
                  className="text-button cancel-button"
                  onClick={() => void cancelRun()}
                  aria-label="Cancel active investigation"
                >
                  Cancel run
                </button>
              )}
            </div>
          </div>

          <div className="investigation-grid">
            <div className="panel boundary-panel">
              <div className="panel-head">
                <div>
                  <span className="label">SLA BOUNDARY DISCOVERY</span>
                  <h3>Throughput vs Latency (p95)</h3>
                </div>
                <span className="tiny-tag">SLA &lt; 400 ms</span>
              </div>
              <div className="chart">
                <div className="chart-y">
                  <span>400</span>
                  <span>300</span>
                  <span>200</span>
                  <span>100</span>
                  <span>0 ms</span>
                </div>
                <div className="chart-area">
                  <div className="gridline g1" />
                  <div className="gridline g2" />
                  <div className="gridline g3" />
                  <div className="gridline g4" />
                  <div className="sla-line">
                    <span>400 ms SLA threshold</span>
                  </div>
                  <svg
                    viewBox="0 0 620 220"
                    preserveAspectRatio="none"
                    className="line-chart"
                  >
                    <path
                      className="area"
                      d={`${currentPreset.pathData} L620,220 L0,220Z`}
                    />
                    <path
                      className="chart-line"
                      d={currentPreset.pathData}
                    />
                    {currentPreset.curvePoints.map(([cx, cy], i) => (
                      <circle key={i} cx={cx} cy={cy} r="5" />
                    ))}
                  </svg>
                  <div className="chart-x">
                    <span>10</span>
                    <span>40</span>
                    <span>80</span>
                    <span>160</span>
                    <span>200</span>
                    <span>240</span>
                    <span>280</span>
                    <span>300 RPS</span>
                  </div>
                </div>
              </div>
              <div className="chart-foot">
                <span>
                  <i className="legend-dot" /> p95 latency curve
                </span>
                <span>
                  <i className="legend-line" /> SLA ceiling
                </span>
                <strong>{currentPreset.chartNote}</strong>
              </div>
            </div>

            <div className="panel timeline-panel">
              <div className="panel-head">
                <div>
                  <span className="label">LIVE TIMELINE</span>
                  <h3>Evidence sequence</h3>
                </div>
                <span className="live-tag">
                  <i /> MEASURED
                </span>
              </div>
              <div className="timeline">
                {liveEvents.length
                  ? liveEvents.map((event) => {
                      const failed = event.type === "RUN_FAILED";
                      const terminal = ["RUN_FINISHED", "RUN_CANCELLED"].includes(
                        event.type,
                      );
                      const title = event.type.replaceAll("_", " ");
                      return (
                        <div
                          className="timeline-row"
                          key={`${event.seq}-${event.type}`}
                        >
                          <span className="time">
                            {new Date(event.timestamp).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                              hour12: false,
                            })}
                          </span>
                          <span
                            className={
                              "timeline-node " +
                              (failed ? "warn" : terminal ? "ok" : "active")
                            }
                          >
                            {failed ? (
                              <span>!</span>
                            ) : terminal ? (
                              <CheckCircle2 size={12} />
                            ) : (
                              <span className="pulse" />
                            )}
                          </span>
                          <div>
                            <strong>{title}</strong>
                            <p>{eventDescription(event)}</p>
                          </div>
                        </div>
                      );
                    })
                  : DEFAULT_TIMELINE.map(([time, title, desc, kind]) => (
                      <div className="timeline-row" key={time}>
                        <span className="time">{time}</span>
                        <span className={"timeline-node " + kind}>
                          {kind === "ok" ? (
                            <CheckCircle2 size={12} />
                          ) : kind === "warn" ? (
                            <span>!</span>
                          ) : (
                            <span className="pulse" />
                          )}
                        </span>
                        <div>
                          <strong>{title}</strong>
                          <p>{desc}</p>
                        </div>
                      </div>
                    ))}
              </div>
              <a
                className="text-button"
                href={`/report?run_id=${encodeURIComponent(runId)}`}
              >
                View full report <ArrowUpRight size={14} />
              </a>
            </div>
          </div>

          <div className="bottom-grid">
            <div className="panel hypothesis-panel">
              <div className="panel-head">
                <div>
                  <span className="label">EVIDENCE-BACKED DIAGNOSIS</span>
                  <h3>Hypothesis validation</h3>
                </div>
                <Sparkles className="sparkle" size={19} />
              </div>
              <Hypothesis
                title={currentPreset.primaryHypothesis}
                score={currentPreset.primaryScore}
                body={currentPreset.primaryBody}
                chips={currentPreset.chips}
                primary
              />
              <Hypothesis
                title={currentPreset.secondaryHypothesis}
                score={currentPreset.secondaryScore}
                body={currentPreset.secondaryBody}
              />
            </div>

            <div className="panel run-card">
              <span className="label">AUTONOMOUS RUNNER</span>
              <h3>Run Custom Scenario</h3>
              <p>
                Configure a typed scenario, set custom RPS/p95 limits, and watch the
                runner discover the exact sustainability boundary.
              </p>
              <button
                className="secondary-button"
                onClick={openComposer}
                disabled={!demoAvailable}
              >
                <Gauge size={15} /> Configure &amp; Launch{" "}
                <ArrowUpRight size={14} />
              </button>
              <div className="safe-note">
                <ShieldCheck size={14} /> Fixed target · Fail-closed limits · Zero
                paid compute
              </div>
            </div>
          </div>

          {/* New Investigation Modal */}
          {composerOpen && (
            <div
              className="composer-backdrop"
              role="presentation"
              onClick={() => setComposerOpen(false)}
            >
              <form
                className="composer panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="investigation-title"
                onSubmit={(event) => {
                  event.preventDefault();
                  void start();
                }}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="panel-head">
                  <div>
                    <span className="label">AUTONOMOUS RUN</span>
                    <h3 id="investigation-title">Configure Investigation</h3>
                  </div>
                  <button
                    type="button"
                    className="close-button"
                    aria-label="Close investigation form"
                    onClick={() => setComposerOpen(false)}
                  >
                    ×
                  </button>
                </div>

                <label htmlFor="scenario-select">
                  Target Scenario
                  <select
                    id="scenario-select"
                    value={composerScenario}
                    onChange={(e) => setComposerScenario(e.target.value)}
                  >
                    <option value="checkout">DemoShop / checkout (Mystery default)</option>
                    <option value="db_pool">db_pool (DB Connection Saturation)</option>
                    <option value="payment_latency">payment_latency (Downstream Latency)</option>
                    <option value="cpu">cpu (CPU Saturation)</option>
                    <option value="redis_down">redis_down (Cache Degradation)</option>
                    <option value="retry_storm">retry_storm (Retry Storm)</option>
                    <option value="rate_limit">rate_limit (429 Rate Limiting)</option>
                    <option value="healthy">healthy (Healthy Baseline)</option>
                  </select>
                </label>

                <label htmlFor="objective">
                  Reliability Objective
                  <textarea
                    id="objective"
                    value={objectiveText}
                    onChange={(event) => setObjectiveText(event.target.value)}
                    maxLength={1000}
                  />
                </label>

                <div className="composer-fields">
                  <label htmlFor="p95">
                    p95 Latency Target
                    <input
                      id="p95"
                      type="number"
                      defaultValue={400}
                      min={1}
                      max={60000}
                    />
                  </label>
                  <label htmlFor="rps">
                    Maximum Target RPS
                    <input
                      id="rps"
                      type="number"
                      value={maxRps}
                      onChange={(event) =>
                        setMaxRps(
                          Math.min(300, Math.max(1, Number(event.target.value))),
                        )
                      }
                      min={1}
                      max={300}
                    />
                  </label>
                </div>

                <div className="safe-note">
                  <ShieldCheck size={14} /> Demo targets isolated DemoShop · Hard
                  RPS cap: 300
                </div>

                {!demoAvailable && (
                  <div className="safe-note" style={{ color: "#e88052" }}>
                    The public demo runner is unavailable or at capacity. Check System
                    status before retrying.
                  </div>
                )}

                {turnstileSiteKey && (
                  <div id="turnstile-widget" aria-label="Bot protection" />
                )}

                <button
                  className="primary-button"
                  type="submit"
                  disabled={
                    !demoAvailable ||
                    Boolean(turnstileSiteKey && !turnstileToken)
                  }
                >
                  <Play size={15} fill="currentColor" />{" "}
                  {!demoAvailable
                    ? "Demo unavailable"
                    : turnstileSiteKey && !turnstileToken
                      ? "Complete verification"
                      : "Start bounded investigation"}
                </button>
              </form>
            </div>
          )}

          <footer>
            <span>LoadForge AI · Autonomous Reliability Experimentation</span>
            <span>
              v1.0.0 ·{" "}
              <a href="/evaluation">
                Evaluation Benchmark
              </a>
              {" · "}
              <a href="/system">
                System Status
              </a>
            </span>
          </footer>
        </section>
      </main>
    </div>
  );
}

function Metric({
  label,
  value,
  unit,
  note,
  accent,
}: {
  label: string;
  value: string;
  unit: string;
  note: string;
  accent: string;
}) {
  return (
    <div className={"metric " + accent}>
      <span className="label">{label}</span>
      <div className="metric-value">
        {value}
        <small>{unit}</small>
      </div>
      <span className="metric-note">
        <i /> {note}
      </span>
    </div>
  );
}

function Hypothesis({
  title,
  score,
  body,
  chips,
  primary = false,
}: {
  title: string;
  score: string;
  body: string;
  chips?: string[];
  primary?: boolean;
}) {
  return (
    <div className={"hypothesis " + (primary ? "" : "secondary")}>
      <div className={"hypothesis-icon " + (primary ? "" : "muted")}>
        {primary ? "↗" : "?"}
      </div>
      <div>
        <div className="hypothesis-title">
          <strong>{title}</strong>
          <span className={primary ? "" : "muted-text"}>{score}</span>
        </div>
        <p>{body}</p>
        {chips && chips.length > 0 && (
          <div className="evidence-chips">
            {chips.map((chip, idx) => (
              <span key={idx}>{chip}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
