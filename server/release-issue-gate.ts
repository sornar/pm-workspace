import {criticalReleaseBlockers} from '../src/domain/issue-release.ts';
import {actorScope,workspaceAdmin} from '../src/domain/access.ts';
import {releasePrecheck} from '../src/domain/release-center.ts';
import {issueList,semanticVersion} from '../src/domain/release-validation.ts';
import {identifier} from '../src/domain/validation.ts';
import type {State} from '../src/domain/model.ts';
import {checkedRuntime,need,sha256,type Binding,type EvidenceFile,type Permit} from './production-host.ts';
import {PostgresStateStore} from './postgres-state.ts';

type Plan=Pick<Permit,'provider'|'releaseId'|'pair'|'lease'>&{releaseCenter?:CenterScope};
export type CenterScope={version:string;issueIds:string[];actorId:string;proofSha256?:string;observationPermit?:unknown;recovery?:EvidenceFile};
export function releaseSelection(plan:Plan,version:string){
 const center=(plan as Plan&{releaseCenter?:CenterScope}).releaseCenter;
 need(center&&center.version===semanticVersion(version),'PRODUCTION_HOST_RELEASE_VERSION_REQUIRED');
 const selection={releaseId:plan.releaseId,pair:[plan.pair.primary,plan.pair.fallback],version,
  issueIds:issueList(center.issueIds).sort(),actorId:identifier(center.actorId),...(center.recovery&&{recoverySha256:center.recovery.sha256})};
 return {selection,digest:sha256(JSON.stringify(selection))};
}

export function verifyReleaseActor(state:State,actorId:string){
 const member=state.members.find(m=>m.active&&m.id===actorId);
 need(member&&workspaceAdmin(actorScope(state.access,member)),'RELEASE_DELIVERY_ACTOR');
}

// Called under the operator lock with verified slot credentials. Re-read while the
// native fence is closed so reports made during Stage can still block promotion.
export async function checkReleaseIssues(plan:Plan,version:string,prior:unknown[],read:()=>Promise<State>,fallbackVersion?:string){
 const {selection,digest}=releaseSelection(plan,version);
 need(prior.every(h=>h===digest),'PRODUCTION_HOST_RELEASE_SELECTION_CHANGED');
 const state=await read();
 verifyReleaseActor(state,selection.actorId);
 need(Boolean(fallbackVersion)===Boolean(selection.recoverySha256),'RECOVERY_EVIDENCE_REQUIRED');
 const check=fallbackVersion?{blockers:criticalReleaseBlockers(state,semanticVersion(fallbackVersion),[])}:
  releasePrecheck(state,{version,commit:plan.pair.primary,issueIds:selection.issueIds});
 need(!check.blockers.length,'PRODUCTION_HOST_CRITICAL_ISSUE');
 need(Date.now()<Date.parse(plan.lease.expiresAt),'PRODUCTION_HOST_RELEASE_SELECTION_EXPIRED');
 return digest;
}
export async function readIssueGate(plan:Plan,version:string,previous:unknown[],writers:Binding['writers'],fallbackVersion?:string){
 const scope=process.env.WORKSPACE_SCOPE_ID;
 need(scope&&sha256(scope)===plan.provider.scopeSha256,'PRODUCTION_HOST_WORKSPACE_SCOPE_REQUIRED');
 const workspace=writers.filter(writer=>writer.store==='workspace');
 need(workspace.length===1,'PRODUCTION_HOST_RELEASE_WRITER_BINDING_REQUIRED');
 const runtime=checkedRuntime({provider:plan.provider,artifact:{writers:workspace}},
  {SUPABASE_DB_URL:process.env.SMARTKPI_ISSUE_GATE_DB_URL});
 return checkReleaseIssues(plan,version,previous,async()=>{
  const db=new PostgresStateStore(runtime.SUPABASE_DB_URL,scope);
  try{return await db.load();}finally{await db.close();}
 },fallbackVersion);
}
