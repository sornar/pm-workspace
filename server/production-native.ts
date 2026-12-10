import {randomBytes} from 'node:crypto';
import type {PoolClient} from 'pg';
import {deploymentId,need,readAuthorizedPayload,sha256,stores,utc,
 type Authority,type Immutable,type Journal,type Permit,type Provider,type Slot,type Store} from './production-host.ts';

const actions=['native-close-primary','native-reopen-primary','native-close-fallback','native-reopen-fallback'] as const;
export const nativeLanes=['auth','automation','bau','classic','google_groups','limiter','period','scim','team','workspace'];
const slots=['primary','fallback'] as const;
const hash40=/^[a-f0-9]{40}$/;
const hash64=/^[a-f0-9]{64}$/;
const loginName=/^[a-z_][a-z0-9_]{0,62}$/;
const validOid=(oid:string)=>/^[1-9]\d{0,9}$/.test(oid)&&Number(oid)<=4294967295;
const validText=(value:unknown)=>typeof value==='string'&&value.trim().length>0&&value.length<=4096;
export const nativeReleaseLock=(scopeSha256:string)=>'smartkpi:production-native-release:'+scopeSha256;
export const nativeOutboxLock='pm_cutover:outbox_egress';
export type NativeAction=typeof actions[number];
type Writer={store:Store;login:string;oid:string;identitySha256:string};
type Cohort=Immutable&{writers:Writer[]};
type Transaction=Pick<PoolClient,'query'>;
export type NativePermit=Pick<Permit,'releaseId'|'provider'|'pair'|'lease'|'verification'>&{
 schema:'smartkpi.production-native-permit.v1';operation:NativeAction;operatorLogin:string;writerValidThrough:string;
 baseEpoch:number;fenceEpoch:number;predecessor:Cohort;staged:Record<Slot,Cohort>;
 existingFence?:{canonical:Immutable;cutoff:Cutoff};
};
type Authorization={plan:NativePermit;permitSha256:string};
type State={phase:string;epoch:number;scope:string|null;deployment:string|null};
export type Cutoff={epoch:number;highWater:number;closedAt:string};
type Registered=Writer&{deployment:string;scope:string;activatedEpoch:number|null};
type WriterStatus={oid:string;eligible:boolean;expiresAt:string|null};
export type NativeIntent={schema:'smartkpi.production-native-intent.v1';permitSha256:string;operation:NativeAction;releaseId:string;
 project:string;databaseProject:string;expectedEpoch:number;requestedAt:string;attemptNonce:string;
 stagedPreviouslyRegistered:boolean;cutoff:Cutoff|null};
export type NativeWitness={schema:'smartkpi.production-host-database-witness.v1';releaseId:string;operation:'promote'|'rollback';
 databaseProject:string;scopeSha256:string;database:string;sessionUser:string;effectiveUser:string;phase:'open'|'closed';epoch:number;
 activeDeployment:string|null;cutoff:Cutoff|null;observedAt:string;unresolvedAdmissions:number;unresolvedDispatches:number;
 lanes:Array<{lane:string;held:boolean}>;writers:Array<{slot:Slot;store:Store;oid:string;deployment:string;activatedEpoch:number|null;
 identitySha256:string;eligible:boolean;passwordExpiresAt:string|null}>};

function isClose(action:NativeAction){return action==='native-close-primary'||action==='native-close-fallback';}
export function nativeSlot(action:NativeAction):Slot{return action.endsWith('fallback')?'fallback':'primary';}
export function nativeIncumbent(plan:NativePermit):Cohort{
 return plan.fenceEpoch===plan.baseEpoch?plan.predecessor:plan.staged.primary;
}
export function expectedNativeCanonical(plan:NativePermit):Immutable{
 return isClose(plan.operation)?plan.existingFence?.canonical??nativeIncumbent(plan):plan.staged[nativeSlot(plan.operation)];
}

export function requireNativeReopenRoute(plan:NativePermit,input:unknown,
 live:{observedAt:string;canonical:Immutable;healthy:boolean},at=Date.now()){
 const journal=input as Journal;
 const slot=nativeSlot(plan.operation);
 const operation=slot==='primary'?'promote':'rollback';
 const target=plan.staged[slot];
 const allowedPredecessors=[nativeIncumbent(plan)];
 if(slot==='fallback'&&plan.fenceEpoch===plan.baseEpoch)allowedPredecessors.push(plan.staged.primary);
 currentLease(plan,at);
 need(!isClose(plan.operation)&&journal?.status==='ROUTE_VERIFIED'&&journal.releaseId===plan.releaseId&&
  journal.operation===operation&&journal.project===plan.provider.project&&hash64.test(journal.permitSha256)&&
  journal.leaseReference===plan.lease.reference&&journal.leaseExpiresAt===plan.lease.expiresAt&&
  journal.pair?.primary===plan.pair.primary&&journal.pair.fallback===plan.pair.fallback&&
  journal.deployment===target.deployment&&journal.databaseEpoch===plan.fenceEpoch&&
  allowedPredecessors.some(item=>item.deployment===journal.predecessor?.deployment&&item.candidate===journal.predecessor?.candidate)&&
  utc(journal.requestedAt)&&utc(journal.verifiedAt)&&Date.parse(journal.requestedAt)>=Date.parse(plan.lease.startsAt)&&
  Date.parse(journal.verifiedAt!)>=Date.parse(journal.requestedAt)&&Date.parse(journal.verifiedAt!)<Date.parse(plan.lease.expiresAt),
 'PRODUCTION_NATIVE_VERIFIED_CANONICAL_ROUTE_REQUIRED');
 need(live.healthy&&live.canonical.deployment===target.deployment&&live.canonical.candidate===target.candidate&&
  utc(live.observedAt)&&Date.parse(live.observedAt)>=Date.parse(journal.verifiedAt!)&&Date.parse(live.observedAt)<=at&&
  at-Date.parse(live.observedAt)<=5*60_000,'PRODUCTION_NATIVE_FRESH_CANONICAL_READBACK_REQUIRED');
}

function sameCutoff(a:Cutoff|null,b:Cutoff|null){
 return !!a&&!!b&&a.epoch===b.epoch&&a.highWater===b.highWater&&a.closedAt===b.closedAt;
}
function currentLease(plan:NativePermit,at:number){
 need(Number.isFinite(at)&&Date.parse(plan.lease.startsAt)<=at&&at<Date.parse(plan.lease.expiresAt),'PRODUCTION_NATIVE_RELEASE_LEASE_NOT_CURRENT');
}

export function readNativePermit(input:unknown,provider:Provider,authorities:readonly Authority[],at=Date.now(),historical=false):Authorization{
 const {payload,permitSha256}=readAuthorizedPayload(input,authorities);
 const plan=payload as NativePermit;
 need(plan?.schema==='smartkpi.production-native-permit.v1'&&actions.includes(plan.operation)&&/^[a-f0-9]{8,32}$/.test(plan.releaseId)&&
  Object.entries(provider).every(([key,value])=>plan.provider?.[key as keyof Provider]===value)&&loginName.test(plan.operatorLogin)&&
  Number.isSafeInteger(plan.baseEpoch)&&plan.baseEpoch>0&&plan.baseEpoch<Number.MAX_SAFE_INTEGER-2&&
  (nativeSlot(plan.operation)==='fallback'?[plan.baseEpoch,plan.baseEpoch+1].includes(plan.fenceEpoch):plan.fenceEpoch===plan.baseEpoch)&&
  validText(plan.lease?.operator)&&validText(plan.lease.reference)&&utc(plan.lease.startsAt)&&utc(plan.lease.expiresAt)&&
  Date.parse(plan.lease.startsAt)<Date.parse(plan.lease.expiresAt)&&Date.parse(plan.lease.startsAt)<=at&&
  utc(plan.writerValidThrough)&&Date.parse(plan.writerValidThrough)>=Date.parse(plan.lease.expiresAt)&&
  validText(plan.verification?.candidateRepo)&&[plan.verification.manifest,plan.verification.bundle,plan.verification.hostedCi]
   .every(ref=>ref&&validText(ref.file)&&hash64.test(ref.sha256)),'PRODUCTION_NATIVE_EXACT_SCOPE_REQUIRED');
 if(!historical)currentLease(plan,at);
 need(plan.pair?.primary!==plan.pair?.fallback&&slots.every(slot=>plan.staged?.[slot]?.candidate===plan.pair?.[slot]),'PRODUCTION_NATIVE_EXACT_PAIR_REQUIRED');
 const cohorts=[plan.predecessor,...slots.map(slot=>plan.staged[slot])];
 need(cohorts.every(cohort=>deploymentId.test(cohort?.deployment)&&hash40.test(cohort.candidate)&&
  Array.isArray(cohort.writers)&&cohort.writers.length===3&&new Set(cohort.writers.map(row=>row?.store)).size===3&&
  cohort.writers.every(row=>row&&Object.hasOwn(stores,row.store)&&loginName.test(row.login)&&validOid(row.oid)&&
   row.identitySha256===sha256(JSON.stringify([row.store,'postgres',row.login]))))&&
  new Set(cohorts.map(cohort=>cohort.deployment)).size===3&&new Set(cohorts.flatMap(cohort=>cohort.writers.map(row=>row.oid))).size===9&&
  new Set(cohorts.flatMap(cohort=>cohort.writers.map(row=>row.login))).size===9,'PRODUCTION_NATIVE_EXACT_WRITER_ROSTER_REQUIRED');
 const reuseFence=plan.operation==='native-close-fallback'&&plan.fenceEpoch===plan.baseEpoch;
 const fence=plan.existingFence;
 need(reuseFence===!!fence&&(!fence||([plan.predecessor,plan.staged.primary].some(target=>
  target.deployment===fence.canonical?.deployment&&target.candidate===fence.canonical?.candidate)&&
  cutoffBelongsToLease(plan,fence.cutoff))),'PRODUCTION_NATIVE_EXACT_EXISTING_FENCE_REQUIRED');
 return {plan,permitSha256};
}

function cutoffBelongsToLease(plan:NativePermit,cutoff:Cutoff|null){
 return !!cutoff&&cutoff.epoch===plan.fenceEpoch&&Number.isSafeInteger(cutoff.highWater)&&cutoff.highWater>=0&&
  utc(cutoff.closedAt)&&Date.parse(cutoff.closedAt)>=Date.parse(plan.lease.startsAt)&&Date.parse(cutoff.closedAt)<Date.parse(plan.lease.expiresAt);
}

async function transaction<T>(client:Transaction,plan:NativePermit,database:string,readOnly:boolean,work:()=>Promise<T>):Promise<T>{
 await client.query(readOnly?'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY':'BEGIN ISOLATION LEVEL READ COMMITTED');
 try{
  await client.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='15s'; SET LOCAL transaction_timeout='35s'");
  const {rows:[actor]}=await client.query<{database:string;login:string;effective:string;allowed:boolean}>(`select current_database() as database,
   session_user::text as login,current_user::text as effective,pg_has_role(session_user,'pm_cutover_owner','SET') as allowed`);
  need(actor.database===database&&actor.login===plan.operatorLogin&&actor.effective===actor.login&&actor.allowed,
   'PRODUCTION_NATIVE_SCOPED_OPERATOR_REQUIRED');
  await client.query('SET LOCAL ROLE pm_cutover_owner');
  const lock=async(name:string)=>{
   const {rows:[row]}=await client.query<{locked:boolean}>('select pg_try_advisory_xact_lock(hashtextextended($1,0)) as locked',[name]);
   need(row.locked,'PRODUCTION_NATIVE_ADVISORY_LOCK_BUSY');
  };
  await lock(nativeReleaseLock(plan.provider.scopeSha256));
  await lock(nativeOutboxLock);
  const result=await work();
  if(!readOnly)await databaseLease(client,plan);
  await client.query('COMMIT');
  return result;
 }catch(error){
  await client.query('ROLLBACK').catch(()=>{});
  throw error;
 }
}

async function databaseLease(client:Transaction,plan:NativePermit){
 const observed=await databaseTime(client);
 currentLease(plan,observed.getTime());
 return observed.toISOString();
}

async function databaseTime(client:Transaction){
 const {rows:[row]}=await client.query<{observed:Date}>('select clock_timestamp() as observed');
 return row.observed;
}

async function readState(client:Transaction,locked=false){
 const {rows}=await client.query<State>('select phase,epoch::float8 as epoch,scope,deployment from pm_cutover.state where singleton'+(locked?' for update':''));
 need(rows.length===1,'PRODUCTION_NATIVE_STATE_UNAVAILABLE');
 return rows[0];
}

async function registry(client:Transaction,cohort:Cohort){
 const {rows}=await client.query<Registered>(`select login_oid::text as oid,login_name::text as login,store,scope,deployment,
  activated_epoch::float8 as "activatedEpoch" from pm_cutover.writer where deployment=$1`,[cohort.deployment]);
 return rows;
}

function verifyRegistry(rows:Registered[],cohort:Cohort,scope:string|null,epoch:number|null){
 need(rows.length===3&&rows.every(row=>row.scope===scope&&row.activatedEpoch===epoch)&&
  cohort.writers.every(writer=>rows.some(row=>row.oid===writer.oid&&row.login===writer.login&&row.store===writer.store)),
 'PRODUCTION_NATIVE_REGISTRY_IDENTITY_MISMATCH');
}

async function writerStatus(client:Transaction,writer:Writer){
 const {rows:[row]}=await client.query<WriterStatus>(`select oid::text as oid,pm_cutover.eligible_writer(oid,rolname,$2) as eligible,
  to_char(rolvaliduntil at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "expiresAt" from pg_roles where rolname=$1`,[writer.login,writer.store]);
 return row;
}

async function verifyEligible(client:Transaction,cohort:Cohort,through:string){
 for(const writer of cohort.writers){
  const row=await writerStatus(client,writer);
  need(row?.oid===writer.oid&&row.eligible&&row.expiresAt!==null&&utc(row.expiresAt)&&Date.parse(row.expiresAt)>=Date.parse(through),
   'PRODUCTION_NATIVE_INCOMING_WRITER_NOT_ELIGIBLE');
 }
}

async function readCutoff(client:Transaction,epoch:number){
 const {rows:[cutoff]}=await client.query<Cutoff>(`select epoch::float8 as epoch,high_water::float8 as "highWater",
  to_char(closed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "closedAt" from pm_cutover.cutoff where epoch=$1`,[epoch]);
 return cutoff??null;
}

async function drain(client:Transaction,scope:string){
 const {rows:[counts]}=await client.query<{unresolvedAdmissions:number;unresolvedDispatches:number}>(`select
  (select count(*)::int from pm_cutover.admission where status in ('reserved','quarantined')) as "unresolvedAdmissions",
  (select count(*)::int from pm_cutover.outbox_event where phase in ('leased','armed','started','unknown')) as "unresolvedDispatches"`);
 const {rows:laneRows}=await client.query<NativeWitness['lanes'][number]>(`select lane,pm_cutover.scope_held($1,lane) as held
  from unnest($2::text[]) as requested(lane)`,[scope,nativeLanes]);
 return {...counts,lanes:laneRows};
}

function verifyDrain(witness:Awaited<ReturnType<typeof drain>>){
 need(witness.unresolvedAdmissions===0&&witness.unresolvedDispatches===0&&witness.lanes.length===nativeLanes.length&&
  witness.lanes.every(lane=>lane.held===false),'PRODUCTION_NATIVE_PENDING_OR_UNKNOWN_EFFECTS');
}

async function scopeAndRegistry(client:Transaction,plan:NativePermit,state:State){
 const original=await registry(client,plan.predecessor);
 const scope=original[0]?.scope;
 need(typeof scope==='string'&&sha256(scope)===plan.provider.scopeSha256&&
  (state.phase==='closed'?state.scope===null:state.scope===scope),'PRODUCTION_NATIVE_WORKSPACE_SCOPE_MISMATCH');
 verifyRegistry(original,plan.predecessor,scope,plan.baseEpoch);
 return {scope,staged:{primary:await registry(client,plan.staged.primary),fallback:await registry(client,plan.staged.fallback)}};
}

export function plannedNativeActivation(plan:NativePermit,slot:Slot,after:boolean){
 if(after&&!isClose(plan.operation)&&nativeSlot(plan.operation)===slot)return plan.fenceEpoch+1;
 return slot==='primary'&&plan.fenceEpoch===plan.baseEpoch+1?plan.baseEpoch+1:null;
}

function verifyPredecessor(plan:NativePermit,state:State){
 const shouldBeOpen=isClose(plan.operation)&&!plan.existingFence;
 need(state.phase===(shouldBeOpen?'open':'closed')&&state.epoch===plan.fenceEpoch&&
  state.deployment===(shouldBeOpen?nativeIncumbent(plan).deployment:null),'PRODUCTION_NATIVE_UNEXPECTED_GENERATION_RECONCILE_FIRST');
}

export async function applyNativeRelease(client:Transaction,authorization:Authorization,database:string,recordIntent:(entry:NativeIntent)=>void){
 const {plan,permitSha256}=authorization;
 currentLease(plan,Date.now());
 const reuseFence=!!plan.existingFence;
 return transaction(client,plan,database,reuseFence,async()=>{
  const state=await readState(client,!reuseFence);
  verifyPredecessor(plan,state);
  const {scope,staged}=await scopeAndRegistry(client,plan,state);
  verifyDrain(await drain(client,scope));
  const first=plan.operation==='native-close-primary';
  const mayRegister=first&&slots.every(slot=>staged[slot].length===0);
  for(const slot of slots){
   if(!mayRegister)verifyRegistry(staged[slot],plan.staged[slot],scope,plannedNativeActivation(plan,slot,false));
   if(first||nativeSlot(plan.operation)===slot||plan.operation==='native-reopen-primary')
    await verifyEligible(client,plan.staged[slot],plan.writerValidThrough);
  }
  const cutoff=await readCutoff(client,state.epoch);
  need(isClose(plan.operation)&&!reuseFence?cutoff===null:cutoffBelongsToLease(plan,cutoff),
   'PRODUCTION_NATIVE_CUTOFF_DOES_NOT_BELONG_TO_LEASE');
  if(plan.existingFence)need(sameCutoff(cutoff,plan.existingFence.cutoff),'PRODUCTION_NATIVE_EXISTING_FENCE_CHANGED');
  const requestedAt=await databaseLease(client,plan);
  currentLease(plan,Date.now());
  recordIntent({schema:'smartkpi.production-native-intent.v1',permitSha256,operation:plan.operation,releaseId:plan.releaseId,
   project:plan.provider.project,databaseProject:plan.provider.databaseProject,expectedEpoch:plan.fenceEpoch,
   requestedAt,attemptNonce:randomBytes(16).toString('hex'),
   stagedPreviouslyRegistered:!mayRegister,cutoff});
  await databaseLease(client,plan);
  if(reuseFence)return;
  if(mayRegister)for(const slot of slots)for(const row of plan.staged[slot].writers)
   await client.query('select pm_cutover.register_writer($1,$2,$3,$4)',[row.login,row.store,scope,plan.staged[slot].deployment]);
  if(isClose(plan.operation))await client.query('select pm_cutover.close_generation()');
  else await client.query('select pm_cutover.reopen($1,$2)',[expectedNativeCanonical(plan).deployment,scope]);
  const after=await readState(client);
  need(after.phase===(isClose(plan.operation)?'closed':'open')&&after.epoch===plan.fenceEpoch+Number(!isClose(plan.operation))&&
   after.deployment===(isClose(plan.operation)?null:expectedNativeCanonical(plan).deployment),'PRODUCTION_NATIVE_TRANSITION_RETURNED_UNKNOWN_STATE');
  for(const slot of slots)verifyRegistry(await registry(client,plan.staged[slot]),plan.staged[slot],scope,plannedNativeActivation(plan,slot,true));
 });
}

function verifyIntent(intent:NativeIntent,authorization:Authorization){
 const {plan,permitSha256}=authorization;
 need(intent?.schema==='smartkpi.production-native-intent.v1'&&intent.permitSha256===permitSha256&&intent.releaseId===plan.releaseId&&
  intent.operation===plan.operation&&intent.project===plan.provider.project&&intent.databaseProject===plan.provider.databaseProject&&
  intent.expectedEpoch===plan.fenceEpoch&&utc(intent.requestedAt)&&Date.parse(intent.requestedAt)>=Date.parse(plan.lease.startsAt)&&
  Date.parse(intent.requestedAt)<Date.parse(plan.lease.expiresAt)&&/^[a-f0-9]{32}$/.test(intent.attemptNonce)&&
  typeof intent.stagedPreviouslyRegistered==='boolean'&&(intent.stagedPreviouslyRegistered||plan.operation==='native-close-primary')&&
  (isClose(plan.operation)&&!plan.existingFence?intent.cutoff===null:cutoffBelongsToLease(plan,intent.cutoff))&&
  (!plan.existingFence||sameCutoff(intent.cutoff,plan.existingFence.cutoff)),
 'PRODUCTION_NATIVE_RECONCILIATION_INTENT_MISMATCH');
}

export async function reconcileNativeRelease(client:Transaction,authorization:Authorization,database:string,intent:NativeIntent){
 const {plan}=authorization;
 verifyIntent(intent,authorization);
 return transaction(client,plan,database,true,async()=>{
  const observed=await databaseTime(client);
  need(Date.parse(intent.requestedAt)<=observed.getTime(),'PRODUCTION_NATIVE_RECONCILIATION_CLOCK_MISMATCH');
  const state=await readState(client);
  const close=isClose(plan.operation);
  const active=close?null:expectedNativeCanonical(plan).deployment;
  const cutoff=await readCutoff(client,plan.fenceEpoch);
  const {scope,staged}=await scopeAndRegistry(client,plan,state);
  if(!close||plan.existingFence)need(sameCutoff(cutoff,intent.cutoff),
   'PRODUCTION_NATIVE_RECONCILIATION_CUTOFF_CHANGED');
  if(!plan.existingFence&&state.phase===(close?'open':'closed')&&state.epoch===plan.fenceEpoch&&state.deployment===(close?nativeIncumbent(plan).deployment:null)&&
   (close?cutoff===null:cutoff!==null)){
   for(const slot of slots){
    if(intent.stagedPreviouslyRegistered)verifyRegistry(staged[slot],plan.staged[slot],scope,plannedNativeActivation(plan,slot,false));
    else need(staged[slot].length===0,'PRODUCTION_NATIVE_RECONCILIATION_UNCONFIRMED');
   }
   return {status:'NOT_APPLIED' as const};
  }
  need(state.phase===(close?'closed':'open')&&state.epoch===plan.fenceEpoch+Number(!close)&&state.deployment===active&&
   cutoff&&cutoffBelongsToLease(plan,cutoff)&&(!close||plan.existingFence||Date.parse(cutoff.closedAt)>=Date.parse(intent.requestedAt)),
  'PRODUCTION_NATIVE_RECONCILIATION_UNCONFIRMED');
  const writers:NativeWitness['writers']=[];
  for(const slot of slots){
   const cohort=plan.staged[slot];
   const activatedEpoch=plannedNativeActivation(plan,slot,true);
   verifyRegistry(staged[slot],cohort,scope,activatedEpoch);
   for(const writer of cohort.writers){
    const role=await writerStatus(client,writer);
    const matches=role?.oid===writer.oid;
    writers.push({slot,store:writer.store,oid:writer.oid,deployment:cohort.deployment,activatedEpoch,identitySha256:writer.identitySha256,
     eligible:matches&&role.eligible,passwordExpiresAt:matches?role.expiresAt:null});
   }
  }
  const effectReadback=await drain(client,scope);
  if(close)verifyDrain(effectReadback);
  return {status:'VERIFIED' as const,witness:{schema:'smartkpi.production-host-database-witness.v1',releaseId:plan.releaseId,
   operation:nativeSlot(plan.operation)==='primary'?'promote':'rollback',databaseProject:plan.provider.databaseProject,
   scopeSha256:plan.provider.scopeSha256,database,sessionUser:plan.operatorLogin,effectiveUser:'pm_cutover_owner',
   phase:close?'closed':'open',epoch:state.epoch,activeDeployment:active,cutoff,observedAt:new Date().toISOString(),writers,
   ...effectReadback} satisfies NativeWitness};
 });
}
