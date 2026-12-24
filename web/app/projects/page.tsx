'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, CheckCircle2, GitBranch, Laptop, Plus, ShieldCheck } from 'lucide-react';
import { controlApiUrl } from '../lib/api';

type Project = { id: string; name: string; type: string; status: string; repo?: { owner: string; name: string }; runner_id?: string };
type Runner = { id: string; name: string; status: string };
type Installation = { id: string; owner_login: string; installation_id: string };
type Repository = { id?: number; full_name: string; owner: string; name: string; default_branch?: string };
type Readiness = { status: string; checks: Array<{ name: string; status: string; message: string }>; setup_workflow?: string };

export default function ProjectsPage() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [runners, setRunners] = useState<Runner[]>([]);
  const [installations, setInstallations] = useState<Installation[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [installationId, setInstallationId] = useState('');
  const [show, setShow] = useState(false);
  const [type, setType] = useState<'github_compose' | 'local_runner'>('github_compose');
  const [name, setName] = useState('');
  const [repo, setRepo] = useState('');
  const [runnerId, setRunnerId] = useState('');
  const [message, setMessage] = useState('');
  const [readiness, setReadiness] = useState<Record<string, Readiness>>({});
  const [checking, setChecking] = useState('');
  const [running, setRunning] = useState('');
  const [copiedWorkflow, setCopiedWorkflow] = useState(false);
  const base = process.env.NEXT_PUBLIC_CONTROL_URL || '';

  const load = useCallback(async () => {
    const [projectResponse, runnerResponse, installationResponse] = await Promise.all([
      fetch(controlApiUrl('/api/projects', base)),
      fetch(controlApiUrl('/api/runners', base)),
      fetch(controlApiUrl('/api/github/installations', base)),
    ]);
    if (projectResponse.ok) setProjects(((await projectResponse.json()) as { projects?: Project[] }).projects || []);
    if (runnerResponse.ok) setRunners(((await runnerResponse.json()) as { runners?: Runner[] }).runners || []);
    if (installationResponse.ok) {
      const connected = ((await installationResponse.json()) as { installations?: Installation[] }).installations || [];
      setInstallations(connected);
      if (!installationId && connected[0]) setInstallationId(connected[0].installation_id);
    }
  }, [base, installationId]);
  useEffect(() => { load().catch(() => setMessage('Sign in with an approved GitHub account to manage projects.')); }, [load]);
  useEffect(() => {
    if (!installationId) { setRepositories([]); return; }
    fetch(controlApiUrl(`/api/github/installations/${encodeURIComponent(installationId)}/repositories`, base))
      .then(async (response) => response.ok ? ((await response.json()) as { repositories?: Repository[] }).repositories || [] : [])
      .then(setRepositories)
      .catch(() => setRepositories([]));
  }, [base, installationId]);
  const connectGitHubApp = async () => {
    const response = await fetch(controlApiUrl('/api/github/install', base));
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.install_url) window.location.href = data.install_url;
    else setMessage(data.error || 'GitHub App is not configured.');
  };
  const checkReadiness = async (project: Project) => {
    setChecking(project.id);
    const response = await fetch(controlApiUrl(`/api/projects/${encodeURIComponent(project.id)}/readiness`, base), { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      setReadiness((current) => ({ ...current, [project.id]: data as Readiness }));
      if (data.status === 'READY' || data.status === 'NOT_READY') {
        setProjects((current) => current.map((item) => item.id === project.id ? { ...item, status: data.status === 'READY' ? 'READY' : 'DEGRADED' } : item));
      }
    }
    else setMessage(data.error || 'Readiness check could not be completed.');
    setChecking('');
  };
  const startProjectRun = async (project: Project) => {
    setRunning(project.id);
    setMessage('');
    try {
      const response = await fetch(controlApiUrl(`/api/projects/${encodeURIComponent(project.id)}/runs`, base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scenario_id: 'checkout', objective: 'find_boundary', p95_ms: 400, max_error_rate: 0.01, max_rps: 300 }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.id !== 'string') {
        setMessage(data.error || 'Investigation could not be started.');
        return;
      }
      router.push(`/report?run_id=${encodeURIComponent(data.id)}`);
    } catch {
      setMessage('Investigation could not be started. Check the control plane connection.');
    } finally {
      setRunning('');
    }
  };

  const create = async () => {
    setMessage('');
    if (type === 'github_compose' && !repositories.some((item) => item.full_name === repo)) {
      setMessage('Connect the GitHub App and select a repository before creating this project.');
      return;
    }
    const parsed = repo.split('/').map((part) => part.trim());
    const payload: Record<string, unknown> = { name: name || 'Untitled project', type };
    if (type === 'github_compose') {
      const selected = repositories.find((item) => item.full_name === repo);
      payload.installation_id = installationId;
      payload.repo = selected ? { owner: selected.owner, name: selected.name, id: selected.id, default_branch: selected.default_branch } : { owner: parsed[0], name: parsed[1] };
    }
    if (type === 'local_runner') payload.runner_id = runnerId;
    const response = await fetch(controlApiUrl('/api/projects', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { setMessage(data.error || 'Project could not be created.'); return; }
    setShow(false); setName(''); setRepo(''); setRunnerId(''); setMessage('Project created. Run readiness before dispatching work.'); await load();
  };

  return <main className="standalone-page">
    <div className="standalone-top"><a href="/">← Back to dashboard</a><span>Projects / Reliability lab</span></div>
    <div className="eyebrow"><span className="eyebrow-line"/> PROJECTS <span className="eyebrow-line"/></div>
    <div className="standalone-heading"><div><h1>Connected <em>projects.</em></h1><p className="lede">Bring a Compose repository or a trusted local runner. Source, secrets, and model credentials stay in the execution plane.</p><p className="safe-note">BYOK privacy: Gemini’s free tier may use submitted content to improve Google products.</p></div><button className="primary-button" onClick={() => setShow(!show)}><Plus size={16}/> Add project</button></div>
    {message && <div className="safe-note" role="status" aria-live="polite">{message}</div>}
    <div className="project-list">
      <div className="panel project-row"><div className="project-type"><GitBranch size={19}/></div><div><h2>DemoShop</h2><p>Bundled mystery-fault benchmark · checkout scenario</p></div><span className="status-badge complete"><CheckCircle2 size={14}/> READY</span><span className="project-kind">public demo</span><ArrowUpRight size={16}/></div>
      {projects.map((project) => <div key={project.id} className="project-stack"><div className="panel project-row"><div className="project-type">{project.type === 'local_runner' ? <Laptop size={19}/> : <GitBranch size={19}/>}</div><div><h2>{project.name}</h2><p>{project.repo ? `${project.repo.owner}/${project.repo.name}` : `Runner ${project.runner_id || 'unassigned'}`}</p></div><span className="status-badge complete"><CheckCircle2 size={14}/> {project.status}</span><span className="project-kind">{project.type}</span>{project.type === 'github_compose' && <button className="text-button" onClick={() => checkReadiness(project)} disabled={checking === project.id}>{checking === project.id ? 'Checking…' : 'Check readiness'}</button>}<button className="text-button" onClick={() => startProjectRun(project)} disabled={running === project.id || (project.type === 'github_compose' && project.status !== 'READY')} title={project.type === 'github_compose' && project.status !== 'READY' ? 'Run repository readiness first' : undefined}>{running === project.id ? 'Starting…' : project.type === 'github_compose' && project.status !== 'READY' ? 'Readiness required' : 'Run investigation'}</button></div>{readiness[project.id] && <div className="panel readiness-panel"><span className="label">REPOSITORY READINESS · {readiness[project.id].status}</span>{readiness[project.id].checks.map((check) => <div className="readiness-check" key={check.name}><span>{check.status === 'PASS' ? '✓' : '!'}</span><div><strong>{check.name}</strong><p>{check.message}</p></div></div>)}{readiness[project.id].setup_workflow && <details className="setup-workflow"><summary>Show copyable workflow setup</summary><button className="text-button" onClick={() => { navigator.clipboard?.writeText(readiness[project.id].setup_workflow || ''); setCopiedWorkflow(true); }}> {copiedWorkflow ? 'Copied' : 'Copy workflow'} </button><pre>{readiness[project.id].setup_workflow}</pre></details>}</div>}</div>)}
      {!projects.length && <div className="panel project-row muted-row"><div className="project-type"><Laptop size={19}/></div><div><h2>No authenticated projects yet</h2><p>Sign in and connect a selected repository or assigned local runner.</p></div></div>}
    </div>
    {show && <div className="panel add-project"><span className="label">NEW PROJECT</span><h2>Choose an execution plane</h2><div className="choice-grid"><button className={type === 'github_compose' ? 'selected' : ''} onClick={() => setType('github_compose')}><GitBranch size={18}/><strong>GitHub Compose</strong><span>Selected-repository Actions workflow</span></button><button className={type === 'local_runner' ? 'selected' : ''} onClick={() => setType('local_runner')}><Laptop size={18}/><strong>Local runner</strong><span>Private network and workstation execution</span></button></div><label className="device-label" htmlFor="project-name">PROJECT NAME</label><input id="project-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Checkout API" />{type === 'github_compose' ? <><label className="device-label" htmlFor="github-installation">GITHUB APP INSTALLATION</label><div className="inline-controls"><select id="github-installation" value={installationId} onChange={(event) => setInstallationId(event.target.value)}><option value="">No connected installation</option>{installations.map((item) => <option key={item.installation_id} value={item.installation_id}>{item.owner_login}</option>)}</select><button className="text-button" onClick={connectGitHubApp}>Connect App</button></div>{repositories.length ? <><label className="device-label" htmlFor="project-repository">SELECTED REPOSITORY</label><select id="project-repository" value={repo} onChange={(event) => setRepo(event.target.value)}><option value="">Select a repository</option>{repositories.map((item) => <option key={item.full_name} value={item.full_name}>{item.full_name}</option>)}</select></> : <><label className="device-label" htmlFor="project-repo">GITHUB REPOSITORY</label><input id="project-repo" value={repo} onChange={(event) => setRepo(event.target.value)} placeholder="owner/repository" /></>} </> : <><label className="device-label" htmlFor="project-runner">ASSIGNED RUNNER</label><select id="project-runner" value={runnerId} onChange={(event) => setRunnerId(event.target.value)}><option value="">Select an active runner</option>{runners.filter((runner) => runner.status === 'ACTIVE').map((runner) => <option key={runner.id} value={runner.id}>{runner.name}</option>)}</select></>}<button className="primary-button" onClick={create}><Plus size={16}/> Create project</button><div className="safe-note"><ShieldCheck size={14}/> Invite-only access · no arbitrary remote targets</div></div>}
  </main>;
}
