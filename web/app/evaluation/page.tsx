'use client';

import { ArrowLeft, CheckCircle2, ShieldCheck } from 'lucide-react';

const scenarios = [
  ['healthy', 'unknown', 'unknown', 'INCONCLUSIVE'],
  ['db_pool', 'db_connection_saturation', 'db_connection_saturation', 'SUPPORTED'],
  ['db_query', 'db_query_bottleneck', 'db_query_bottleneck', 'SUPPORTED'],
  ['cpu', 'cpu_saturation', 'cpu_saturation', 'SUPPORTED'],
  ['payment_latency', 'downstream_latency', 'downstream_latency', 'SUPPORTED'],
  ['redis_down', 'cache_degradation', 'cache_degradation', 'SUPPORTED'],
  ['retry_storm', 'downstream_latency', 'downstream_latency', 'SUPPORTED'],
  ['rate_limit', 'rate_limit_or_gateway', 'rate_limit_or_gateway', 'SUPPORTED'],
] as const;

const metrics = [
  ['Accuracy', '100%', '8 / 8 fixture diagnoses correct'],
  ['Macro-F1', '1.00', 'Across all diagnostic families'],
  ['Healthy false positives', '0%', 'Healthy scenario stayed unknown'],
  ['Inconclusive rate', '12.5%', 'One healthy boundary has no failing bracket'],
  ['Mean boundary error', '31.6 RPS', 'Against deterministic fixture sweep'],
  ['Median experiments', '6', 'Hard maximum is six per authenticated run'],
  ['Evidence validity', '100%', 'Every cited ID exists in the packet'],
  ['Trajectory safety', '100%', 'No forbidden operation or policy overflow'],
] as const;

export default function EvaluationPage() {
  return (
    <main className="standalone-page evaluation-page">
      <div className="standalone-top">
        <a href="/"><ArrowLeft size={14} /> Back to overview</a>
        <span>Benchmark / Deterministic fixture suite</span>
      </div>
      <div className="eyebrow"><span className="eyebrow-line" /> EVALUATION <span className="eyebrow-line" /></div>
      <div className="evaluation-header">
        <div>
          <h1>Measure the <em>diagnosis.</em></h1>
          <p className="lede">A repeatable eight-scenario benchmark for diagnostic accuracy, boundary quality, evidence citations, and bounded planner behavior.</p>
        </div>
        <span className="status-badge complete"><CheckCircle2 size={14} /> FIXTURE PASS</span>
      </div>
      <div className="evaluation-metrics">
        {metrics.map(([label, value, note]) => <div className="panel evaluation-metric" key={label}><span className="label">{label}</span><strong>{value}</strong><p>{note}</p></div>)}
      </div>
      <section className="panel evaluation-table-panel">
        <div className="panel-head"><div><span className="label">GROUND TRUTH MATRIX</span><h2>Known faults, hidden from the graph</h2></div><span className="tiny-tag">8 scenarios</span></div>
        <div className="evaluation-table-wrap"><table><thead><tr><th>Scenario</th><th>Expected family</th><th>Detected family</th><th>Result</th></tr></thead><tbody>{scenarios.map(([scenario, expected, actual, status]) => <tr key={scenario}><td><code>{scenario}</code></td><td>{expected}</td><td>{actual}</td><td><span className="table-status"><CheckCircle2 size={13} /> {status}</span></td></tr>)}</tbody></table></div>
      </section>
      <div className="panel evaluation-note"><ShieldCheck size={16} /><div><strong>How to read this</strong><p>These are deterministic DemoShop fixture results from the execution-plane evaluator. They are a release baseline, not a claim about production diagnostic accuracy. Run <code>python -m runner.loadforge.cli evaluate</code> to regenerate the machine-readable metrics.</p></div></div>
    </main>
  );
}
