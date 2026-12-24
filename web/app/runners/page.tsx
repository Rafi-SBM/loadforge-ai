'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Copy, Laptop, ShieldCheck, XCircle } from 'lucide-react';
import { controlApiUrl } from '../lib/api';

type Runner = { id: string; name: string; status: string; capabilities_json?: string; last_seen_at?: string };

export default function RunnersPage() {
  const [runners, setRunners] = useState<Runner[]>([]);
  const [code, setCode] = useState('');
  const [approvalUrl, setApprovalUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState('');
  const base = process.env.NEXT_PUBLIC_CONTROL_URL || '';
  const load = useCallback(async () => {
    const response = await fetch(controlApiUrl('/api/runners', base));
    if (response.ok) setRunners(((await response.json()) as { runners?: Runner[] }).runners || []);
  }, [base]);
  useEffect(() => { load().catch(() => setMessage('Sign in with an approved GitHub account to register a runner.')); }, [load]);
  const register = async () => {
    const response = await fetch(controlApiUrl('/api/runners/device-codes', base), { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { setMessage(data.error || 'Could not create a device code.'); return; }
    setCode(data.code); setApprovalUrl(data.approval_url); setMessage('Approve this code while signed in, then claim it from the runner terminal.');
  };
  const revoke = async (id: string) => {
    await fetch(controlApiUrl(`/api/runners/${encodeURIComponent(id)}/revoke`, base), { method: 'POST' });
    await load();
  };
  const command = `python3 -m runner.loadforge.cli runner-claim --control-url ${base || 'https://your-worker.workers.dev'} --device-code ${code || 'DEVICE_CODE'}`;
  return <main className="standalone-page">
    <div className="standalone-top"><a href="/">← Back to dashboard</a><span>Runners / Private execution</span></div>
    <div className="eyebrow"><span className="eyebrow-line"/> EXECUTION PLANES <span className="eyebrow-line"/></div>
    <h1>Local <em>runners.</em></h1><p className="lede">Keep private services, VPN access, and BYOK model credentials on infrastructure you control.</p>
    {message && <div className="safe-note" role="status" aria-live="polite">{message}</div>}
    <div className="panel runner-hero"><div className="runner-icon"><Laptop size={24}/></div><div><span className="label">REGISTERED RUNNERS</span><h2>{runners.length ? `${runners.length} runner${runners.length === 1 ? '' : 's'} connected` : 'No runners connected'}</h2><p>Generate a one-time device code from an approved account, approve it in the dashboard, and claim the token only from your workstation.</p></div><button className="primary-button" onClick={register}>Register runner</button></div>
    {code && <div className="panel command-panel"><span className="label">ONE-TIME DEVICE CODE</span><h2>{code}</h2><p><a href={approvalUrl} target="_blank" rel="noreferrer">Open approval page <ArrowUpRight size={14}/></a></p><div className="command"><code>{command}</code><button aria-label="Copy runner command" onClick={() => { navigator.clipboard?.writeText(command); setCopied(true); }}>{copied ? <CheckCircle2 size={16}/> : <Copy size={16}/>}</button></div></div>}
    <div className="project-list">{runners.map((runner) => <div className="panel project-row" key={runner.id}><div className="project-type"><Laptop size={19}/></div><div><h2>{runner.name}</h2><p>{runner.last_seen_at ? `Last seen ${runner.last_seen_at}` : 'Waiting for first heartbeat'}</p></div><span className="status-badge complete">{runner.status === 'ACTIVE' ? <CheckCircle2 size={14}/> : <XCircle size={14}/>} {runner.status}</span>{runner.status === 'ACTIVE' && <button className="text-button" onClick={() => revoke(runner.id)}>Revoke</button>}</div>)}</div>
    <div className="panel command-panel"><span className="label">RUNNER LIFECYCLE</span><ol><li>Start registration from this dashboard.</li><li>Approve the device URL while signed in.</li><li>Claim the one-time token, then run <code>runner-serve</code>.</li></ol><div className="safe-note"><ShieldCheck size={14}/> Tokens are stored hashed in D1 and can be revoked immediately.</div><div className="safe-note"><ShieldCheck size={14}/> BYOK privacy: Gemini’s free tier may use submitted content to improve Google products. Keep model keys in your runner or repository only.</div></div>
  </main>;
}
