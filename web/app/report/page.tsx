"use client";
import { useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2, FileText, ShieldCheck } from "lucide-react";
import { controlApiUrl } from "../lib/api";
type ReportState = {
  markdown?: string;
  summary?: Record<string, unknown>;
  error?: string;
};
type RunState = { status?: string };
export default function ReportPage() {
  const [report, setReport] = useState<ReportState>({});
  const [run, setRun] = useState<RunState>({});
  useEffect(() => {
    const runId = new URLSearchParams(window.location.search).get("run_id");
    const base = process.env.NEXT_PUBLIC_CONTROL_URL || "";
    let cancelled = false;
    if (!runId) { setReport({ error: "No run was selected." }); return () => { cancelled = true; }; }
    const load = async () => {
      for (let attempt = 0; attempt < 120 && !cancelled; attempt += 1) {
        try {
          const runResponse = await fetch(controlApiUrl(`/api/runs/${encodeURIComponent(runId)}`, base));
          let currentStatus: string | undefined;
          if (runResponse.ok) {
            const data = (await runResponse.json()) as { run?: RunState };
            currentStatus = data.run?.status;
            if (!cancelled) setRun(data.run || {});
          }
          const reportResponse = await fetch(controlApiUrl(`/api/runs/${encodeURIComponent(runId)}/report`, base));
          if (reportResponse.ok) {
            if (!cancelled) setReport((await reportResponse.json()) as ReportState);
            return;
          }
          if (["COMPLETE", "FAILED", "CANCELLED", "INCONCLUSIVE"].includes(currentStatus || "")) {
            if (!cancelled) setReport({ error: "The run finished without a persisted report." });
            return;
          }
        } catch {
          if (!cancelled) setReport({ error: "The control plane is unavailable." });
        }
        await new Promise((resolve) => window.setTimeout(resolve, 2500));
      }
      if (!cancelled) setReport({ error: "The bounded run window expired before a report was available." });
    };
    void load();
    return () => { cancelled = true; };
  }, []);
  return (
    <main className="standalone-page report-page">
      <div className="standalone-top">
        <a href="/">← Back to dashboard</a>
        <span>Investigation report</span>
      </div>
      <div className="eyebrow">
        <span className="eyebrow-line" /> EVIDENCE REPORT{" "}
        <span className="eyebrow-line" />
      </div>
      <div className="report-header">
        <div>
          <h1>
            Run <em>report.</em>
          </h1>
          <p className="lede">
            A persisted, evidence-backed result. Values come from the runner;
            interpretation cannot rewrite measurements.
          </p>
        </div>
        <span className={`status-badge ${run.status === "COMPLETE" ? "complete" : "running"}`}>
          <CheckCircle2 size={14} /> {run.status || "LOADING"}
        </span>
      </div>
      <div className="report-grid">
        <article className="panel markdown-panel">
          <div className="report-title">
            <FileText size={17} />
            <span>Investigation result</span>
          </div>
          {report.error ? (
            <p className="error-copy">{report.error}</p>
          ) : (
            <pre>{report.markdown || "Loading persisted report…"}</pre>
          )}
        </article>
        <aside className="panel report-aside">
          <span className="label">REPORT GUARANTEES</span>
          <div>
            <ShieldCheck size={16} />
            <span>Every diagnostic claim cites evidence IDs.</span>
          </div>
          <div>
            <ShieldCheck size={16} />
            <span>Boundary is labeled lab-relative.</span>
          </div>
          <div>
            <ShieldCheck size={16} />
            <span>Secrets and raw request bodies are excluded.</span>
          </div>
          <a className="text-button" href="/">
            {" "}
            <ArrowLeft size={14} /> Back to run overview
          </a>
        </aside>
      </div>
    </main>
  );
}
