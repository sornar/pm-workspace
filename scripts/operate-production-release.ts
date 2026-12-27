import {assertRecoveryTarget,verifyRecovery,type TerminalRecovery,type RecoveryPacket} from '../server/release-recovery.ts';
import {readIssueGate,releaseSelection,type CenterScope} from '../server/release-issue-gate.ts';
import {assertActiveWindow,readWindow,windowArchivePath,type WindowRecord} from '../server/production-window.ts';
import type {UnappliedPolicy} from '../server/production-unapplied.ts';
import {requireUnappliedWitness,type FirstCloseCleanupPolicy} from '../server/production-stage-resume.ts';
import {checkRoutedHistory,checkRoutedOpening,requireRoutedAuthorities,requireRoutedFollowup,type ReopenPolicy} from '../server/production-routed-reopen.ts';
import {isDeepStrictEqual} from 'node:util';
import {assertDistinctStageRetirementAuthority,makeStageRetirementReceipt,publishStageRetirementReceipt,readOriginalPartialStage,readStageRetirementPermit,readStageRetirementReceipt,stageRetirementReceiptPath,validateStageRetirementWitness} from '../server/production-stage-retirement.ts';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {closeSync,existsSync,lstatSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {hostname} from 'node:os';
import {isAbsolute,join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkedPackaging,checkedRuntime,checkedStagedDeployment,deploymentHost,deploymentId,dispatchRecorded,isStage,matchingRuntimeObservation,need,promotionIsTerminal,protectedStageProbeRequest,readPermit,routeCommand,selectExistingProjectStageCredential,sha256,slotFor,stageCommand,stageProbeNeedsDispatch,utc,validateDatabaseWitness,validateOpenedDatabaseWitness,verdict,
 type Authority,type Binding,type EvidenceFile,type Immutable,type Journal,type Packaging,type Permit,type Provider,type RouteHealthFailure,type Slot} from '../server/production-host.ts';

const sourceRoot=fileURLToPath(new URL('../',import.meta.url));
const routeNames=['stage-fallback','stage-primary','promote','rollback'] as const;
const allowedEnv=/^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|PROGRAMDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_CACHE_HOME|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)$/i;
const hex64=/^[a-f0-9]{64}$/;
const hex40=/^[a-f0-9]{40}$/;
const privateFile=/(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|id_rsa|id_ed25519|credentials\.json)$|\.(?:pem|key|pfx|p12|dpapi)$/i;
const routed=['ROUTE_VERIFIED','PRODUCTION_VERIFIED','ROLLBACK_VERIFIED'];
export type Host={schema:string;provider:Provider;authorities:Authority[];stageHistoryAuthorities?:Authority[];unappliedHistory?:UnappliedPolicy;firstCloseCleanup?:FirstCloseCleanupPolicy;routedReopen?:ReopenPolicy;stateDirectory:string;vercelPackageDirectory:string;vercelEntrySha256:string;vercelPackageSha256:string;releaseTrustFile:string;packagingWorkflow:string;useExistingProjectStageCredential?:boolean};
type StagingJournal=Journal&{host?:string;binding?:Binding;probeAccepted?:boolean};
export type Remote={autoAssignCustomDomains:boolean;alias:{alias:string;projectId:string;deploymentId?:string;deployment?:{id:string}};deployments:Array<{uid?:string;id?:string;projectId:string;createdAt?:number;created?:number;target?:string|null;readyState?:string;state?:string;meta?:Record<string,string>}>};
type ListedDeployment=Remote['deployments'][number];
type RefusalReadback={id?:string;projectId?:string;createdAt?:number;target?:string|null;readyState?:string;state?:string;source?:string;alwaysRefuseToBuild?:boolean;buildSkipped?:boolean;
 isInConcurrentBuildsQueue?:boolean;isInSystemBuildsQueue?:boolean;aliasAssigned?:boolean;builds?:unknown[];seatBlock?:{blockCode?:string;isVerified?:boolean}};
type GateMode='stage-preflight'|'preflight'|'enforce';
export type RouteScope=Pick<Permit,'releaseId'|'provider'|'lease'|'pair'|'verification'>;

export function json(path:string, maximum=1024*1024){
 const info=statSync(path);
 need(info.isFile()&&info.size>0&&info.size<=maximum,'PRODUCTION_HOST_EVIDENCE_FILE_INVALID');
 return JSON.parse(readFileSync(path,'utf8')) as unknown;
}

function contains(root:string,path:string){
 const sub=relative(root,path);
 return sub===''||(!isAbsolute(sub)&&sub.split(sep)[0]!=='..');
}

export function external(path:string,candidate?:string){
 need(typeof path==='string'&&isAbsolute(path),'PRODUCTION_HOST_PATH_MUST_BE_ABSOLUTE');
 const file=realpathSync(path);
 need(!contains(realpathSync(sourceRoot),file)&&(!candidate||!contains(candidate,file)),'PRODUCTION_HOST_INPUT_INSIDE_SOURCE');
 return file;
}

export function hostConfig():Host{
 const name=process.env.SMARTKPI_PRODUCTION_HOST_FILE;
 need(name,'PRODUCTION_HOST_CONFIG_REQUIRED');
 const settings=json(external(name)) as Host;
 const p=settings.provider;
 need(settings.schema==='smartkpi.production-host.v1'&&/^prj_[A-Za-z0-9]+$/.test(p?.project)&&/^[a-z0-9][a-z0-9-]{0,99}$/.test(p.projectName)&&/^team_[A-Za-z0-9]+$/.test(p.teamId)&&
  /^[a-z0-9][a-z0-9-]{0,99}$/.test(p.team)&&/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z0-9]+$/.test(p.domain)&&
  /^[a-z]{3}[0-9]$/.test(p.region)&&/^[a-z0-9]{20}$/.test(p.databaseProject)&&/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(p.databasePooler)&&hex64.test(p.scopeSha256)&&
  Array.isArray(settings.authorities)&&settings.authorities.length>0&&hex64.test(settings.vercelEntrySha256)&&hex64.test(settings.vercelPackageSha256)&&
  /^\.github\/workflows\/[a-zA-Z0-9_-]+\.ya?ml$/.test(settings.packagingWorkflow)&&
  (settings.useExistingProjectStageCredential===undefined||typeof settings.useExistingProjectStageCredential==='boolean'),
 'PRODUCTION_HOST_CONFIG_SCOPE_INVALID');
 if(settings.firstCloseCleanup!==undefined||settings.authorities.some(a=>a.operations.includes('cleanup-after-first-unapplied-close'))){
  const [issuer]=settings.authorities;
  need(settings.firstCloseCleanup&&!settings.unappliedHistory&&!settings.routedReopen&&settings.authorities.length===1&&
   Array.isArray(issuer.operations)&&issuer.operations.length===2&&issuer.operations.includes('cleanup-stage-resume')&&
   issuer.operations.includes('cleanup-after-first-unapplied-close'),'PRODUCTION_HOST_FIRST_CLEANUP_PROFILE_REQUIRED');
 }
 if(settings.routedReopen)requireRoutedAuthorities(settings.authorities,settings.routedReopen.authorities);
 else need(!settings.authorities.some(a=>a.operations.includes('recover-routed-primary')),'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
 return settings;
}

export function checkedFile(input:EvidenceFile,candidate:string){
 const path=external(input.file,candidate);
 need(statSync(path).size<=1024*1024&&sha256(readFileSync(path))===input.sha256,'PRODUCTION_HOST_EVIDENCE_DIGEST_MISMATCH');
 return path;
}

export function cliFor(host:Host,candidate:string){
 const root=external(host.vercelPackageDirectory,candidate),entry=realpathSync(join(root,'dist','vc.js'));
 const packageFile=realpathSync(join(root,'package.json'));
 need(contains(root,entry)&&contains(root,packageFile)&&sha256(readFileSync(entry))===host.vercelEntrySha256&&
  sha256(readFileSync(packageFile))===host.vercelPackageSha256,'PRODUCTION_HOST_PINNED_VERCEL_CLI_REQUIRED');
 const {version}=json(packageFile) as {version:string};
 need(/^\d+\.\d+\.\d+$/.test(version),'PRODUCTION_HOST_PINNED_VERCEL_CLI_REQUIRED');
 const invoke=(args:string[],options:{cwd?:string;timeout?:number;input?:string;maxBuffer?:number;additionalEnv?:Record<string,string>}={})=>{
  const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>allowedEnv.test(key)||key.toUpperCase()==='VERCEL_TOKEN'));
  const result=spawnSync(process.execPath,[entry,...args,'--scope',host.provider.team],{encoding:'utf8',windowsHide:true,
   cwd:options.cwd??external(host.stateDirectory,candidate),timeout:options.timeout??25_000,
   maxBuffer:Math.min(3*1024*1024,options.maxBuffer??3*1024*1024),input:options.input,
   env:{...inherited,VERCEL_TELEMETRY_DISABLED:'1',...options.additionalEnv,NODE_ENV:'production'}});
  need(result.status===0&&!result.error,'PRODUCTION_HOST_VERCEL_OPERATION_UNCONFIRMED');
  return {out:result.stdout,err:result.stderr};
 };
 return Object.assign(invoke,{version});
}
type Cli=ReturnType<typeof cliFor>;

function api(cli:Cli,path:string,host:Host,query:Record<string,string>={}){
 const params=new URLSearchParams({teamId:host.provider.teamId,...query});
 return JSON.parse(cli(['api',path+'?'+params.toString(),'--raw']).out);
}

async function confirmPackaging(proof:Packaging,slot:Slot,host:Host){
 const token=process.env.GITHUB_TOKEN;
 need(token,'PRODUCTION_HOST_GITHUB_READ_TOKEN_REQUIRED');
 const read=async (path:string)=>{
  const response=await fetch('https://api.github.com/repos/sornar/pm-workspace/actions/'+path,{redirect:'error',signal:AbortSignal.timeout(10_000),
   headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}});
  need(response.ok,'PRODUCTION_HOST_PACKAGING_PROVIDER_READ_FAILED');
  return response.json();
 };
 const [run,artifact]=await Promise.all([read('runs/'+proof.run),read('artifacts/'+proof.artifactId)]);
 const attemptSuffix=host.packagingWorkflow==='.github/workflows/verify.yml'?'-'+proof.attempt:'';
 const artifactName=`smartkpi-prebuilt-production-${slot}-${proof.candidate}${attemptSuffix}`;
 need(String(run.id)===proof.run&&run.head_sha===proof.toolingCommit&&run.run_attempt===proof.attempt&&run.status==='completed'&&
  run.conclusion==='success'&&run.path===host.packagingWorkflow&&run.repository?.full_name==='sornar/pm-workspace'&&run.head_repository?.id===run.repository?.id&&
  artifact.id===proof.artifactId&&artifact.name===artifactName&&
  artifact.digest==='sha256:'+proof.artifactSha256&&artifact.expired===false&&Date.parse(artifact.expires_at)>Date.now()&&
  String(artifact.workflow_run?.id)===proof.run&&artifact.workflow_run?.head_sha===proof.toolingCommit&&
  artifact.workflow_run?.repository_id===run.repository?.id&&artifact.workflow_run?.head_repository_id===run.repository?.id,
 'PRODUCTION_HOST_PACKAGING_PROVIDER_IDENTITY_MISMATCH');
}

export function inspectRoute(cli:Cli,host:Host,plan:RouteScope,desiredAssignment:boolean|null=false,
 expectedStages:readonly {deployment:string;nonce:string}[]=[]):Remote{
 const provider=host.provider;
 function readProject(){
  const project=api(cli,'/v9/projects/'+provider.project,host);
  const disconnected=project.link==null||(typeof project.link==='object'&&!Array.isArray(project.link)&&Object.keys(project.link).length===0);
  need(project.id===provider.project&&project.name===provider.projectName&&project.accountId===provider.teamId&&disconnected&&
   typeof project.autoAssignCustomDomains==='boolean'&&(desiredAssignment===null||project.autoAssignCustomDomains===desiredAssignment)&&
   (project.rootDirectory==null||project.rootDirectory===''||project.rootDirectory==='.')&&
   project.ssoProtection?.deploymentType==='all_except_custom_domains','PRODUCTION_HOST_SAFE_PROJECT_WINDOW_REQUIRED');
  return project;
 }
 const project=readProject();
 function readCanonical(){
  const alias=api(cli,'/v4/aliases/'+provider.domain,host) as Remote['alias'];
  const id=alias.deploymentId??alias.deployment?.id;
  need(alias.alias===provider.domain&&alias.projectId===provider.project&&id&&deploymentId.test(id),
   'PRODUCTION_HOST_CANONICAL_ALIAS_NOT_CONFIRMED');
  return {alias,id};
 }
 const {alias,id:aliasId}=readCanonical();
 const current=api(cli,'/v13/deployments/'+aliasId,host);
 need(current.id===aliasId&&current.projectId===provider.project&&current.target==='production'&&current.readyState==='READY'&&
  deploymentHost.test(current.url),'PRODUCTION_HOST_CANONICAL_DEPLOYMENT_NOT_CONFIRMED');
 function requireTerminalPromotion(){
  const status=cli(['promote','status',provider.projectName,'--timeout=20s','--non-interactive']);
  need(promotionIsTerminal(status.out,status.err,cli.version,provider.projectName,current),'PRODUCTION_HOST_PENDING_OR_UNKNOWN_PROMOTION');
 }
 requireTerminalPromotion();
 function readInventory(){
  const inventory=api(cli,'/v6/deployments',host,{projectId:provider.project,limit:'100'});
  need(Array.isArray(inventory.deployments)&&inventory.deployments.length>0&&inventory.pagination&&!inventory.pagination.next,
   'PRODUCTION_HOST_DEPLOYMENT_INVENTORY_INCOMPLETE');
  const deployments=inventory.deployments as Remote['deployments'];
  need(deployments.every(row=>row.projectId===provider.project&&deploymentId.test(row.uid??row.id??'')&&
   Number.isFinite(row.createdAt??row.created))&&new Set(deployments.map(row=>row.uid??row.id)).size===deployments.length,
   'PRODUCTION_HOST_PROVIDER_INVENTORY_IDENTITY_INVALID');
  return deployments;
 }
 need(utc(plan.lease.startsAt),'PRODUCTION_HOST_INVENTORY_LEASE_START_INVALID');
 const prior=host.routedReopen;
 if(prior)need(prior.releaseId===plan.releaseId&&isDeepStrictEqual(plan.lease,prior.lease)&&
  utc(prior.history.from)&&Date.parse(prior.history.from)<Date.parse(plan.lease.startsAt),'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
 const start=Date.parse(prior?.history.from??plan.lease.startsAt);
 const withinWindow=(row:ListedDeployment)=>(row.createdAt??row.created??0)>=start;
 const terminal=(row:ListedDeployment)=>['READY','ERROR','CANCELED'].includes(row.readyState??row.state??'');
 const historicalBlock=(row:ListedDeployment)=>(row.readyState??row.state)==='BLOCKED'&&(row.target==null||row.target==='production')&&
  (row.readyState===undefined||row.state===undefined||row.readyState===row.state)&&
  (row.createdAt===undefined||row.created===undefined||row.createdAt===row.created)&&
  (row.uid===undefined||row.id===undefined||row.uid===row.id);
 const refusals=new Map<string,{createdAt:number;target:'production'|null}>();
 let deployments=readInventory();
 for(const row of deployments){
  if(withinWindow(row)||terminal(row))continue;
  const id=(row.uid??row.id)!;
  const createdAt=(row.createdAt??row.created)!;
  // Only the provider's exact denial evidence can explain a pre-lease BLOCKED row.
  need(historicalBlock(row)&&Number.isSafeInteger(createdAt)&&createdAt>0&&id!==aliasId&&id!==project.targets?.production?.id,
   'PRODUCTION_HOST_PREEXISTING_PROVIDER_WORK_UNRESOLVED');
  const detail=api(cli,'/v13/deployments/'+id,host) as RefusalReadback|null;
  const reason=detail?.seatBlock?.blockCode;
  const cliRefusal=detail?.source==='cli'&&detail.target==='production'&&detail.seatBlock?.isVerified===false&&
   (reason==='TEAM_ACCESS_REQUIRED'||reason==='COMMIT_AUTHOR_REQUIRED');
  const unassignedGitRefusal=detail?.source==='git'&&detail.target===null&&detail.seatBlock?.isVerified===undefined&&reason==='COMMIT_AUTHOR_REQUIRED';
  need(detail?.id===id&&detail.projectId===provider.project&&detail.createdAt===createdAt&&detail.readyState==='BLOCKED'&&
   (detail.state===undefined||detail.state==='BLOCKED')&&(row.target===undefined||row.target===detail.target)&&
   (cliRefusal||unassignedGitRefusal)&&detail.alwaysRefuseToBuild===true&&detail.buildSkipped===true&&
   detail.isInConcurrentBuildsQueue===false&&detail.isInSystemBuildsQueue===false&&detail.aliasAssigned===false&&
   Array.isArray(detail.builds)&&detail.builds.length===0,'PRODUCTION_HOST_PREEXISTING_PROVIDER_WORK_UNRESOLVED');
  refusals.set(id,{createdAt,target:cliRefusal?'production':null});
 }
 if(refusals.size){
  // Detail reads can take time. Keep the inventory and routing observations current for the caller.
  const checkedProject=readProject();
  need(checkedProject.autoAssignCustomDomains===project.autoAssignCustomDomains&&
   checkedProject.targets?.production?.id===project.targets?.production?.id&&
   !refusals.has(checkedProject.targets?.production?.id),'PRODUCTION_HOST_PROJECT_CHANGED_DURING_REFUSAL_CHECK');
  deployments=readInventory();
  const refreshed=new Map(deployments.map(row=>[(row.uid??row.id)!,row]));
  need([...refusals].every(([id,confirmed])=>{
   const row=refreshed.get(id);
   return row&&historicalBlock(row)&&confirmed.createdAt===(row.createdAt??row.created)&&
    (row.target===undefined||row.target===confirmed.target);
  })&&deployments.every(row=>refusals.has((row.uid??row.id)!)||withinWindow(row)||terminal(row)),
   'PRODUCTION_HOST_PREEXISTING_PROVIDER_WORK_UNRESOLVED');
  need(readCanonical().id===aliasId,'PRODUCTION_HOST_CANONICAL_ALIAS_CHANGED_DURING_REFUSAL_CHECK');
  requireTerminalPromotion();
 }
 if(host.firstCloseCleanup)need(expectedStages.length===2,'PRODUCTION_HOST_STAGE_RESUME_PROVIDER_STAGE_INVENTORY_MISMATCH');
 for(const {deployment,nonce} of expectedStages){
  const stages=deployments.filter(row=>row.meta?.smartkpiObservation===nonce);
  const [stage]=stages;
  need(stages.length===1&&(stage.uid??stage.id)===deployment&&(!host.firstCloseCleanup||(
   (stage.readyState??stage.state)==='READY'&&(stage.state===undefined||stage.state==='READY')&&
   (stage.id===undefined||stage.id===deployment)&&(stage.target===undefined||stage.target==='production'))),
   'PRODUCTION_HOST_STAGE_RESUME_PROVIDER_STAGE_INVENTORY_MISMATCH');
 }
 need(!prior||!deployments.some(withinWindow),'PRODUCTION_HOST_OTHER_DEPLOYMENT_IN_ACTIVE_WINDOW');
 return {alias,autoAssignCustomDomains:project.autoAssignCustomDomains,deployments:deployments.filter(withinWindow)};
}

export function verifyServing(cli:Cli,host:Host,remote:Remote,expected:{deployment:string;candidate:string}){
 const deployed=api(cli,'/v13/deployments/'+expected.deployment,host);
 const candidate=deployed.meta?.smartkpiCandidate??deployed.meta?.smartkpiCandidateSha??deployed.meta?.githubCommitSha??deployed.gitSource?.sha;
 need((remote.alias.deploymentId??remote.alias.deployment?.id)===expected.deployment&&deployed.id===expected.deployment&&
  deployed.projectId===host.provider.project&&deployed.target==='production'&&deployed.readyState==='READY'&&candidate===expected.candidate,
 'PRODUCTION_HOST_ACTUAL_CANONICAL_PREDECESSOR_OR_TARGET_MISMATCH');
}

const publicFetch=(url:string,headers:Record<string,string>={})=>fetch(url,{method:'GET',headers,cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10_000)});
// Synchronous provider calls can block Node from noticing idle sockets closed by the peer.
const canonicalFetch=(url:string)=>publicFetch(url,{connection:'close'});
type ProbeTarget={provider:Pick<Provider,'domain'>};
type RouteProbe={status:'ROUTE_VERIFIED'}|{status:'ROUTED_UNHEALTHY';routeHealthFailures:RouteHealthFailure[]};

// Keep the two original GETs and fail on either endpoint. Persist no bodies, URLs, headers or error text.
export async function probeRouteHealth(host:ProbeTarget,request:typeof publicFetch=canonicalFetch):Promise<RouteProbe>{
 const origin='https://'+host.provider.domain;
 const paths=['/api/health','/api/ready'] as const;
 const results=await Promise.all(paths.map(async (path):Promise<RouteHealthFailure|null>=>{
  let response:Response;
  try{
   response=await request(origin+path);
  }catch(error){
   return {path,reason:error instanceof Error&&error.name==='TimeoutError'?'TIMEOUT':'TRANSPORT'};
  }
  const httpStatus=response.status;
  if(httpStatus!==200||!response.headers.get('content-type')?.includes('application/json')){
   try{await response.body?.cancel();}catch{/* The HTTP failure already determines the outcome. */}
   return {path,reason:httpStatus===200?'CONTENT_TYPE':'HTTP_STATUS',httpStatus};
  }
  try{
   const data=await response.json() as {ok?:boolean;mode?:string}|null;
   if(data?.ok!==true)return {path,reason:'NOT_OK',httpStatus};
   if(path==='/api/health'&&data.mode!=='google')return {path,reason:'HEALTH_MODE',httpStatus};
   return null;
  }catch(error){
   const reason=error instanceof SyntaxError?'INVALID_JSON':
    error instanceof Error&&error.name==='TimeoutError'?'TIMEOUT':'BODY_READ';
   return {path,reason,httpStatus};
  }
 }));
 const routeHealthFailures=results.filter(result=>result!==null);
 return routeHealthFailures.length?{status:'ROUTED_UNHEALTHY',routeHealthFailures}:{status:'ROUTE_VERIFIED'};
}

export function routeProbeJournal(entry:Journal,probe:RouteProbe,deployment:string,verifiedAt:string):Journal{
 const updated:Journal={...entry,...probe,deployment,verifiedAt};
 if(probe.status==='ROUTE_VERIFIED')delete updated.routeHealthFailures;
 return updated;
}

export async function probeHealth(host:ProbeTarget,request:typeof publicFetch=canonicalFetch){
 return (await probeRouteHealth(host,request)).status==='ROUTE_VERIFIED';
}

async function health(host:Host){
 need(await probeHealth(host),'PRODUCTION_HOST_CANONICAL_SMOKE_FAILED');
}

function runOfficialGate(primary:string,candidate:string,trust:string,manifest:string,bundle:string,locator:string,mode:GateMode){
 const args=['--experimental-strip-types',join(sourceRoot,'scripts','verify-release-evidence.ts'),manifest,candidate,
  '--evidence',bundle,'--hosted-ci',locator,...(mode==='enforce'?[]:['--'+mode])];
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>allowedEnv.test(key)||key==='GITHUB_TOKEN'));
 const result=spawnSync(process.execPath,args,{cwd:sourceRoot,encoding:'utf8',windowsHide:true,timeout:110_000,maxBuffer:2*1024*1024,
  env:{...env,NODE_ENV:'production',GIT_OPTIONAL_LOCKS:'0',SMARTKPI_RELEASE_TRUST_FILE:trust}});
 need((result.status===0||result.status===1)&&!result.error&&result.stdout,'PRODUCTION_HOST_OFFICIAL_RELEASE_GATE_FAILED');
 const report=JSON.parse(result.stdout) as {schema?:string;mode?:string};
 need(report.schema==='smartkpi.release-verification.v4'&&report.mode===mode,'PRODUCTION_HOST_OFFICIAL_RELEASE_REPORT_INVALID');
 return {pass:result.status===0&&verdict(report,primary,mode),officialReportSha256:sha256(result.stdout),report};
}

export function releaseVerdict(plan:RouteScope,host:Host,candidate:string,mode:GateMode){
 const input=plan.verification;
 const reviewed=runOfficialGate(plan.pair.primary,candidate,external(host.releaseTrustFile,candidate),checkedFile(input.manifest,candidate),
  checkedFile(input.bundle,candidate),checkedFile(input.hostedCi,candidate),mode);
 need(reviewed.pass,'PRODUCTION_HOST_OFFICIAL_RELEASE_GATE_FAILED');
 return reviewed.officialReportSha256;
}

function prebuilt(directory:string,candidateRepo?:string,expectedSha?:string){
 const root=external(directory,candidateRepo);
 const dot=join(root,'.vercel'),output=join(dot,'output');
 need(readdirSync(root).join(',')==='.vercel'&&lstatSync(dot).isDirectory()&&!lstatSync(dot).isSymbolicLink()&&
  readdirSync(dot).join(',')==='output'&&lstatSync(output).isDirectory()&&!lstatSync(output).isSymbolicLink(), 'PRODUCTION_HOST_PREBUILT_ROOT_MUST_CONTAIN_ONLY_OUTPUT');
 const records:Array<{name:string;size:number;hash:string}>=[];
 let total=0,builds=0,paths=0;
 function visit(path:string,name:string){
  const stat=lstatSync(path);
  need(++paths<=15_000&&!privateFile.test(name)&&!stat.isSymbolicLink(), 'PRODUCTION_HOST_PREBUILT_PATH_OR_LINK_REJECTED');
  if(stat.isDirectory()){
   records.push({name:name+'/',size:0,hash:'-'});
   for(const child of readdirSync(path).sort()){
    need(!child.includes('\\')&&Array.from(child).every(char=>char.charCodeAt(0)>=32)&&child!=='.'&&child!=='..',
     'PRODUCTION_HOST_PREBUILT_PATH_INVALID');
    visit(join(path,child),name?name+'/'+child:child);
   }
   return;
  }
  total+=stat.size;
  need(stat.isFile()&&total<=256*1024*1024,'PRODUCTION_HOST_PREBUILT_FILE_OR_SIZE_REJECTED');
  const data=readFileSync(path);
  if(name.endsWith('/.next/required-server-files.json')){
   const built=JSON.parse(data.toString('utf8')).config?.env?.NEXT_PUBLIC_BUILD_SHA;
   need(hex40.test(built)&&(!expectedSha||built===expectedSha),'PRODUCTION_HOST_PREBUILT_COMPILED_SHA_INVALID');
   builds++;
  }
  records.push({name,size:data.length,hash:sha256(data)});
 }
 visit(output,'');
 const manifest=json(join(output,'builds.json')) as {target:string;error?:unknown};
 const vercel=json(join(output,'config.json')) as {version:number};
 need(builds>0&&manifest.target==='production'&&!manifest.error&&vercel.version===3&&
  new Set(records.map(row=>row.name.toLowerCase())).size===records.length,'PRODUCTION_HOST_PREBUILT_TARGET_OR_TREE_INVALID');
 const hash=createHash('sha256');
 for(const row of records.sort((x,y)=>x.name<y.name?-1:x.name>y.name?1:0))hash.update(`${row.name}\0${row.size}\0${row.hash}\n`);
 return {directory:root,inputSha256:hash.digest('hex'),runtimeCount:builds,paths,bytes:total};
}

export function stageJournal(directory:string,plan:RouteScope,slot:Slot):StagingJournal|undefined{
 const path=join(directory,plan.releaseId+'-stage-'+slot+'.json');
 if(!existsSync(path))return undefined;
 const journal=json(path) as StagingJournal;
 need(journal.releaseId===plan.releaseId&&journal.operation==='stage-'+slot&&journal.project===plan.provider.project&&
  journal.pair?.fallback===plan.pair.fallback&&journal.pair.primary===plan.pair.primary&&hex64.test(journal.nonce??''),
  'PRODUCTION_HOST_STAGE_JOURNAL_SCOPE_MISMATCH');
 return journal;
}

export function readBound(directory:string,plan:RouteScope,slot:Slot):Binding|undefined{
 const journal=stageJournal(directory,plan,slot);
 const binding=journal?.binding;
 if(journal?.status!=='STAGED_AND_BOUND')return undefined;
 need(binding&&deploymentId.test(binding.deployment)&&binding.candidate===plan.pair[slot]&&deploymentHost.test(binding.host??'')&&hex64.test(binding.archiveSha256)&&
  Array.isArray(binding.writers)&&binding.writers.length===3,
  'PRODUCTION_HOST_STAGE_BINDING_UNUSABLE');
 return binding;
}

type GatePlan=RouteScope&{operation:string;predecessor:Immutable;releaseCenter?:CenterScope};

export function recoveryBinding(directory:string,plan:RouteScope&{operation:string;releaseCenter?:CenterScope}){
 const stages=([ 'fallback','primary' ] as const).map(slot=>stageJournal(directory,plan,slot));
 const ref=plan.releaseCenter?.recovery;
 if(ref!==undefined)need(ref&&hex64.test(ref.sha256),'RECOVERY_EVIDENCE_REQUIRED');
 assertRecoveryTarget(plan.operation,stages,ref?.sha256);
 return ref;
}

export function recoveryProof(host:Host,directory:string,candidate:string,plan:GatePlan,terminal?:TerminalRecovery){
 const ref=recoveryBinding(directory,plan);
 if(!ref)return;
 const bytes=readFileSync(checkedFile(ref,candidate));
 need(sha256(bytes)===ref.sha256,'RECOVERY_EVIDENCE_CHANGED');
 const packet=JSON.parse(bytes.toString('utf8')) as RecoveryPacket;
 const original=packet.previous.proof;
 const id=original.journal.releaseId;
 need(/^[a-f0-9]{8,32}$/.test(id)&&hex40.test(plan.pair.fallback),'RECOVERY_SOURCE_MISMATCH');
 const archive=windowArchivePath(directory,id,original.window.resumedFrom);
 const prior={journal:json(join(directory,id+'-promote.json')) as Journal,window:json(archive) as WindowRecord};
 const result=spawnSync('git',['--no-replace-objects','-C',candidate,'show',plan.pair.fallback+':package.json'],{
  cwd:sourceRoot,windowsHide:true,timeout:10000,maxBuffer:256*1024,encoding:'utf8',
  env:{NODE_ENV:'production',...Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(PATH|SYSTEMROOT|WINDIR)$/i.test(name)))}});
 need(result.status===0&&!result.signal&&!result.error,'RECOVERY_FALLBACK_VERSION_UNAVAILABLE');
 const version=(json(join(candidate,'package.json')) as {version:string}).version;
 return verifyRecovery(plan,packet,host.authorities,host.authorities,prior,version,JSON.parse(result.stdout).version,Date.now(),terminal);
}

export async function dispatchIssueGate(host:Host,directory:string,candidate:string,plan:GatePlan,stage?:Permit['artifact'],first=false){
 const version=(json(join(candidate,'package.json')) as {version:string}).version;
 const previous=first?[]:[stageJournal(directory,plan,'fallback')?.releaseCenterSha256];
 if(!stage)previous.push(stageJournal(directory,plan,'primary')?.releaseCenterSha256);
 const writers=stage?.writers??readBound(directory,plan,'primary')?.writers;
 need(writers,'PRODUCTION_HOST_RELEASE_WRITER_BINDING_REQUIRED');
 return readIssueGate(plan,version,previous,writers,recoveryProof(host,directory,candidate,plan)?.fallbackVersion);
}

export function historicalStageAuthorities(host:Host){
 const history=host.stageHistoryAuthorities;
 need(Array.isArray(history)&&history.length>0&&history.every(authority=>Array.isArray(authority.operations)&&
  authority.operations.some(operation=>operation==='stage-fallback'||operation==='stage-primary')&&
  authority.operations.every(operation=>operation==='stage-fallback'||operation==='stage-primary'||operation==='assignment-window')),
 'PRODUCTION_HOST_STAGE_HISTORY_AUTHORITY_REQUIRED');
 return history;
}

export function routedContext(host:Host,directory:string,candidate:string,phase:Parameters<typeof checkRoutedHistory>[6]){
 need(host.routedReopen,'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
 return checkRoutedHistory(directory,host.provider,host.routedReopen,host.authorities,historicalStageAuthorities(host),
  ref=>json(checkedFile(ref,candidate)),phase);
}

export function requireRoutedWitness(host:Host,directory:string,candidate:string,plan:Permit,witness:unknown,phase:'verify'|'restore'|'deliver'){
 const ref=(plan as Permit & {routedObservation?:EvidenceFile}).routedObservation;
 if(!host.routedReopen){
  need(!ref&&!existsSync(join(directory,plan.releaseId+'-recover-native-reopen-primary-intent.json')),
    'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
  return;
 }
 const ctx=routedContext(host,directory,candidate,phase);
 requireRoutedFollowup(ctx,plan,phase==='deliver');
 const fresh=ref?json(checkedFile(ref,candidate)) as Parameters<typeof checkRoutedOpening>[4]:undefined;
 need((phase==='verify'||fresh)&&isDeepStrictEqual(witness,checkRoutedOpening(directory,ctx,host.authorities,Date.now(),fresh)),
  'PRODUCTION_HOST_ROUTED_OPENING_REQUIRED');
 return ctx;
}

function readRetirementEvidence(ref:EvidenceFile,candidate:string){
 const path=external(ref.file,candidate);
 const info=statSync(path);
 need(info.isFile()&&info.size>0&&info.size<=1024*1024,'PRODUCTION_HOST_EVIDENCE_FILE_INVALID');
 const bytes=readFileSync(path);
 need(bytes.length<=1024*1024&&sha256(bytes)===ref.sha256,'PRODUCTION_HOST_EVIDENCE_DIGEST_MISMATCH');
 return bytes;
}

function readStageRetirement(directory:string,releaseId:string,host:Host,candidate:string){
 const receipt=stageRetirementReceiptPath(directory,releaseId);
 if(!existsSync(receipt))return undefined;
 need(lstatSync(receipt).isFile(),'PRODUCTION_HOST_STAGE_RETIREMENT_RECEIPT_INVALID');
 const checked=readStageRetirementReceipt(json(receipt),directory,host.provider,host.authorities,
  historicalStageAuthorities(host),ref=>readRetirementEvidence(ref,candidate));
 need(checked.plan.releaseId===releaseId,'PRODUCTION_HOST_STAGE_RETIREMENT_RECEIPT_INVALID');
 return checked;
}

export function assertStageRoundNotRetired(directory:string,releaseId:string,host:Host,candidate:string){
 need(!readStageRetirement(directory,releaseId,host,candidate),'PRODUCTION_HOST_STAGE_RETIREMENT_ROUND_CLOSED');
}

export function checkEarlierIntents(directory:string,plan:Permit,host:Host,candidate:string){
 const files=readdirSync(directory).filter(name=>/^[a-f0-9]{8,32}-(stage-primary|stage-fallback|promote|rollback)\.json$/.test(name));
 const journals=files.map(name=>json(join(directory,name)) as Journal);
 for(const [index,journal] of journals.entries()){
  if(journal.project===plan.provider.project&&journal.releaseId!==plan.releaseId&&journal.operation==='stage-fallback'&&
   journal.status==='READY_AWAITING_BINDING'&&files[index]===journal.releaseId+'-stage-fallback.json'&&
   readStageRetirement(directory,journal.releaseId,host,candidate))continue;
  const isKnownUnhealthyPrimary=journal.operation==='promote'&&journal.status==='ROUTED_UNHEALTHY'&&
   ((plan.operation==='rollback'&&journal.releaseId===plan.releaseId&&journal.deployment===plan.staged?.primary.deployment)||
    journals.some(other=>other.operation==='rollback'&&other.status==='ROLLBACK_VERIFIED'&&other.releaseId===journal.releaseId&&
     other.project===journal.project&&other.predecessor.deployment===journal.deployment));
  need(journal.project===plan.provider.project&&(isKnownUnhealthyPrimary||journal.status==='STAGED_AND_BOUND'||routed.includes(journal.status)),
   'PRODUCTION_HOST_UNRECONCILED_HOST_INTENT');
 }
}

export function ensureExclusiveInventory(remote:Remote,directory:string,plan:RouteScope){
 const allowed=['fallback','primary'].map(slot=>stageJournal(directory,plan,slot as Slot)?.nonce);
 need(remote.deployments.every(row=>row.meta?.smartkpiObservation&&allowed.includes(row.meta.smartkpiObservation)),
 'PRODUCTION_HOST_OTHER_DEPLOYMENT_IN_ACTIVE_WINDOW');
}

function verifyExistingStage(cli:Cli,host:Host,plan:RouteScope,slot:Slot,stage:Binding|undefined,expectedId=stage?.deployment){
 need(stage&&stage.deployment===expectedId,'PRODUCTION_HOST_CURRENT_STAGED_PAIR_CHANGED');
 const candidate=plan.pair[slot],row=api(cli,'/v13/deployments/'+expectedId,host);
 need(row.id===expectedId&&row.url===stage.host&&row.projectId===host.provider.project&&row.target==='production'&&row.readyState==='READY'&&
  row.regions?.length===1&&row.regions[0]===host.provider.region&&row.meta?.smartkpiCandidate===candidate&&
  row.meta?.smartkpiArchiveSha256===stage.archiveSha256&&row.meta?.smartkpiPairSlot===slot,'PRODUCTION_HOST_CURRENT_STAGED_PAIR_CHANGED');
}

export async function snapshotProductionRoute(host:Host,plan:RouteScope,expected:Immutable,staged:Record<Slot,Immutable>,allowUnhealthy=false,assignmentEnabled=false){
 need(Object.entries(host.provider).every(([field,value])=>plan.provider[field as keyof Provider]===value)&&
  staged.primary.candidate===plan.pair.primary&&staged.fallback.candidate===plan.pair.fallback,
  'PRODUCTION_HOST_PROJECT_SCOPE_MISMATCH');
 const candidate=realpathSync(plan.verification.candidateRepo);
 const directory=external(host.stateDirectory,candidate);
 const cli=cliFor(host,candidate);
 const before=inspectRoute(cli,host,plan,assignmentEnabled);
 ensureExclusiveInventory(before,directory,plan);
 verifyServing(cli,host,before,expected);
 const bindings={primary:readBound(directory,plan,'primary'),fallback:readBound(directory,plan,'fallback')};
 for(const slot of ['primary','fallback'] as const)verifyExistingStage(cli,host,plan,slot,bindings[slot],staged[slot].deployment);
 const healthy=await probeHealth(host);
 need(healthy||allowUnhealthy,'PRODUCTION_HOST_CANONICAL_SMOKE_FAILED');
 const after=inspectRoute(cli,host,plan,assignmentEnabled);
 ensureExclusiveInventory(after,directory,plan);
 verifyServing(cli,host,after,expected);
 return {observedAt:new Date().toISOString(),canonical:expected,healthy,bindings};
}

export async function withProductionHostLock<T>(directory:string,scope:{releaseId:string;operation:string},run:()=>Promise<T>){
 const lock=join(directory,'production-release-host.lock');
 const handle=openSync(lock,'wx');
 try{
  writeFileSync(handle,JSON.stringify({schema:'smartkpi.production-host-lock.v1',hostname:hostname(),process:process.pid,
   releaseId:scope.releaseId,operation:scope.operation,startedAt:new Date().toISOString(),nonce:randomBytes(16).toString('hex')})+'\n',{flush:true});
  return await run();
 }finally{closeSync(handle);unlinkSync(lock);}
}

function journalSave(file:string,journal:Journal){
 const temp=file+'.'+randomBytes(6).toString('hex')+'.tmp';
 writeFileSync(temp,JSON.stringify(journal)+'\n',{flag:'wx',flush:true});
 renameSync(temp,file);
}

function observations(value:unknown, depth=0):unknown[]{
 if(depth>5||!value)return [];
 if(typeof value==='string'&&value.length<16_384&&value.includes('staged-runtime-binding')&&value.includes('{')){
  try{return observations(JSON.parse(value.slice(value.indexOf('{'))),depth+1);}catch{return [];}
 }
 if(typeof value!=='object')return [];
 const row=value as {event?:string};
 return row.event==='staged-runtime-binding'?[row]:Object.values(value).flatMap(entry=>observations(entry,depth+1));
}

async function readExistingStageCredential(cli:Cli,provider:Provider,managementToken?:string){
 const query=new URLSearchParams({teamId:provider.teamId});
 const path='/v9/projects/'+provider.project+'?'+query;
 try{
  if(managementToken){
   const response=await fetch('https://api.vercel.com'+path,{
    method:'GET',headers:{Authorization:'Bearer '+managementToken,Accept:'application/json'},redirect:'error',
    credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10_000),
   });
   if(!response.ok){await response.body?.cancel();return;}
   return selectExistingProjectStageCredential(await response.json(),provider);
  }
  // The authenticated CLI's private pipe is parsed here and never returned or logged.
  return selectExistingProjectStageCredential(JSON.parse(cli(['api',path,'--method','GET','--raw'],
   {timeout:15_000,maxBuffer:256*1024}).out),provider);
 }catch{return;}
}

async function requestScopedStageProbe(stage:{id:string;url:string},provider:Provider,secret:string){
 try{
  const request=protectedStageProbeRequest(stage,provider,secret);
  const probe=await fetch(request.url,{...request.options,signal:AbortSignal.timeout(10_000)});
  if(!probe.headers.get('content-type')?.includes('application/json')){await probe.body?.cancel();return false;}
  const reply=await probe.json() as {code?:string;ok?:boolean};
  return (probe.status===403&&reply.code==='ORIGIN')||(probe.status===200&&reply.ok===true);
 }catch{return false;}
}

export function verifyStageIdentity(cli:Cli,host:Host,plan:Permit,journal:Journal,candidateId:string|undefined,expectedHost?:string){
 need(candidateId&&deploymentId.test(candidateId),'PRODUCTION_HOST_PROVIDER_STAGE_IDENTITY_INVALID');
 const {id,url}=checkedStagedDeployment(api(cli,'/v13/deployments/'+candidateId,host),plan,journal);
 need(id===candidateId&&(!expectedHost||url===expectedHost),'PRODUCTION_HOST_PROVIDER_STAGE_IDENTITY_INVALID');
 return {id,url};
}

export async function verifyProtectedStage(cli:Cli,host:Host,plan:Permit,journal:Journal,candidateId:string|undefined,expectedHost?:string,request=publicFetch){
 const {id,url}=verifyStageIdentity(cli,host,plan,journal,candidateId,expectedHost);
 const anonymous=await request('https://'+url+'/api/health');
 const sso=new URL(anonymous.headers.get('location')??'/','https://'+url);
 await anonymous.body?.cancel();
 need(anonymous.status===302&&sso.origin==='https://vercel.com'&&sso.pathname==='/sso-api','PRODUCTION_HOST_STAGE_PROTECTION_WRONG');
 return {id,url};
}

async function reconcile(cli:Cli,host:Host,plan:Permit,directory:string,file:string,entry:StagingJournal){
 const remote=inspectRoute(cli,host,plan);
 ensureExclusiveInventory(remote,directory,plan);
 if(isStage(plan.operation)){
  verifyServing(cli,host,remote,plan.predecessor);
  const assigned=remote.deployments.filter(row=>row.meta?.smartkpiObservation===entry.nonce);
  need(assigned.length<=1,'PRODUCTION_HOST_DUPLICATE_STAGE_PROVIDER_TARGET');
  if(!assigned.length||(assigned[0].readyState??assigned[0].state)!=='READY')return {status:'STAGE_OUTCOME_UNCONFIRMED'};
  const {id,url}=await verifyProtectedStage(cli,host,plan,entry,assigned[0].uid??assigned[0].id);
  need(utc(entry.expiresAt),'PRODUCTION_HOST_STAGE_CHALLENGE_WINDOW_INVALID');
  let observation=entry;
  const configuredBypass=process.env.SMARTKPI_STAGE_PROBE_BYPASS;
  const useExistingCredential=host.useExistingProjectStageCredential===true;
  if((configuredBypass||useExistingCredential)&&stageProbeNeedsDispatch(plan,entry)){
   assertActiveWindow(directory,plan);
   observation={...entry,deployment:id,host:url,probeAttemptedAt:new Date().toISOString()};
   journalSave(file,observation);
   const bypass=configuredBypass||(useExistingCredential&&await readExistingStageCredential(cli,plan.provider,process.env.VERCEL_TOKEN));
   observation.probeAccepted=!!bypass&&Date.now()<Date.parse(entry.expiresAt!)&&Date.now()<Date.parse(plan.lease.expiresAt)&&
    await requestScopedStageProbe({id,url},plan.provider,bypass);
   journalSave(file,observation);
  }
  const since=new Date(Math.max(Date.parse(entry.requestedAt),Date.now()-59*60_000)).toISOString();
  const raw=cli(['logs','runtime','--project',host.provider.project,'--deployment',id,'--since',since,
   '--limit','80','--query','staged-runtime-binding','--json']);
  const observed=raw.out.split(/\r?\n/).filter(line=>line.trim().startsWith('{')).map(line=>JSON.parse(line))
   .filter(row=>row.type==='log').flatMap(row=>observations(row.data)).filter(row=>(row as {challenge?:string}).challenge===entry.nonce);
  const bound=observed.length>0&&observed.every(row=>matchingRuntimeObservation(row,plan,entry,id,url));
  const status=bound?'STAGED_AND_BOUND':'READY_AWAITING_BINDING';
  const updated:StagingJournal={...observation,status,deployment:id,host:url,
   ...(bound?{binding:{deployment:id,candidate:plan.pair[slotFor(plan.operation)],archiveSha256:plan.artifact!.archiveSha256,writers:plan.artifact!.writers,host:url},verifiedAt:new Date().toISOString()}:{} )};
  journalSave(file,updated);
  const expiresAt=entry.expiresAt!;
  if(bound)return {status,deployment:id,host:url,expiresAt};
  if(Date.parse(expiresAt)<=Date.now())return {status:'STAGE_BINDING_WINDOW_EXPIRED',deployment:id,host:url,expiresAt};
  return {status,deployment:id,host:url,expiresAt,browserAuthenticationRequired:observation.probeAccepted!==true};
 }
 const target=plan.staged![slotFor(plan.operation)];
 const current=remote.alias.deploymentId??remote.alias.deployment?.id;
 if(current===plan.predecessor.deployment)return {status:'ROUTE_OUTCOME_UNCONFIRMED',deployment:target.deployment};
 verifyServing(cli,host,remote,target);
 const probe=await probeRouteHealth(host);
 const final=inspectRoute(cli,host,plan);
 ensureExclusiveInventory(final,directory,plan);
 verifyServing(cli,host,final,target);
 const {status}=probe;
 journalSave(file,routeProbeJournal(entry,probe,target.deployment,new Date().toISOString()));
 return {status:status==='ROUTE_VERIFIED'?'ROUTE_VERIFIED_AWAITING_NATIVE_REOPEN':status,deployment:target.deployment};
}

type StageRetirementIo = {cli:Cli;request:typeof publicFetch};

export async function executeStageRetirement(host:Host,directory:string,candidate:string,envelope:unknown,connect:()=>StageRetirementIo){
 const authorized=readStageRetirementPermit(envelope,host.provider,host.authorities,Date.now(),true);
 const {plan,permitSha256}=authorized;
 const receiptPath=stageRetirementReceiptPath(directory,plan.releaseId);
 const originals=historicalStageAuthorities(host);
 assertDistinctStageRetirementAuthority(authorized,host.authorities,originals);
 const readEvidence=(ref:EvidenceFile)=>readRetirementEvidence(ref,candidate);
 const readWitness=()=>JSON.parse(readEvidence(plan.databaseWitness).toString('utf8')) as unknown;
 return withProductionHostLock(directory,plan,async()=>{
  const existing=readStageRetirement(directory,plan.releaseId,host,candidate);
  if(existing){
   need(existing.permitSha256===permitSha256,'PRODUCTION_HOST_STAGE_RETIREMENT_RECEIPT_INVALID');
   return {status:existing.receipt.status,releaseId:plan.releaseId,deployment:plan.fallback.deployment,receipt:receiptPath};
  }
  readStageRetirementPermit(envelope,host.provider,host.authorities);
  const {originalPermit,journal,window}=readOriginalPartialStage(directory,plan,originals,readEvidence);
  need(JSON.stringify(readWindow(directory))===JSON.stringify(window),'PRODUCTION_HOST_STAGE_RETIREMENT_WINDOW_NOT_RESTORED');
  validateStageRetirementWitness(plan,readWitness());
  const {cli,request}=connect();
  function verifyRoute(){
   const inventory=inspectRoute(cli,host,originalPermit,true,[{deployment:plan.fallback.deployment,nonce:journal.nonce!}]);
   ensureExclusiveInventory(inventory,directory,originalPermit);
   need(inventory.deployments.length===1,'PRODUCTION_HOST_STAGE_RETIREMENT_INVENTORY_MISMATCH');
   verifyServing(cli,host,inventory,plan.predecessor);
  }
  verifyRoute();
  const [healthy]=await Promise.all([probeHealth(host,request),
   verifyProtectedStage(cli,host,originalPermit,journal,plan.fallback.deployment,journal.host,request)]);
  need(healthy,'PRODUCTION_HOST_CANONICAL_SMOKE_FAILED');
  verifyRoute();
  const verifiedAt=new Date().toISOString();
  readStageRetirementPermit(envelope,host.provider,host.authorities,Date.parse(verifiedAt));
  readOriginalPartialStage(directory,plan,originals,readEvidence,Date.parse(verifiedAt));
  validateStageRetirementWitness(plan,readWitness(),Date.parse(verifiedAt));
  need(JSON.stringify(readWindow(directory))===JSON.stringify(window),'PRODUCTION_HOST_STAGE_RETIREMENT_WINDOW_NOT_RESTORED');
  const receipt=makeStageRetirementReceipt(authorized,verifiedAt);
  publishStageRetirementReceipt(receiptPath,receipt);
  return {status:receipt.status,releaseId:plan.releaseId,deployment:plan.fallback.deployment,receipt:receiptPath};
 });
}

async function retirePartialStage(path:string){
 const host=hostConfig();
 need(!host.routedReopen,'PRODUCTION_HOST_ROUTED_VERIFY_ONLY');
 const envelope=json(external(path));
 const {plan}=readStageRetirementPermit(envelope,host.provider,host.authorities,Date.now(),true);
 const candidate=realpathSync(plan.verification.candidateRepo);
 external(path,candidate);
 external(process.env.SMARTKPI_PRODUCTION_HOST_FILE!,candidate);
 const directory=external(host.stateDirectory,candidate);
 return executeStageRetirement(host,directory,candidate,envelope,()=>({cli:cliFor(host,candidate),request:publicFetch}));
}

async function main(args:string[]){
 if(args[0]==='gate'){
  const [,phase,primary,manifest,candidateRoot,bundle,locator,...extra]=args;
  const trust=process.env.SMARTKPI_RELEASE_TRUST_FILE;
  need(extra.length===0&&(phase==='stage-preflight'||phase==='preflight'||phase==='enforce')&&hex40.test(primary)&&trust&&
   [manifest,candidateRoot,bundle,locator].every(path=>path&&isAbsolute(path)),'PRODUCTION_HOST_GATE_REPLAY_INPUT_REQUIRED');
  const candidate=realpathSync(candidateRoot);
  const result=runOfficialGate(primary,candidate,external(trust,candidate),external(manifest,candidate),external(bundle,candidate),external(locator,candidate),phase);
  return {status:result.pass?'OFFICIAL_GATE_PASS':'OFFICIAL_GATE_BLOCKED',...result};
 }
 const [mode,path,expect,...extra]=args;
 need(extra.length===0&&path,'PRODUCTION_HOST_COMMAND_INPUT_REQUIRED');
 if(mode==='fingerprint'){
  need(expect&&hex40.test(expect),'PRODUCTION_HOST_EXPECTED_COMPILED_SHA_REQUIRED');
  return {status:'INPUT_FINGERPRINT',...prebuilt(path,undefined,expect)};
 }
 if(mode==='retire-partial-stage'){
  need(!expect,'PRODUCTION_HOST_COMMAND_INVALID');
  return retirePartialStage(path);
 }
 need(['apply','reconcile','verify'].includes(mode)&&!expect,'PRODUCTION_HOST_COMMAND_INVALID');
 const host=hostConfig();
 const {plan,permitSha256}=readPermit(json(external(path)),host.provider,host.authorities,Date.now(),mode==='reconcile');
 need(!host.routedReopen||(mode==='verify'&&plan.operation==='promote'&&host.routedReopen.releaseId===plan.releaseId),
  'PRODUCTION_HOST_ROUTED_VERIFY_ONLY');
 need(routeNames.includes(plan.operation),'PRODUCTION_HOST_OPERATION_INVALID');
 const candidate=realpathSync(plan.verification.candidateRepo);
 external(path,candidate);
 external(process.env.SMARTKPI_PRODUCTION_HOST_FILE!,candidate);
 const directory=external(host.stateDirectory,candidate);
 const cli=cliFor(host,candidate);
 const name=join(directory,plan.releaseId+'-'+plan.operation+'.json');
 return withProductionHostLock(directory,plan,async()=>{
  assertStageRoundNotRetired(directory,plan.releaseId,host,candidate);
  const recovery=recoveryBinding(directory,plan);
  if(mode==='verify'){
   const journal=json(name) as Journal;
   const target=plan.staged?.[slotFor(plan.operation)];
   if(recovery){
    const version=(json(join(candidate,'package.json')) as {version:string}).version;
    need(journal.recoverySha256===recovery.sha256&&journal.releaseCenterSha256===releaseSelection(plan,version).digest,
      'RECOVERY_ROUTE_CHANGED');
   }
   need(target&&routed.includes(journal.status)&&journal.releaseId===plan.releaseId&&journal.project===host.provider.project&&
    journal.deployment===target.deployment&&journal.operation===plan.operation&&journal.pair?.primary===plan.pair.primary&&journal.pair.fallback===plan.pair.fallback,
   'PRODUCTION_HOST_EXACT_ROUTE_NOT_VERIFIED');
   verifyServing(cli,host,inspectRoute(cli,host,plan),target);
   const livePrimary=plan.operation==='promote';
   const officialReportSha256=releaseVerdict(plan,host,candidate,livePrimary?'enforce':'preflight');
   const witness=json(checkedFile(plan.databaseWitness,candidate));
   const bound={primary:readBound(directory,plan,'primary'),fallback:readBound(directory,plan,'fallback')};
   const databaseEpoch=validateOpenedDatabaseWitness(plan,witness,bound,journal);
   requireUnappliedWitness(directory,plan,witness,'reopen');
   requireRoutedWitness(host,directory,candidate,plan,witness,'verify');
   await health(host);
   verifyServing(cli,host,inspectRoute(cli,host,plan),target);
   if(host.routedReopen)requireRoutedWitness(host,directory,candidate,plan,witness,'verify');
   journalSave(name,{...journal,status:livePrimary?'PRODUCTION_VERIFIED':'ROLLBACK_VERIFIED'});
   return {status:livePrimary?'PRODUCTION_RELEASE_VERIFIED':'PRODUCTION_ROLLBACK_VERIFIED',officialReportSha256,databaseEpoch};
  }
  if(mode==='reconcile'){
   const entry=json(name) as StagingJournal;
   need(entry.releaseId===plan.releaseId&&entry.operation===plan.operation&&entry.project===host.provider.project&&
    entry.permitSha256===permitSha256&&utc(entry.requestedAt),'PRODUCTION_HOST_RECONCILE_JOURNAL_MISMATCH');
   if(entry.status==='STAGED_AND_BOUND'||routed.includes(entry.status))return {status:entry.status,deployment:entry.deployment};
   return reconcile(cli,host,plan,directory,name,entry);
  }
  need(!existsSync(name),'PRODUCTION_HOST_EXISTING_INTENT_RECONCILE_FIRST');
  assertActiveWindow(directory,plan);
  checkEarlierIntents(directory,plan,host,candidate);
  const bound={primary:readBound(directory,plan,'primary'),fallback:readBound(directory,plan,'fallback')};
  const reportSha256=releaseVerdict(plan,host,candidate,isStage(plan.operation)?'stage-preflight':'preflight');
  const witness=json(checkedFile(plan.databaseWitness,candidate));
  const artifact=isStage(plan.operation)?prebuilt(plan.artifact!.directory,candidate,plan.pair[slotFor(plan.operation)]):undefined;
  const packaging=artifact?checkedPackaging(plan,json(checkedFile(plan.artifact!.packaging,candidate))):undefined;
  if(artifact)need(artifact.inputSha256===plan.artifact!.inputSha256,'PRODUCTION_HOST_PREBUILT_INPUT_CHANGED');
  if(plan.operation==='stage-primary')need(bound.fallback,'PRODUCTION_HOST_BIND_FALLBACK_BEFORE_PRIMARY');
  if(packaging)await confirmPackaging(packaging,slotFor(plan.operation),host);
  const stageRuntime=artifact?checkedRuntime(plan,process.env):undefined;
  const remote=inspectRoute(cli,host,plan);
  ensureExclusiveInventory(remote,directory,plan);
  verifyServing(cli,host,remote,plan.predecessor);
  if(plan.operation!=='rollback')await health(host);
  const databaseEpoch=validateDatabaseWitness(plan,witness,bound);
  if(!isStage(plan.operation))requireUnappliedWitness(directory,plan,witness,'close',Date.now(),host.authorities);
  if(plan.operation!=='stage-fallback'){
   const initial=stageJournal(directory,plan,'fallback')?.predecessor;
   const expected=plan.operation==='rollback'&&plan.predecessor.deployment===bound.primary?.deployment
    ?{deployment:bound.primary.deployment,candidate:bound.primary.candidate}:initial;
   need(expected?.deployment===plan.predecessor.deployment&&expected.candidate===plan.predecessor.candidate,
    'PRODUCTION_HOST_CANONICAL_PREDECESSOR_OUTSIDE_RELEASE_PAIR');
   verifyExistingStage(cli,host,plan,'fallback',bound.fallback,plan.staged?.fallback.deployment);
   if(!artifact)verifyExistingStage(cli,host,plan,'primary',bound.primary,plan.staged?.primary.deployment);
  }
  const releaseCenterSha256=plan.operation==='rollback'&&!recovery?undefined:
   await dispatchIssueGate(host,directory,candidate,plan,plan.artifact,plan.operation==='stage-fallback');
  assertActiveWindow(directory,plan);
  need(validateDatabaseWitness(plan,witness,bound)===databaseEpoch,'PRODUCTION_HOST_EPOCH_CHANGED');
  if(!isStage(plan.operation))requireUnappliedWitness(directory,plan,witness,'close',Date.now(),host.authorities);
  const now=Date.now();
  need(now<Date.parse(plan.lease.expiresAt),'PRODUCTION_HOST_LEASE_EXPIRED_BEFORE_EXECUTION');
  const nonce=artifact?randomBytes(32).toString('hex'):undefined;
  const expiresAt=artifact?new Date(Math.min(Date.parse(plan.lease.expiresAt),now+90*60_000)).toISOString():undefined;
  const entry:StagingJournal={releaseId:plan.releaseId,operation:plan.operation,permitSha256,releaseCenterSha256,recoverySha256:recovery?.sha256,project:host.provider.project,pair:plan.pair,
   predecessor:plan.predecessor,requestedAt:new Date(now).toISOString(),status:'REQUESTED',nonce,expiresAt,databaseEpoch,
   leaseReference:plan.lease.reference,leaseExpiresAt:plan.lease.expiresAt,
   archiveSha256:plan.artifact?.archiveSha256,inputSha256:artifact?.inputSha256,
   ...(packaging&&{packaging:{run:packaging.run,artifactId:packaging.artifactId}})};
  const sent=dispatchRecorded(()=>writeFileSync(name,JSON.stringify(entry)+'\n',{flag:'wx',flush:true}),()=>{
   if(artifact&&packaging)cli(stageCommand(plan,nonce!,packaging),{cwd:artifact.directory,timeout:240_000,additionalEnv:{...stageRuntime,
    SMARTKPI_RELEASE_OBSERVATION_CHALLENGE:nonce!,SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT:expiresAt!}});
   else cli(routeCommand(plan),{timeout:45_000});
  });
  if(!sent)return {status:'PROVIDER_OUTCOME_UNCONFIRMED',operation:plan.operation,releaseId:plan.releaseId,officialReportSha256:reportSha256};
  return await reconcile(cli,host,plan,directory,name,entry);
 });
}

if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{
  const result=await main(process.argv.slice(2));
  console.log(JSON.stringify(result));
  if(/UNCONFIRMED|AWAITING_BINDING|UNHEALTHY|BLOCKED|EXPIRED/.test(result.status))process.exitCode=1;
 }catch(error){
  const code=error instanceof Error&&/^PRODUCTION_HOST_[A-Z_]+$/.test(error.message)?error.message:'PRODUCTION_HOST_REQUEST_REFUSED';
  console.error(JSON.stringify({status:'BLOCKED',code}));
  process.exitCode=1;
 }
}
