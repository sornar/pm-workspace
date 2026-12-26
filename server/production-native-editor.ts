import {createPublicKey} from 'node:crypto';
import {readAuthorizedPayload,need,sha256,utc,type Authority,type Slot} from './production-host.ts';
import {expectedNativeCanonical,nativeIncumbent,nativeLanes,nativeOutboxLock,nativeReleaseLock,nativeSlot,plannedNativeActivation,
 type Cutoff,type NativePermit,type NativeWitness} from './production-native.ts';

const slots=['primary','fallback'] as const;
const hex64=/^[a-f0-9]{64}$/;
// Only the offline routed-recovery verifier can attach this proof. A field in
// the untrusted permit payload must never select the historical cutoff path.
type Authorization={plan:NativePermit;permitSha256:string;recoveredCutoff?:Cutoff};
export type EditorHandoff={schema:'smartkpi.native-sql-editor-handoff.v1';releaseId:string;operation:NativePermit['operation'];
 project:string;databaseProject:string;permitSha256:string;permitKeyId:string;challenge:string;createdAt:string;expiresAt:string;
 sqlSha256:string;readbackSqlSha256:string};
type CohortReadback={name:'predecessor'|Slot;registered:number;exact:number;epochs:(number|null)[];writers:NativeWitness['writers']};
export type EditorReadback={schema:'smartkpi.native-sql-editor-readback.v1';releaseId:string;operation:NativePermit['operation'];
 project:string;databaseProject:string;challenge:string;permitSha256:string;observedAt:string;database:string;sessionUser:string;
 effectiveUser:string;phase:string;epoch:number;activeDeployment:string|null;stateScopeSha256:string|null;cutoff:Cutoff|null;
 unresolvedAdmissions:number;unresolvedDispatches:number;lanes:NativeWitness['lanes'];cohorts:CohortReadback[]};

const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'";
const close=(plan:NativePermit)=>plan.operation.startsWith('native-close-');
const sameCutoff=(a:Cutoff|null,b:Cutoff|null)=>!!a&&!!b&&a.epoch===b.epoch&&a.highWater===b.highWater&&a.closedAt===b.closedAt;

function factsSql(plan:NativePermit,handoff:Pick<EditorHandoff,'challenge'|'permitSha256'>){
 const expected=Object.entries({predecessor:plan.predecessor,...plan.staged}).flatMap(([name,cohort])=>
  cohort.writers.map(writer=>({name,deployment:cohort.deployment,...writer})));
 const scopeHash=literal(plan.provider.scopeSha256);
 return `with expected as (
   select x.* from jsonb_to_recordset(${literal(JSON.stringify(expected))}::jsonb)
    as x(name text,deployment text,store text,login text,oid text,"identitySha256" text)
  ), registry as (
   select w.* from pm_cutover.writer w where w.deployment in (select distinct deployment from expected)
  ), cohort as (
   select c.name, count(distinct r.login_oid)::integer as registered,
    count(distinct r.login_oid) filter (where r.login_name::text=e.login and r.login_oid::text=e.oid and r.store=e.store
     and encode(sha256(convert_to(r.scope,'UTF8')),'hex')=${scopeHash})::integer as exact,
    coalesce(jsonb_agg(distinct r.activated_epoch) filter(where r.login_oid is not null),'[]'::jsonb) as epochs
   from (select distinct name,deployment from expected) c join expected e on e.name=c.name
   left join registry r on r.deployment=c.deployment group by c.name
  ), writer_catalog as (
   select e.name,jsonb_agg(jsonb_build_object('slot',e.name,'store',e.store,'oid',e.oid,'deployment',e.deployment,
    'identitySha256',e."identitySha256",'activatedEpoch',r.activated_epoch,
    'eligible',coalesce(p.oid::text=e.oid and pm_cutover.eligible_writer(p.oid,p.rolname,e.store),false),
    'passwordExpiresAt',case when p.oid::text=e.oid then to_char(p.rolvaliduntil at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end)
    order by e.store) as writers
   from expected e left join pg_roles p on p.rolname::text=e.login
   left join registry r on r.deployment=e.deployment and r.login_name::text=e.login and r.login_oid::text=e.oid group by e.name
  ) select jsonb_build_object(
   'schema','smartkpi.native-sql-editor-readback.v1','releaseId',${literal(plan.releaseId)},'operation',${literal(plan.operation)},
   'project',${literal(plan.provider.project)},'databaseProject',${literal(plan.provider.databaseProject)},
   'challenge',${literal(handoff.challenge)},'permitSha256',${literal(handoff.permitSha256)},
   'observedAt',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'database',current_database(),'sessionUser',session_user,'effectiveUser',current_user,
   'phase',s.phase,'epoch',s.epoch,'activeDeployment',s.deployment,'stateScopeSha256',encode(sha256(convert_to(s.scope,'UTF8')),'hex'),
   'cutoff',(select jsonb_build_object('epoch',k.epoch,'highWater',k.high_water,
    'closedAt',to_char(k.closed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) from pm_cutover.cutoff k where k.epoch=${plan.fenceEpoch}),
   'unresolvedAdmissions',(select count(*) from pm_cutover.admission where status in ('reserved','quarantined')),
   'unresolvedDispatches',(select count(*) from pm_cutover.outbox_event where phase in ('leased','armed','started','unknown')),
   'lanes',(select jsonb_agg(jsonb_build_object('lane',requested.lane,'held',pm_cutover.scope_held(
    (select min(scope) from registry where deployment=${literal(plan.predecessor.deployment)}),requested.lane)) order by requested.lane)
    from unnest(array[${nativeLanes.map(literal).join(',')}]) requested(lane)),
   'cohorts',(select jsonb_agg(to_jsonb(c) || jsonb_build_object('writers',w.writers) order by c.name)
    from cohort c join writer_catalog w using(name))) from pm_cutover.state s where s.singleton`;
}

function transactionStart(plan:NativePermit,database:string,readOnly:boolean){
 return `begin isolation level read committed${readOnly?' read only':''};
set local search_path=pg_catalog;
set local lock_timeout='4s';
set local statement_timeout='15s';
set local transaction_timeout='35s';
do $smartkpi_actor$ begin
 if current_database()<>${literal(database)} or session_user<>${literal(plan.operatorLogin)} or current_user<>session_user
  or not pg_has_role(session_user,'pm_cutover_owner','SET') then raise exception 'PRODUCTION_NATIVE_SCOPED_OPERATOR_REQUIRED'; end if;
end $smartkpi_actor$;
set local role pm_cutover_owner;
do $smartkpi_lock$ begin
 if not pg_try_advisory_xact_lock(hashtextextended(${literal(nativeReleaseLock(plan.provider.scopeSha256))},0))
  then raise exception 'PRODUCTION_NATIVE_ADVISORY_LOCK_BUSY'; end if;
 if not pg_try_advisory_xact_lock(hashtextextended(${literal(nativeOutboxLock)},0))
  then raise exception 'PRODUCTION_NATIVE_ADVISORY_LOCK_BUSY'; end if;
end $smartkpi_lock$;
`;
}

function sqlMutation(plan:NativePermit,handoff:Pick<EditorHandoff,'createdAt'|'expiresAt'|'challenge'|'permitSha256'>,database:string,recovered?:Cutoff){
 const reused=Boolean(plan.existingFence);
 const closing=close(plan);
 const shouldBeOpen=closing&&!reused;
 const incumbent=shouldBeOpen?literal(nativeIncumbent(plan).deployment):'null';
 const scope=shouldBeOpen?literal(plan.provider.scopeSha256):'null';
 const phase=shouldBeOpen?'open':'closed';
 const statusAfter=closing?'closed':'open';
 const target=expectedNativeCanonical(plan).deployment;
 const possibleRegistration=plan.operation==='native-close-primary';
 const namesToCheck=recovered?['original',...slots]:nativeSlot(plan.operation)==='primary'?slots:['fallback'];
 const registeredGuard=(name:string,epoch:number|null)=>
  `coalesce(${name}->>'registered','-1')::integer = 3 and coalesce(${name}->>'exact','-1')::integer = 3 and ${name}->'epochs' = '[${epoch}]'::jsonb`;
 const cutoffGuard=recovered?`initial->'cutoff' is distinct from ${literal(JSON.stringify(recovered))}::jsonb`:
  shouldBeOpen?"initial->'cutoff'<>'null'::jsonb":`initial->'cutoff'='null'::jsonb or
  (initial->'cutoff'->>'closedAt')::timestamptz<${literal(plan.lease.startsAt)}::timestamptz or
  (initial->'cutoff'->>'closedAt')::timestamptz>=${literal(plan.lease.expiresAt)}::timestamptz`;
 const timeGuard=`if clock_timestamp()<${literal(handoff.createdAt)}::timestamptz or
    clock_timestamp()>=${literal(handoff.expiresAt)}::timestamptz then raise exception 'PRODUCTION_NATIVE_RELEASE_LEASE_NOT_CURRENT'; end if;`;
 const assertions=namesToCheck.map(slot=>`if exists(select 1 from jsonb_array_elements(${slot}_cohort->'writers') candidate
    where coalesce((candidate->>'eligible')::boolean,false)=false or candidate->>'passwordExpiresAt' is null
     or (candidate->>'passwordExpiresAt')::timestamptz<${literal(plan.writerValidThrough)}::timestamptz)
    then raise exception 'PRODUCTION_NATIVE_INCOMING_WRITER_NOT_ELIGIBLE'; end if;`).join('\n ');
 const register=possibleRegistration?`if register_both then
  ${slots.flatMap(slot=>plan.staged[slot].writers.map(writer=>`perform pm_cutover.register_writer(${literal(writer.login)},${literal(writer.store)},workspace_scope,${literal(plan.staged[slot].deployment)});`)).join('\n  ')}
 end if;`:'';
 const transition=reused?'':closing?'perform pm_cutover.close_generation();':`perform pm_cutover.reopen(${literal(target)},workspace_scope);`;
 return `${transactionStart(plan,database,reused)}do $smartkpi_native$ declare
 initial jsonb; original_cohort jsonb; primary_cohort jsonb; fallback_cohort jsonb; workspace_scope text; register_both boolean;
begin
 ${timeGuard}
 ${reused?'':'perform 1 from pm_cutover.state where singleton for update;'}
 select actual into strict initial from (${factsSql(plan,handoff)}) as fact(actual);
 if initial->>'phase' is distinct from '${phase}' or (initial->>'epoch')::bigint is distinct from ${plan.fenceEpoch}
  or initial->>'activeDeployment' is distinct from ${incumbent} or initial->>'stateScopeSha256' is distinct from ${scope}
  then raise exception 'PRODUCTION_NATIVE_UNEXPECTED_GENERATION_RECONCILE_FIRST'; end if;
 if (${cutoffGuard}) ${reused?`or initial->'cutoff'<>${literal(JSON.stringify(plan.existingFence!.cutoff))}::jsonb`:''}
  then raise exception 'PRODUCTION_NATIVE_CUTOFF_DOES_NOT_BELONG_TO_LEASE'; end if;
 select item into strict original_cohort from jsonb_array_elements(initial->'cohorts') item where item->>'name'='predecessor';
 select item into strict primary_cohort from jsonb_array_elements(initial->'cohorts') item where item->>'name'='primary';
 select item into strict fallback_cohort from jsonb_array_elements(initial->'cohorts') item where item->>'name'='fallback';
 if not (${registeredGuard('original_cohort',plan.baseEpoch)}) then raise exception 'PRODUCTION_NATIVE_REGISTRY_IDENTITY_MISMATCH'; end if;
 register_both:=${possibleRegistration?'(primary_cohort->>\'registered\')::integer=0 and (fallback_cohort->>\'registered\')::integer=0':'false'};
 if not register_both and not ((${registeredGuard('primary_cohort',plannedNativeActivation(plan,'primary',false))})
    and (${registeredGuard('fallback_cohort',null)})) then raise exception 'PRODUCTION_NATIVE_REGISTRY_IDENTITY_MISMATCH'; end if;
 if (initial->>'unresolvedAdmissions')::integer<>0 or (initial->>'unresolvedDispatches')::integer<>0
    or exists(select 1 from jsonb_array_elements(initial->'lanes') lane where (lane->>'held')::boolean is distinct from false)
    then raise exception 'PRODUCTION_NATIVE_PENDING_OR_UNKNOWN_EFFECTS'; end if;
 ${assertions}
 select min(scope) into workspace_scope from pm_cutover.writer where deployment=${literal(plan.predecessor.deployment)};
 ${register}
 ${transition}
 if not exists(select 1 from pm_cutover.state where singleton and phase='${statusAfter}' and epoch=${plan.fenceEpoch+Number(!closing)}
    and deployment is not distinct from ${closing?'null':literal(target)}) then raise exception 'PRODUCTION_NATIVE_TRANSITION_RETURNED_UNKNOWN_STATE'; end if;
 ${timeGuard}
end $smartkpi_native$;
commit;
`;
}

export function prepareEditorHandoff(auth:Authorization,permitKeyId:string,challenge:string,at=Date.now(),database='postgres'){
 const {plan,permitSha256}=auth;
 const deadline=Math.min(Date.parse(plan.lease.expiresAt),at+5*60_000);
 need(/^[a-f0-9]{64}$/.test(challenge)&&typeof permitKeyId==='string'&&permitKeyId.length>0&&
  Date.parse(plan.lease.startsAt)<=at&&deadline>at,'PRODUCTION_NATIVE_EDITOR_EXACT_HANDOFF_REQUIRED');
 const metadata={schema:'smartkpi.native-sql-editor-handoff.v1' as const,releaseId:plan.releaseId,operation:plan.operation,
  project:plan.provider.project,databaseProject:plan.provider.databaseProject,permitSha256,permitKeyId,challenge,
  createdAt:new Date(at).toISOString(),expiresAt:new Date(deadline).toISOString()};
 if(auth.recoveredCutoff){
  const cutoff=auth.recoveredCutoff;
  need(plan.operation==='native-reopen-primary'&&!plan.existingFence&&cutoff.epoch===plan.baseEpoch&&
   cutoff.epoch===plan.fenceEpoch&&utc(cutoff.closedAt)&&Date.parse(cutoff.closedAt)<Date.parse(plan.lease.startsAt)&&
   Number.isSafeInteger(cutoff.highWater)&&cutoff.highWater>=0,'PRODUCTION_NATIVE_ROUTED_CUTOFF_REQUIRED');
 }
 const sql=sqlMutation(plan,metadata,database,auth.recoveredCutoff);
 const readbackSql=`${transactionStart(plan,database,true)}select result as native_editor_readback from (${factsSql(plan,metadata)}) facts(result);\ncommit;\n`;
 return {handoff:{...metadata,sqlSha256:sha256(sql),readbackSqlSha256:sha256(readbackSql)},sql,readbackSql};
}

export function verifyEditorReadback(auth:Authorization,handoff:EditorHandoff,observerInput:unknown,authorities:readonly Authority[],at=Date.now(),database='postgres'){
 const {plan,permitSha256}=auth;
 const rebuilt=prepareEditorHandoff(auth,handoff.permitKeyId,handoff.challenge,Date.parse(handoff.createdAt),database);
 need(JSON.stringify(rebuilt.handoff)===JSON.stringify(handoff)&&handoff.permitSha256===permitSha256,
  'PRODUCTION_NATIVE_EDITOR_HANDOFF_MISMATCH');
 const observerKey=(observerInput as {keyId?:string})?.keyId;
 const owner=authorities.find(key=>key.keyId===handoff.permitKeyId);
 const observer=authorities.find(key=>key.keyId===observerKey);
 need(owner&&observer&&owner.keyId!==observer.keyId&&
  !createPublicKey(owner.publicKeyPem).export({type:'spki',format:'der'}).equals(createPublicKey(observer.publicKeyPem).export({type:'spki',format:'der'})),
  'PRODUCTION_NATIVE_EDITOR_INDEPENDENT_OBSERVER_REQUIRED');
 const {payload}=readAuthorizedPayload(observerInput,authorities);
 const observation=payload as unknown as {schema:string;operation:string;source:string;observedDatabaseProject:string;
  readbackSqlSha256:string;sqlSha256:string;readback:EditorReadback};
 const row=observation?.readback;
 need(observation?.schema==='smartkpi.native-sql-editor-observation.v1'&&observation.operation==='native-sql-editor-observe'&&
  observation.source==='supabase-sql-editor'&&observation.observedDatabaseProject===plan.provider.databaseProject&&
  observation.readbackSqlSha256===handoff.readbackSqlSha256&&observation.sqlSha256===handoff.sqlSha256&&
  row?.schema==='smartkpi.native-sql-editor-readback.v1'&&row.releaseId===plan.releaseId&&row.operation===plan.operation&&
  row.project===plan.provider.project&&row.databaseProject===plan.provider.databaseProject&&row.challenge===handoff.challenge&&
  row.permitSha256===permitSha256&&row.database===database&&row.sessionUser===plan.operatorLogin&&row.effectiveUser==='pm_cutover_owner'&&
  utc(row.observedAt)&&Date.parse(row.observedAt)>=Date.parse(handoff.createdAt)&&Date.parse(row.observedAt)<=at&&
  at-Date.parse(row.observedAt)<=5*60_000&&Array.isArray(row.cohorts)&&row.cohorts.length===3&&
  new Set(row.cohorts.map(group=>group.name)).size===3&&Array.isArray(row.lanes)&&row.lanes.length===nativeLanes.length&&
  nativeLanes.every(lane=>row.lanes.filter(item=>item.lane===lane&&typeof item.held==='boolean').length===1)&&
  Number.isSafeInteger(row.unresolvedAdmissions)&&row.unresolvedAdmissions>=0&&Number.isSafeInteger(row.unresolvedDispatches)&&row.unresolvedDispatches>=0,
 'PRODUCTION_NATIVE_EDITOR_OBSERVATION_SCOPE_MISMATCH');
 const groups=Object.fromEntries(row.cohorts.map(group=>[group.name,group]));
 function exact(name:'predecessor'|Slot,epoch:number|null){
  const group=groups[name];
  const cohort=name==='predecessor'?plan.predecessor:plan.staged[name];
  return group?.registered===3&&group.exact===3&&group.epochs.length===1&&group.epochs[0]===epoch&&
   Array.isArray(group.writers)&&group.writers.length===3&&cohort.writers.every(writer=>group.writers.some(observed=>
    observed.slot===name&&observed.store===writer.store&&observed.oid===writer.oid&&observed.deployment===cohort.deployment&&
    hex64.test(observed.identitySha256)&&observed.identitySha256===writer.identitySha256&&observed.activatedEpoch===epoch&&
    typeof observed.eligible==='boolean'&&(observed.passwordExpiresAt===null||utc(observed.passwordExpiresAt))));
 }
 need(exact('predecessor',plan.baseEpoch),'PRODUCTION_NATIVE_REGISTRY_IDENTITY_MISMATCH');
 const closing=close(plan);
 const reused=Boolean(plan.existingFence);
 const cutoff=row.cutoff;
 const cutoffMatches=!!cutoff&&cutoff.epoch===plan.fenceEpoch&&Number.isSafeInteger(cutoff.highWater)&&cutoff.highWater>=0&&
  utc(cutoff.closedAt)&&(auth.recoveredCutoff?sameCutoff(cutoff,auth.recoveredCutoff):
   Date.parse(cutoff.closedAt)>=Date.parse(closing&&!reused?handoff.createdAt:plan.lease.startsAt))&&
  Date.parse(cutoff.closedAt)<Date.parse(closing&&!reused?handoff.expiresAt:plan.lease.expiresAt)&&
  (!plan.existingFence||sameCutoff(cutoff,plan.existingFence.cutoff));
 const priorOpen=closing&&!reused;
 const intact=slots.every(slot=>exact(slot,plannedNativeActivation(plan,slot,false)))||
  (plan.operation==='native-close-primary'&&slots.every(slot=>groups[slot]?.registered===0&&groups[slot]?.exact===0));
 if(!reused&&row.phase===(priorOpen?'open':'closed')&&row.epoch===plan.fenceEpoch&&
   row.activeDeployment===(priorOpen?nativeIncumbent(plan).deployment:null)&&
   row.stateScopeSha256===(priorOpen?plan.provider.scopeSha256:null)&&(priorOpen?cutoff===null:cutoffMatches)&&intact){
  return {status:Date.parse(row.observedAt)>=Date.parse(handoff.expiresAt)?'NOT_APPLIED' as const:'AWAITING_SQL_EDITOR' as const};
 }
 need(row.phase===(closing?'closed':'open')&&row.epoch===plan.fenceEpoch+Number(!closing)&&cutoffMatches&&
  row.activeDeployment===(closing?null:expectedNativeCanonical(plan).deployment)&&row.stateScopeSha256===(closing?null:plan.provider.scopeSha256)&&
  slots.every(slot=>exact(slot,plannedNativeActivation(plan,slot,true)))&&(!closing||(row.unresolvedAdmissions===0&&row.unresolvedDispatches===0&&row.lanes.every(lane=>!lane.held))),
 'PRODUCTION_NATIVE_EDITOR_OUTCOME_UNCONFIRMED');
 const writers=slots.flatMap(slot=>groups[slot].writers);
 need(writers.filter(writer=>nativeSlot(plan.operation)==='primary'||writer.slot==='fallback').every(writer=>
  writer.eligible&&writer.passwordExpiresAt!==null&&Date.parse(writer.passwordExpiresAt)>=Date.parse(plan.writerValidThrough)),
 'PRODUCTION_NATIVE_INCOMING_WRITER_NOT_ELIGIBLE');
 const witness:NativeWitness={schema:'smartkpi.production-host-database-witness.v1',releaseId:plan.releaseId,
  operation:nativeSlot(plan.operation)==='primary'?'promote':'rollback',databaseProject:row.databaseProject,
  scopeSha256:plan.provider.scopeSha256,database:row.database,sessionUser:row.sessionUser,effectiveUser:row.effectiveUser,
  phase:closing?'closed':'open',epoch:row.epoch,activeDeployment:row.activeDeployment,cutoff,observedAt:row.observedAt,
  unresolvedAdmissions:row.unresolvedAdmissions,unresolvedDispatches:row.unresolvedDispatches,lanes:row.lanes,writers};
 return {status:'VERIFIED' as const,witness};
}
