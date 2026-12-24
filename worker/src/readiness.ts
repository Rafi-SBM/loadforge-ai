import { githubFetch } from './github-app';
type Repo={owner:string;name:string;default_branch?:string};
type FileResponse={content?:string;encoding?:string};
type WorkflowResponse={state?:string;path?:string};
const SETUP_WORKFLOW=`name: LoadForge bounded investigation
on:
  workflow_dispatch:
    inputs:
      run_id: {required: true, type: string}
      scenario: {required: false, default: checkout, type: string}
      p95_ms: {required: false, default: '400', type: string}
      max_error_rate: {required: false, default: '0.01', type: string}
      max_rps: {required: false, default: '300', type: string}
permissions: {contents: read, id-token: write}
jobs:
  investigate:
    runs-on: ubuntu-latest
    env:
      LOADFORGE_CONTROL_URL: \${{ vars.LOADFORGE_CONTROL_URL }}
      LOADFORGE_RUNNER_REPOSITORY: \${{ vars.LOADFORGE_RUNNER_REPOSITORY }}
      LOADFORGE_EXECUTE_REAL: '1'
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: {python-version: '3.12'}
      - name: Install LoadForge runner
        run: |
          test -n "$LOADFORGE_RUNNER_REPOSITORY"
          git clone --depth 1 "$LOADFORGE_RUNNER_REPOSITORY" /tmp/loadforge-runner
          python -m pip install -r /tmp/loadforge-runner/runner/requirements.lock
          python -m pip install -e /tmp/loadforge-runner/runner
      - uses: grafana/setup-k6-action@v1
      - run: test -n "$LOADFORGE_CONTROL_URL"
      - run: python -m runner.loadforge.cli run --run-id "\${{ inputs.run_id }}" --mode github_compose --scenario "\${{ inputs.scenario }}" --workspace . --max-rps "\${{ inputs.max_rps }}" --p95-ms "\${{ inputs.p95_ms }}" --max-error-rate "\${{ inputs.max_error_rate }}"
`;
const decodeContent=(file:FileResponse)=>file.content?new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\n/g,'')),char=>char.charCodeAt(0))):'';
const safeRepoPath=(value:string|undefined)=>Boolean(value&&value.length<=240&&!value.startsWith('/')&&!value.includes('\\')&&!value.includes('%')&&!value.split('/').includes('..'));
export async function checkRepositoryReadiness(repo:Repo,token:string){
 const config=await githubFetch(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/loadforge.yaml`,token).catch(()=>null) as FileResponse|null;
 if(!config)return {status:'NOT_READY',checks:[{name:'config',status:'FAIL',message:'loadforge.yaml is missing'}]};
 const configText=decodeContent(config);
 const version=(configText.match(/^version:\s*([0-9]+)/m)||[])[1];
 const composePath=(configText.match(/^\s*compose_file:\s*([^\s#]+)/m)||[])[1];
 const targetService=(configText.match(/^\s*target_service:\s*([^\s#]+)/m)||[])[1];
 const healthPath=(configText.match(/^\s*health_path:\s*([^\s#]+)/m)||[])[1];
 const baseUrl=(configText.match(/^\s*base_url:\s*([^\s#]+)/m)||[])[1];
 const safeService=Boolean(targetService&&/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(targetService));
 const safeHealth=Boolean(healthPath&&healthPath.startsWith('/')&&!healthPath.startsWith('//'));
 let safeBase=false;
 try {
  const parsed=baseUrl?new URL(baseUrl):null;
  safeBase=Boolean(parsed&&parsed.protocol==='http:'&&parsed.hostname&&
   (parsed.hostname==='localhost'||parsed.hostname==='127.0.0.1'||parsed.hostname===targetService)&&
   !parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash);
 } catch { safeBase=false; }
 const configChecks=[
  {name:'config',status:version&&composePath&&safeRepoPath(composePath)&&safeService&&safeHealth&&safeBase?'PASS':'FAIL',message:version&&composePath&&safeRepoPath(composePath)&&safeService&&safeHealth&&safeBase?`loadforge.yaml v${version} declares a safe local Compose target, health path, and repository-relative Compose path`:'Config must declare a safe local base_url, repository-relative compose_file, target_service, and health_path'},
 ];
 if(!version||!composePath||!safeRepoPath(composePath)||!safeService||!safeHealth||!safeBase)return {status:'NOT_READY',checks:configChecks};
 const compose=await githubFetch(`/repos/${repo.owner}/${repo.name}/contents/${composePath}`,token).catch(()=>null) as FileResponse|null;
 const workflow=await githubFetch(`/repos/${repo.owner}/${repo.name}/contents/.github/workflows/live-investigation.yml`,token).catch(()=>null) as FileResponse|null;
 const workflowText=workflow?decodeContent(workflow):'';
 const workflowMetadata=workflow?await githubFetch(`/repos/${repo.owner}/${repo.name}/actions/workflows/live-investigation.yml`,token).catch(()=>null) as WorkflowResponse|null:null;
 const checks=[...configChecks,
  {name:'compose',status:compose?'PASS':'FAIL',message:compose?`Compose file found at ${composePath}`:'Compose file is missing'},
  {name:'workflow',status:workflow?'PASS':'FAIL',message:workflow?'Live investigation workflow found':'Add .github/workflows/live-investigation.yml before dispatch'},
  ...(workflow?[
    {name:'dispatch',status:/workflow_dispatch:/.test(workflowText)&&workflowMetadata?.state==='active'?'PASS':'FAIL',message:/workflow_dispatch:/.test(workflowText)&&workflowMetadata?.state==='active'?'Workflow is active and accepts manual dispatch':'Workflow must be active and declare workflow_dispatch'},
    {name:'run_input',status:/run_id:\s*\{?required:\s*true/.test(workflowText)?'PASS':'FAIL',message:/run_id:\s*\{?required:\s*true/.test(workflowText)?'Workflow accepts the LoadForge run ID':'Workflow must require a run_id input'},
    {name:'oidc',status:/id-token:\s*write/.test(workflowText)?'PASS':'FAIL',message:/id-token:\s*write/.test(workflowText)?'Workflow can request OIDC callbacks':'Workflow must grant id-token: write'},
    {name:'control_url',status:/LOADFORGE_CONTROL_URL/.test(workflowText)?'PASS':'FAIL',message:/LOADFORGE_CONTROL_URL/.test(workflowText)?'Workflow has a control-plane callback URL':'Workflow must configure LOADFORGE_CONTROL_URL'},
    {name:'runner_install',status:/LOADFORGE_RUNNER_REPOSITORY/.test(workflowText)&&/pip install -e/.test(workflowText)?'PASS':'FAIL',message:/LOADFORGE_RUNNER_REPOSITORY/.test(workflowText)&&/pip install -e/.test(workflowText)?'Workflow installs the LoadForge runner package':'Workflow must install the LoadForge runner package'},
    {name:'real_execution',status:/LOADFORGE_EXECUTE_REAL:\s*[\'\"]?1/.test(workflowText)?'PASS':'FAIL',message:/LOADFORGE_EXECUTE_REAL:\s*[\'\"]?1/.test(workflowText)?'Workflow enables real Compose/k6 execution':'Workflow must set LOADFORGE_EXECUTE_REAL=1'},
    {name:'runner_invocation',status:/runner\.loadforge\.cli\s+run/.test(workflowText)?'PASS':'FAIL',message:/runner\.loadforge\.cli\s+run/.test(workflowText)?'Workflow invokes the bounded runner':'Workflow must invoke runner.loadforge.cli run'},
  ]:[]),
 ];
 return {status:checks.some(item=>item.status==='FAIL')?'NOT_READY':'READY',checks,...(!workflow?{setup_workflow:SETUP_WORKFLOW}: {})};
}
