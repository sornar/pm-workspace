import {releasePrecheck} from '../src/domain/release-center.ts';
import {issueList,semanticVersion} from '../src/domain/release-validation.ts';
import {identifier} from '../src/domain/validation.ts';
import type {State} from '../src/domain/model.ts';
import {checkedRuntime,need,sha256,type Binding,type Permit} from './production-host.ts';
import {PostgresStateStore} from './postgres-state.ts';

type Plan=Pick<Permit,'provider'|'releaseId'|'pair'|'lease'>;
export type CenterScope={version:string;issueIds:string[];actorId:string;proofSha256?:string};
export function releaseSelection(plan:Plan,version:string){
 const center=(plan as Plan&{releaseCenter?:CenterScope}).releaseCenter;
 need(center&&center.version===semanticVersion(version),'PRODUCTION_HOST_RELEASE_VERSION_REQUIRED');
 const selection={releaseId:plan.releaseId,pair:[plan.pair.primary,plan.pair.fallback],version,
  issueIds:issueList(center.issueIds).sort(),actorId:identifier(center.actorId)};
 return {selection,digest:sha256(JSON.stringify(selection))};
}

// Called under the operator lock with verified slot credentials. Re-read while the
// native fence is closed so reports made during Stage can still block promotion.
export async function checkReleaseIssues(plan:Plan,version:string,prior:unknown[],read:()=>Promise<State>){
 const {selection,digest}=releaseSelection(plan,version);
 need(prior.every(h=>h===digest),'PRODUCTION_HOST_RELEASE_SELECTION_CHANGED');
 const check=releasePrecheck(await read(),{version,commit:plan.pair.primary,issueIds:selection.issueIds});
 need(!check.blockers.length,'PRODUCTION_HOST_CRITICAL_ISSUE');
 need(Date.now()<Date.parse(plan.lease.expiresAt),'PRODUCTION_HOST_RELEASE_SELECTION_EXPIRED');
 return digest;
}
export async function readIssueGate(plan:Plan,version:string,previous:unknown[],writers:Binding['writers']){
 const scope=process.env.WORKSPACE_SCOPE_ID;
 need(scope&&sha256(scope)===plan.provider.scopeSha256,'PRODUCTION_HOST_WORKSPACE_SCOPE_REQUIRED');
 const runtime=checkedRuntime({provider:plan.provider,artifact:{writers}},process.env);
 return checkReleaseIssues(plan,version,previous,async()=>{
  const db=new PostgresStateStore(runtime.SUPABASE_DB_URL,scope);
  try{return await db.load();}finally{await db.close();}
 });
}
