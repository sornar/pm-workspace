import {createHash,createPublicKey,verify} from 'node:crypto';
import {stripVTControlCharacters} from 'node:util';

export const stores={workspace:'SUPABASE_DB_URL',kpi:'SUPABASE_KPI_DB_URL',ingress:'SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL'} as const;
export type Store=keyof typeof stores;
export type Slot='primary'|'fallback';
export type Operation='stage-primary'|'stage-fallback'|'promote'|'rollback';
export type Provider={project:string;projectName:string;team:string;teamId:string;domain:string;region:string;databaseProject:string;databasePooler:string;scopeSha256:string};
export type EvidenceFile={file:string;sha256:string};
export type Immutable={deployment:string;candidate:string};
type Writer={store:Store;identitySha256:string};
export type Artifact={directory:string;inputSha256:string;archiveSha256:string;packaging:EvidenceFile;writers:Writer[]};
export type Packaging={candidate:string;tree:string;ref:string;toolingCommit:string;packagerSha256:string;run:string;attempt:number;artifactId:number;artifactSha256:string;archiveSha256:string};
export type Permit={
 schema:'smartkpi.production-host-permit.v1';operation:Operation;releaseId:string;provider:Provider;
 pair:Record<Slot,string>;predecessor:Immutable;lease:{reference:string;operator:string;startsAt:string;expiresAt:string};
 verification:{candidateRepo:string;manifest:EvidenceFile;bundle:EvidenceFile;hostedCi:EvidenceFile};
 databaseWitness:EvidenceFile;artifact?:Artifact;staged?:Record<Slot,Immutable>;
};
export type PermitScope=Pick<Permit,'releaseId'|'provider'|'pair'|'predecessor'|'lease'|'verification'|'databaseWitness'>;
export type Authority={keyId:string;publicKeyPem:string;operations:string[]};
export type Binding={deployment:string;candidate:string;archiveSha256:string;writers:Writer[];host?:string};
export type RouteHealthFailure={
 path:'/api/health'|'/api/ready';
 reason:'TIMEOUT'|'TRANSPORT'|'HTTP_STATUS'|'CONTENT_TYPE'|'INVALID_JSON'|'NOT_OK'|'HEALTH_MODE'|'BODY_READ';
 httpStatus?:number;
};
export type Journal={
 releaseId:string;operation:Operation;permitSha256:string;project:string;pair:Record<Slot,string>;predecessor:Immutable;requestedAt:string;
 status:'REQUESTED'|'READY_AWAITING_BINDING'|'STAGED_AND_BOUND'|'ROUTED_UNHEALTHY'|'ROUTE_VERIFIED'|'PRODUCTION_VERIFIED'|'ROLLBACK_VERIFIED';nonce?:string;deployment?:string;
 archiveSha256?:string;inputSha256?:string;verifiedAt?:string;expiresAt?:string;databaseEpoch?:number;packaging?:Pick<Packaging,'run'|'artifactId'>;
 releaseCenterSha256?:string;recoverySha256?:string;leaseReference?:string;leaseExpiresAt?:string;probeAttemptedAt?:string;routeHealthFailures?:RouteHealthFailure[];
};

const slots=['fallback','primary'] as const;
const ops=['stage-fallback','stage-primary','promote','rollback'];
const laneNames=['auth','automation','bau','classic','google_groups','limiter','period','scim','team','workspace'];
const hex40=/^[a-f0-9]{40}$/;
const hex64=/^[a-f0-9]{64}$/;
export const deploymentId=/^dpl_[A-Za-z0-9]+$/;
export const deploymentHost=/^[a-z0-9][a-z0-9-]+\.vercel\.app$/;
export const utc=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
export const sha256=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
export function need(ok:unknown,code:string):asserts ok {if(!ok)throw new Error(code);}
export const slotFor=(operation:Operation):Slot=>['stage-fallback','rollback'].includes(operation)?'fallback':'primary';
export const isStage=(operation:Operation)=>operation==='stage-primary'||operation==='stage-fallback';
const text=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=4096;
const evidence=(ref:EvidenceFile)=>!!ref&&text(ref.file)&&hex64.test(ref.sha256);
const writers=(items:Writer[])=>Array.isArray(items)&&items.length===3&&
 items.every(x=>x&&Object.hasOwn(stores,x.store)&&hex64.test(x.identitySha256))&&
 new Set(items.map(x=>x.store)).size===3&&new Set(items.map(x=>x.identitySha256)).size===3;

export function readAuthorizedPayload(input:unknown,authorities:readonly Authority[]){
 const outer=input as {keyId:string;signature:string;payload:string};
 need(outer&&typeof outer.payload==='string'&&Buffer.byteLength(outer.payload)<=128*1024&&typeof outer.signature==='string','PRODUCTION_HOST_SIGNED_PERMIT_REQUIRED');
 const matching=authorities.filter(row=>row.keyId===outer.keyId);
 need(matching.length===1,'PRODUCTION_HOST_AUTHORITY_UNKNOWN');
 const bytes=Buffer.from(outer.signature,'base64');
 const key=createPublicKey(matching[0].publicKeyPem);
 need(bytes.length===64&&bytes.toString('base64')===outer.signature&&key.asymmetricKeyType==='ed25519'&&
  verify(null,Buffer.from(outer.payload),key,bytes),'PRODUCTION_HOST_SIGNATURE_INVALID');
 const payload=JSON.parse(outer.payload) as {operation?:string};
 need(payload?.operation&&matching[0].operations.includes(payload.operation),'PRODUCTION_HOST_AUTHORITY_OPERATION_MISMATCH');
 return {payload,permitSha256:sha256(outer.payload)};
}

export function requirePermitScope(plan:PermitScope,provider:Provider,at:number,historical:boolean){
 const expiry=Date.parse(plan?.lease?.expiresAt);
 need(/^[a-f0-9]{8,32}$/.test(plan.releaseId)&&Object.entries(provider).every(([k,v])=>plan.provider?.[k as keyof Provider]===v)&&
  slots.every(slot=>hex40.test(plan.pair?.[slot]))&&plan.pair.primary!==plan.pair.fallback&&
  deploymentId.test(plan.predecessor?.deployment)&&hex40.test(plan.predecessor?.candidate)&&
  utc(plan.lease?.startsAt)&&utc(plan.lease.expiresAt)&&Date.parse(plan.lease.startsAt)<expiry&&Date.parse(plan.lease.startsAt)<=at&&
  (historical||at<expiry)&&text(plan.lease.reference)&&text(plan.lease.operator)&&
  text(plan.verification?.candidateRepo)&&[plan.verification?.manifest,plan.verification?.bundle,plan.verification?.hostedCi,plan.databaseWitness].every(evidence),
 'PRODUCTION_HOST_EXACT_SCOPED_LEASE_REQUIRED');
}

export function readPermit(input:unknown, provider:Provider, authorities:readonly Authority[], at=Date.now(), historical=false){
 const {payload,permitSha256}=readAuthorizedPayload(input,authorities);
 const plan=payload as Permit;
 need(plan?.schema==='smartkpi.production-host-permit.v1'&&ops.includes(plan.operation),'PRODUCTION_HOST_EXACT_SCOPED_LEASE_REQUIRED');
 requirePermitScope(plan,provider,at,historical);
 if(isStage(plan.operation))need(plan.artifact&&text(plan.artifact.directory)&&hex64.test(plan.artifact.archiveSha256)&&
   hex64.test(plan.artifact.inputSha256)&&evidence(plan.artifact.packaging)&&writers(plan.artifact.writers)&&!plan.staged,
  'PRODUCTION_HOST_EXACT_PRODUCTION_ARTIFACT_REQUIRED');
 else need(!plan.artifact&&slots.every(slot=>deploymentId.test(plan.staged?.[slot]?.deployment??'')&&plan.staged?.[slot].candidate===plan.pair[slot])&&
  plan.staged?.primary.deployment!==plan.staged?.fallback.deployment,'PRODUCTION_HOST_IMMUTABLE_STAGED_PAIR_REQUIRED');
 return {plan,permitSha256};
}

export function checkedPackaging(plan:Permit,input:unknown){
 const proof=input as Packaging;
 need(isStage(plan.operation)&&proof?.candidate===plan.pair[slotFor(plan.operation)]&&
  hex40.test(proof.tree)&&/^refs\/heads\/sornar\/dev\/release\/[a-zA-Z0-9_./-]+$/.test(proof.ref)&&
  hex40.test(proof.toolingCommit)&&hex64.test(proof.packagerSha256)&&/^[1-9]\d*$/.test(proof.run)&&
  Number.isSafeInteger(proof.attempt)&&proof.attempt>0&&Number.isSafeInteger(proof.artifactId)&&proof.artifactId>0&&
  hex64.test(proof.artifactSha256)&&proof.archiveSha256===plan.artifact?.archiveSha256,'PRODUCTION_HOST_EXACT_PACKAGING_PROOF_REQUIRED');
 return proof;
}

export function freshDatabaseWitness(plan:Pick<Permit,'releaseId'|'operation'|'provider'|'lease'>,input:unknown,at:number){
 const row=input as {schema:string;releaseId:string;operation:Operation;phase:string;epoch:number;databaseProject:string;scopeSha256:string;
  database:string;sessionUser:string;effectiveUser:string;activeDeployment?:string|null;cutoff?:{epoch:number;highWater:number;closedAt:string};
  observedAt:string;legacyWritesPreserved?:boolean;writers: Array<Writer&{deployment?:string;oid:string;eligible:boolean;slot:Slot;activatedEpoch?:number|null;passwordExpiresAt:string}>;
  unresolvedAdmissions?:number;unresolvedDispatches?:number;lanes?:Array<{lane:string;held:boolean}>};
 need(row?.schema==='smartkpi.production-host-database-witness.v1'&&row.releaseId===plan.releaseId&&row.operation===plan.operation&&
  row.databaseProject===plan.provider.databaseProject&&row.scopeSha256===plan.provider.scopeSha256&&row.database==='postgres'&&
  row.sessionUser==='postgres'&&row.effectiveUser==='pm_cutover_owner'&&Number.isSafeInteger(row.epoch)&&row.epoch>=0&&utc(row.observedAt)&&
  Date.parse(row.observedAt)>=Date.parse(plan.lease.startsAt)&&Date.parse(row.observedAt)<=at&&at-Date.parse(row.observedAt)<=5*60_000&&
  Array.isArray(row.writers)&&row.writers.length===6&&row.writers.every(x=>x&&/^[1-9]\d{0,9}$/.test(x.oid)&&
   Number(x.oid)<=4294967295&&((plan.operation==='rollback'&&x.slot==='primary'&&x.eligible===false)||
    (x.eligible===true&&utc(x.passwordExpiresAt)&&Date.parse(x.passwordExpiresAt)>=Date.parse(plan.lease.expiresAt))))&&
  new Set(row.writers.map(x=>x.oid)).size===6&&new Set(row.writers.map(x=>x.identitySha256)).size===6&&
  slots.every(slot=>writers(row.writers.filter(writer=>writer.slot===slot))),
 'PRODUCTION_HOST_FRESH_DATABASE_SCOPE_REQUIRED');
 return row;
}

export function validateDatabaseWitness(plan:Permit,input:unknown,bound:Partial<Record<Slot,Binding>>,at=Date.now()){
 const row=freshDatabaseWitness(plan,input,at);
 if(isStage(plan.operation)){
  const slot=slotFor(plan.operation);
  const incumbent=(row.phase==='compatibility'&&row.epoch===0&&row.activeDeployment===null&&row.legacyWritesPreserved===true)||
   (row.phase==='open'&&row.epoch>0&&row.activeDeployment===plan.predecessor.deployment);
  need(incumbent&&row.writers.every(x=>x.activatedEpoch===null)&&
   plan.artifact?.writers.every(writer=>row.writers.some(x=>x.slot===slot&&x.store===writer.store&&x.identitySha256===writer.identitySha256)),
  'PRODUCTION_HOST_PREPARED_STAGE_DATABASE_REQUIRED');
  return row.epoch;
 }
 const primaryActivation=row.writers.find(writer=>writer.slot==='primary')?.activatedEpoch;
 if(primaryActivation!=null)need(plan.operation==='rollback'&&row.epoch===primaryActivation&&plan.predecessor.deployment===bound.primary?.deployment,
  'PRODUCTION_HOST_ROLLBACK_PREDECESSOR_WRONG');
 const cutoff=row.cutoff;
 need(row.phase==='closed'&&row.activeDeployment===null&&
  cutoff?.epoch===row.epoch&&Number.isSafeInteger(cutoff.highWater)&&cutoff.highWater>=0&&utc(cutoff.closedAt)&&
  Date.parse(cutoff.closedAt)>=Date.parse(plan.lease.startsAt)&&Date.parse(cutoff.closedAt)<=Date.parse(row.observedAt)&&
  row.unresolvedAdmissions===0&&row.unresolvedDispatches===0&&
  row.lanes?.length===laneNames.length&&laneNames.every(l=>row.lanes!.some(x=>x.lane===l&&x.held===false))&&slots.every(slot=>{
   const binding=bound[slot];
   return binding&&binding.deployment===plan.staged?.[slot].deployment&&binding.candidate===plan.pair[slot]&&writers(binding.writers)&&
    binding.writers.every(w=>row.writers.some(x=>x.slot===slot&&x.deployment===binding.deployment&&x.store===w.store&&x.identitySha256===w.identitySha256&&
     x.activatedEpoch===(slot==='primary'?primaryActivation:null)));
  }), 'PRODUCTION_HOST_CLOSED_RECONCILED_FENCE_REQUIRED');
 return row.epoch;
}

export function validateOpenedDatabaseWitness(plan:Permit,input:unknown,bound:Partial<Record<Slot,Binding>>,journal:Journal,at=Date.now()){
 const row=freshDatabaseWitness(plan,input,at),target=slotFor(plan.operation);
 need(!isStage(plan.operation)&&['ROUTE_VERIFIED','PRODUCTION_VERIFIED','ROLLBACK_VERIFIED'].includes(journal.status)&&utc(journal.verifiedAt)&&
  Date.parse(row.observedAt)>=Date.parse(journal.verifiedAt!)&&
  Number.isSafeInteger(journal.databaseEpoch)&&row.phase==='open'&&row.epoch===journal.databaseEpoch!+1&&row.activeDeployment===plan.staged?.[target].deployment&&
  slots.every(slot=>{
   const binding=bound[slot];
   return binding&&binding.deployment===plan.staged?.[slot].deployment&&binding.candidate===plan.pair[slot]&&writers(binding.writers)&&
    binding.writers.every(w=>row.writers.some(x=>x.slot===slot&&x.deployment===binding.deployment&&x.store===w.store&&x.identitySha256===w.identitySha256&&
     (slot===target?x.activatedEpoch===row.epoch:x.activatedEpoch===null||
      (target==='fallback'&&x.activatedEpoch===journal.databaseEpoch))));
  }),'PRODUCTION_HOST_REOPENED_GENERATION_REQUIRED');
 return row.epoch;
}

export function checkedRuntime(plan:Pick<Permit,'provider'>&{artifact?:Pick<Artifact,'writers'>},env:Readonly<Record<string,string|undefined>>){
 const staged=plan.artifact;
 need(staged,'PRODUCTION_HOST_STAGE_ARTIFACT_MISSING');
 const passwords=new Set<string>(),logins=new Set<string>();
 const values:Record<string,string>={};
 for(const writer of staged.writers){
  const name=stores[writer.store];
  const raw=env[name];
  let url:URL;
  try{url=new URL(raw??'');}catch{throw new Error('PRODUCTION_HOST_RUNTIME_CUSTODY_INVALID');}
  const [login,project,...extra]=url.username.split('.');
  need(url.protocol==='postgresql:'&&url.hostname===plan.provider.databasePooler&&
   url.port==='6543'&&url.pathname==='/postgres'&&project===plan.provider.databaseProject&&extra.length===0&&
   /^[a-z_][a-z0-9_]{0,62}$/.test(login)&&hex64.test(url.password)&&!url.search&&!url.hash&&!passwords.has(url.password)&&!logins.has(login)&&
   sha256(JSON.stringify([writer.store,'postgres',login]))===writer.identitySha256,'PRODUCTION_HOST_RUNTIME_CUSTODY_INVALID');
  values[name]=raw!;
  passwords.add(url.password);
  logins.add(login);
 }
 return values;
}

export function stageCommand(plan:Permit, nonce:string, packaging:Pick<Packaging,'run'|'artifactId'>){
 need(isStage(plan.operation)&&plan.artifact&&hex64.test(nonce)&&/^[1-9]\d*$/.test(packaging.run)&&
  Number.isSafeInteger(packaging.artifactId)&&packaging.artifactId>0,'PRODUCTION_HOST_STAGE_COMMAND_INVALID');
 const slot=slotFor(plan.operation);
 return ['deploy','--prebuilt','--archive=tgz','--prod','--skip-domain','--yes','--non-interactive',
  '--project',plan.provider.project,'--regions',plan.provider.region,
  '--meta','smartkpiCandidate='+plan.pair[slot],'--meta','smartkpiArchiveSha256='+plan.artifact.archiveSha256,
  '--meta','smartkpiPairSlot='+slot,'--meta','smartkpiNormalizedInputSha256='+plan.artifact.inputSha256,
  '--meta','smartkpiPackagingRun='+packaging.run,'--meta','smartkpiPackagingArtifact='+packaging.artifactId,
  '--meta','smartkpiObservation='+nonce,
  ...[...Object.values(stores),'SMARTKPI_RELEASE_OBSERVATION_CHALLENGE','SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT'].flatMap(x=>['--env',x])];
}

export function routeCommand(plan:Permit){
 const slot=slotFor(plan.operation),id=plan.staged?.[slot].deployment;
 need(!isStage(plan.operation)&&id&&deploymentId.test(id)&&id!==plan.predecessor.deployment,'PRODUCTION_HOST_ROUTE_COMMAND_INVALID');
 return ['promote',id,'--timeout=20s','--non-interactive'];
}

export function stageProbeNeedsDispatch(plan:Permit,journal:Journal,at=Date.now()){
 return isStage(plan.operation)&&journal.operation===plan.operation&&journal.releaseId===plan.releaseId&&
  journal.leaseReference===plan.lease.reference&&journal.leaseExpiresAt===plan.lease.expiresAt&&!journal.probeAttemptedAt&&
  utc(journal.requestedAt)&&utc(journal.expiresAt)&&Date.parse(plan.lease.startsAt)<=at&&Date.parse(journal.requestedAt)<=at&&
  at<Date.parse(plan.lease.expiresAt)&&at<Date.parse(journal.expiresAt!);
}

const headerValue=(value:string)=>value.length>0&&value.length<=512&&[...value].every(character=>{
 const code=character.charCodeAt(0);
 return code>=33&&code<=126;
});

export function selectExistingProjectStageCredential(input:unknown,provider:Provider,at=Date.now()){
 const project=input as {id:string;name:string;accountId:string;autoAssignCustomDomains:boolean;ssoProtection?:{deploymentType:string};
  protectionBypass?:Record<string,{scope:string;expiresAt?:number|null;revoked?:boolean|null}>};
 if(project?.id!==provider.project||project.name!==provider.projectName||project.accountId!==provider.teamId||
    project.autoAssignCustomDomains!==false||project.ssoProtection?.deploymentType!=='all_except_custom_domains')return;
 const bypass=project.protectionBypass;
 if(!bypass||typeof bypass!=='object'||Array.isArray(bypass))return;
 const entries=Object.entries(bypass).filter(([,entry])=>entry?.scope==='automation-bypass'&&
  (entry.revoked==null||entry.revoked===false)&&(entry.expiresAt==null||(Number.isFinite(entry.expiresAt)&&entry.expiresAt>at)));
 if(entries.length===1&&headerValue(entries[0][0]))return entries[0][0];
}

export function protectedStageProbeRequest(stage:{id:string;url:string},provider:Provider,secret:string){
 need(deploymentId.test(stage.id)&&deploymentHost.test(stage.url)&&stage.url!==provider.domain&&headerValue(secret),
  'PRODUCTION_HOST_STAGE_PROBE_TARGET_INVALID');
 const url='https://'+stage.url+'/api/health';
 const options={method:'GET',headers:{'x-vercel-protection-bypass':secret},redirect:'manual',credentials:'omit',cache:'no-store'} as const;
 return {url,options};
}

export function promotionIsTerminal(stdout:string,stderr:string,version:string,projectName:string,live:{id:string;url:string}){
 const prefix=(line:string)=>line.trim().replace(/^>\s*/,'');
 const banners=[`Vercel CLI ${version}`,`Checking promotion status of ${projectName}…`];
 const lines=stripVTControlCharacters(stdout+'\n'+stderr).split(/\r?\n/).map(prefix).filter(line=>line&&!banners.includes(line));
 if(lines.length!==1)return false;
 const outcome=lines[0].replace(/[.!]$/,'').toLowerCase();
 if(outcome==='no deployment promotion in progress'||outcome===`no deployment promotion in progress for ${projectName}`)return true;
 return deploymentId.test(live.id)&&deploymentHost.test(live.url)&&
  lines[0]===`Success! ${projectName} was promoted to ${live.url} (${live.id})`;
}

export function checkedStagedDeployment(raw:unknown,plan:Permit,journal:Journal){
 const row=raw as {id:string;url:string;target:string;readyState:string;projectId:string;regions:string[];createdAt:number;projectSettings?:{rootDirectory?:string};meta:Record<string,string>};
 const slot=slotFor(plan.operation);
 need(plan.artifact&&journal.nonce&&journal.packaging&&row?.target==='production'&&row.readyState==='READY'&&row.projectId===plan.provider.project&&
  deploymentId.test(row.id)&&deploymentHost.test(row.url)&&row.url!==plan.provider.domain&&
  row.createdAt>=Date.parse(journal.requestedAt)&&
  row.regions?.length===1&&row.regions[0]===plan.provider.region&&(!row.projectSettings?.rootDirectory||row.projectSettings.rootDirectory==='.')&&
  row.meta?.smartkpiObservation===journal.nonce&&row.meta.smartkpiCandidate===plan.pair[slot]&&row.meta.smartkpiPairSlot===slot&&
  row.meta.smartkpiArchiveSha256===plan.artifact.archiveSha256&&row.meta.smartkpiNormalizedInputSha256===plan.artifact.inputSha256&&
  row.meta.smartkpiPackagingRun===journal.packaging.run&&row.meta.smartkpiPackagingArtifact===String(journal.packaging.artifactId),
 'PRODUCTION_HOST_PROVIDER_STAGE_IDENTITY_INVALID');
 return {id:row.id,url:row.url};
}

export function matchingRuntimeObservation(raw:unknown,plan:Permit,journal:Journal,id:string,url:string,at=Date.now()){
 const row=raw as {schema:string;event:string;projectId:string;deploymentId:string;hostname:string;target:string;buildSha:string;
  workspaceScopeSha256:string;challenge:string;observedAt:string;bindings:Array<Writer&{tls:string}>};
 return row?.schema==='smartkpi.staged-runtime-binding-observation.v1'&&row.event==='staged-runtime-binding'&&
  row.projectId===plan.provider.project&&row.deploymentId===id&&row.hostname===url&&row.target==='production'&&
  row.buildSha===plan.pair[slotFor(plan.operation)]&&row.workspaceScopeSha256===plan.provider.scopeSha256&&row.challenge===journal.nonce&&
  utc(row.observedAt)&&utc(journal.expiresAt)&&Date.parse(row.observedAt)>=Date.parse(journal.requestedAt)&&
  Date.parse(row.observedAt)<=at&&Date.parse(row.observedAt)<Date.parse(journal.expiresAt!)&&
  writers(row.bindings)&&!!plan.artifact?.writers.every(expected=>row.bindings.some(actual=>actual.store===expected.store&&
   actual.identitySha256===expected.identitySha256&&['TLSv1.2','TLSv1.3'].includes(actual.tls)));
}

export function dispatchRecorded(writeIntent:()=>void,dispatch:()=>void){
 writeIntent();
 try{dispatch();return true;}catch{return false;}
}

export function verdict(report:unknown,primary:string,mode:'stage-preflight'|'preflight'|'enforce'){
 const row=report as {schema:string;mode:string;provenance?:{pass:boolean;gitCommitSha:string};trustedEvidence?:{pass:boolean};hostedCi?:{pass:boolean};
  evidenceMatrix?:{pass:boolean};stageEvidenceReady?:boolean;readyToPromote?:boolean;releaseReady?:boolean};
 return row?.schema==='smartkpi.release-verification.v4'&&row.mode===mode&&row.provenance?.gitCommitSha===primary&&
  row.provenance.pass===true&&row.trustedEvidence?.pass===true&&row.hostedCi?.pass===true&&row.evidenceMatrix?.pass===true&&
  (mode==='stage-preflight'?row.stageEvidenceReady===true&&row.readyToPromote===false&&row.releaseReady===false:
   mode==='preflight'?row.readyToPromote===true&&row.releaseReady===false:row.releaseReady===true&&row.readyToPromote===false);
}
