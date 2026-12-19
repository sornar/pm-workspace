import {Pool,type PoolClient} from 'pg';
import {PostgresBauStore} from './bau-postgres.ts';
import {PostgresLoginLimiter} from './login-limiter.ts';
import {PostgresGuardedOutbox} from './guarded-outbox.ts';
import type {State,Activity} from '../src/domain/model.ts';
import type {StateStore} from './store.ts';
import type {ActivityQuery} from './activity-query.ts';
import {PostgresTaskReadRepository} from './read-models/postgres-task-read.ts';
import {PostgresOverviewReadRepository} from './read-models/overview-sql.ts';
import type {OverviewPage,OverviewQuery} from '../src/domain/overview-view.ts';
import {PostgresTaskDetailReadRepository} from './read-models/postgres-task-detail.ts';
import type {TaskDetailPage} from '../src/domain/task-detail-view.ts';
import {PostgresActionReadRepository} from './read-models/postgres-actions.ts';
import {PostgresSearchReadRepository} from './read-models/postgres-search.ts';
import {PostgresOutcomeReadRepository} from './read-models/postgres-outcomes.ts';
import {PostgresPortfolioReadRepository} from './read-models/postgres-portfolio.ts';
import {PostgresProjectReviewReadRepository} from './read-models/postgres-project-review.ts';
import type {ProjectReviewPage,ProjectReviewQuery} from '../src/domain/project-review.ts';
import type {ProjectReviewSourceReaders} from './read-models/types.ts';
import {PostgresBootstrapReadRepository,type BootstrapReadState} from './bootstrap.ts';
import {PostgresTaskContextReadRepository,type TaskContext} from './task-context.ts';
import {actorScope,type ActorScope} from '../src/domain/access.ts';
import type {TaskQuery,TaskQueryPage} from '../src/domain/task-query.ts';
import type {OutcomePortfolioPage,OutcomePortfolioQuery} from '../src/domain/outcome-view.ts';
import type {PortfolioPage,PortfolioQuery} from '../src/domain/portfolio.ts';
import type {ActionPage} from '../src/domain/action-center.ts';
import type {KpiRow} from './kpi-store.ts';
import type {ActionReadQuery,SearchReadQuery,SearchPage} from './read-models/types.ts';
import {PM_TABLES,tableRows,stateFromTables} from './pm-tables.ts';
import {readFteState,writeFteState} from './fte-tables.ts';
import {readAutomationState,writeAutomationState} from './automation-tables.ts';
import {readAccessState,writeAccessState} from './access-tables.ts';
import {readProvisioningState,writeProvisioningState} from './provisioning-store.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {emptyProvisioningState} from '../src/domain/provisioning.ts';
import {upgradeLegacyState} from '../src/domain/state-upgrade.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {fail} from '../src/domain/validation.ts';
import {authenticationOnlyChange} from './maintenance-auth.ts';
import {supabaseTls} from './supabase-tls.ts';
import {SupabaseControl,archiveEvents,validateControlUrl} from './supabase-control.ts';
import {claimCutover,completeInternalCutover,holdCutover,isInternalWriteLane,noteCutoverRejection,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';
import type {Client} from 'pg';
type Connection=Pick<Client,'query'>;
const quote=(value:string)=>'"'+value+'"';
export async function readPmState(client:Connection,scope:string):Promise<State>{
 const parts=PM_TABLES.map(def=>`'${def.table}',(select coalesce(jsonb_agg(to_jsonb(r) order by position),'[]') from pm_workspace.pm_${def.table} r where scope=$1)`);
 const data=await client.query('select jsonb_build_object('+parts.join(',')+') as tables',[scope]);
 const state=stateFromTables(data.rows[0].tables);
 state.fte=await readFteState(client,scope);
 const automation=await readAutomationState(client,scope);
 if(Object.values(automation).some(rows=>rows.length))state.automation=automation;
 const access=await readAccessState(client,scope);
 if(access.cutover||access.workspaceRoles.length||access.teamMemberships.length||access.projectTeams.length)state.access=access;
 const provisioning=await readProvisioningState(client,scope);
 if(provisioning.version||provisioning.assignments.length||provisioning.deprovisions.length||(provisioning.users?.length??0)||(provisioning.groupMappings?.length??0))state.provisioning=provisioning;
 const audit=await client.query(`select a.id,a.actor_id as "actorId",a.action,a.entity_id as "entityId",a.detail,a.created_at as "createdAt",r.request_id as "requestId",r.request_hash as "requestHash",r.result,a.changes from (select * from pm_workspace.pm_event_requests where scope=$1 order by position desc limit 100) r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id order by r.position`,[scope]);
 state.activity=audit.rows.map(row=>({...row,createdAt:new Date(row.createdAt).toISOString()}));const upgraded=upgradeLegacyState(state);validateState(upgraded);return upgraded;
}
export async function writePmState(client:Connection,scope:string,before:State,after:State):Promise<void>{
 validateState(after);if(!after.current)fail('STATE_DATA','Materialized domain state is required.',503);
 for(const def of PM_TABLES){
  const previous=new Map(tableRows(before,def).map(r=>[r.id,JSON.stringify(r)])),next=tableRows(after,def);
  const nextIds=new Set(next.map(row=>row.id));
  const removed=[...previous.keys()].filter(id=>!nextIds.has(id));
  if(removed.length){
   if(!def.allowDelete)fail('STATE_DATA','Permanent record deletion is not supported.',503);
   await client.query(`delete from pm_workspace.pm_${def.table} where scope=$1 and id=any($2::text[])`,[scope,removed]);
  }
  const changed=next.filter(row=>previous.get(row.id)!==JSON.stringify(row));if(!changed.length)continue;
  const fields=['position',...Object.keys(def.fields)],definition=['position integer',...Object.entries(def.fields).map(([name,type])=>quote(name)+' '+type)].join(',');
  await client.query(`insert into pm_workspace.pm_${def.table}(scope,${fields.map(quote).join(',')}) select $1,${fields.map(quote).join(',')} from jsonb_to_recordset($2::jsonb) as r(${definition}) on conflict(scope,id) do update set ${fields.filter(f=>f!=='id').map(f=>quote(f)+'=excluded.'+quote(f)).join(',')}`,[scope,JSON.stringify(changed)]);
 }
 await writeFteState(client,scope,before.fte,after.fte);
 await writeAutomationState(client,scope,before.automation??emptyAutomationState(),after.automation??emptyAutomationState());
 await writeAccessState(client,scope,before.access??emptyAccessState(),after.access??emptyAccessState());
 await writeProvisioningState(client,scope,before.provisioning??emptyProvisioningState(),after.provisioning??emptyProvisioningState());
}
export async function writePmAudit(client:Connection,scope:string,events:Activity[]):Promise<void>{
 if(!events.length)return;
 const visible=await archiveEvents(client as Client,scope,events);
 if(!visible.length)return;
 const json=JSON.stringify(visible);
 await client.query(`insert into pm_workspace.pm_event_requests(scope,event_id,request_id,request_hash,result) select $1,e->>'id',e->>'requestId',e->>'requestHash',e->'result' from jsonb_array_elements($2::jsonb) with ordinality as x(e,n) order by n on conflict(scope,event_id) do nothing`,[scope,json]);
 const conflict=await client.query(`select 1 from jsonb_array_elements($2::jsonb) e join pm_workspace.pm_event_requests r on r.scope=$1 and r.event_id=e->>'id' where r.request_id is distinct from e->>'requestId' or r.request_hash is distinct from e->>'requestHash' or r.result is distinct from e->'result' limit 1`,[scope,json]);
 if(conflict.rowCount)fail('CONTROL_CONFLICT','Audit request metadata differs from the saved event.',503);
}
/** One PostgreSQL transaction includes domain rows, receipts and immutable audit.
 * A lost COMMIT response is retried with the original request ID, never a new ID. */
export class PostgresStateStore implements StateStore {
 private pool:Pool;private scope:string;private active:PoolClient|null=null;private control:SupabaseControl;
 readonly cutover?:WriteCutover;
 readonly loginLimiter:PostgresLoginLimiter;
 readonly guardedOutbox?:PostgresGuardedOutbox;
 constructor(url:string,scope:string,pool?:Pool,cutover?:WriteCutover|((writer:Pool)=>WriteCutover)){
  validateControlUrl(url);this.scope=scope;this.control=new SupabaseControl(url,scope);
  this.pool=pool??new Pool({connectionString:url,ssl:supabaseTls(),max:1,connectionTimeoutMillis:10000,idleTimeoutMillis:10000,query_timeout:20000});this.pool.on('error',()=>{});
  this.cutover=typeof cutover==='function'?cutover(this.pool):cutover;
  this.loginLimiter=new PostgresLoginLimiter(url,this.pool,this.cutover?{scope,control:this.cutover}:undefined);
  if(this.cutover)this.guardedOutbox=new PostgresGuardedOutbox(this.pool,scope);
 }
 bauStore(){return new PostgresBauStore(this.pool,this.scope,this.cutover);}
 async close(){await this.pool.end();}
 async activityPage(query:ActivityQuery){return this.control.activityPage(query);}
 async bootstrapPage(memberId:string):Promise<BootstrapReadState>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresBootstrapReadRepository({query:async(text,params)=>client.query(text,params)},this.scope).read(memberId);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async taskContext(memberId:string):Promise<{actor:State['members'][number];context:TaskContext}>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);const db={query:async(text:string,params?:unknown[])=>client.query(text,params)},bootstrap=await new PostgresBootstrapReadRepository(db,this.scope).read(memberId),scope=actorScope(bootstrap.access,bootstrap.actor),cutover=bootstrap.access.cutover;return {actor:bootstrap.actor,context:await new PostgresTaskContextReadRepository(db,this.scope).read(scope,cutover?.mode??'COMPATIBILITY',cutover?.version??0)};};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async taskPage(scope:ActorScope,query:TaskQuery,now:Date):Promise<TaskQueryPage>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresTaskReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,now).queryTasks(scope,query);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async overviewPage(scope:ActorScope,query:OverviewQuery,now:Date):Promise<OverviewPage>{return this.readOverview(scope,query,now);}
 async taskDetailPage(scope:ActorScope,taskId:string,now:Date):Promise<TaskDetailPage>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresTaskDetailReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,now).queryTaskDetail(scope,taskId);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async actionPage(scope:ActorScope,query:ActionReadQuery,now:Date):Promise<ActionPage>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresActionReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,now).queryActions(scope,query);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async searchPage(scope:ActorScope,query:SearchReadQuery,kpis:readonly KpiRow[]):Promise<SearchPage>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresSearchReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,kpis).search(scope,query);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async outcomePage(scope:ActorScope,query:OutcomePortfolioQuery,kpis:KpiRow[],now:Date):Promise<OutcomePortfolioPage>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresOutcomeReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,kpis,now).queryOutcomes(scope,query);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async portfolioPage(scope:ActorScope,query:PortfolioQuery,kpis:readonly KpiRow[],now:Date):Promise<PortfolioPage>{
  const run=async(client:PoolClient)=>{await this.ensureMigrated(client);return new PostgresPortfolioReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,kpis,now).queryPortfolio(scope,query);};
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');const page=await run(client);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async projectReviewPage(scope:ActorScope,query:ProjectReviewQuery,now:Date,readers:ProjectReviewSourceReaders):Promise<ProjectReviewPage>{
  const client=await this.pool.connect();
  try{
   await client.query('begin isolation level repeatable read read only');await this.ensureMigrated(client);
   const db={
    query:async(text:string,params?:unknown[])=>client.query(text,params),
    optionalQuery:async(text:string,params?:unknown[])=>{
     await client.query('savepoint wr1_fte');
     try{return await client.query(text,params);}
     catch(error){await client.query('rollback to savepoint wr1_fte');throw error;}
     finally{await client.query('release savepoint wr1_fte');}
    }
   };
   const page=await new PostgresProjectReviewReadRepository(db,this.scope,now,readers).queryProjectReview(scope,query);
   await client.query('commit');return page;
  }catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 private async readOverview(scope:ActorScope,query:OverviewQuery,now:Date):Promise<OverviewPage>{
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');await this.ensureMigrated(client);const page=await new PostgresOverviewReadRepository({query:async(text,params)=>client.query(text,params)},this.scope,now).queryOverview(scope,query);await client.query('commit');return page;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async receipt(actor:string,request:string){
  if(!this.active)fail('WRITER_REQUIRED','Receipt lookup requires the transaction.',503);
  // A BAU Task and its immutable occurrence mapping are written in the same transaction.
  const provenance=this.cutover&&/^bau_[a-f0-9]{38}$/.test(request)?`,exists (
   select 1 from pm_workspace.pm_event_requests er
   join pm_workspace.activity_events e on e.scope=er.scope and e.id=er.event_id
   where er.scope=r.scope and er.request_id=r.request_id and er.request_hash=r.request_hash and er.result=r.result
    and e.actor_id=r.actor_id and (e.action<>'CREATE_TASK' or not exists (
     select 1 from pm_workspace.bau_occurrences o where o.scope=r.scope and o.task_id=r.result->>'id'
    ))
  ) as workspace_origin`:'';
  const {rows:[result]}=await this.active.query(`select r.request_hash,r.result${provenance}
   from pm_workspace.request_receipts r where r.scope=$1 and r.actor_id=$2 and r.request_id=$3`,[this.scope,actor,request]);
  if(!result)return null;
  return {requestHash:result.request_hash,result:result.result,...(result.workspace_origin===true?{nativeWorkspaceOrigin:true as const}:{})};
 }
 private async ensureMigrated(client:Connection){const result=await client.query('select 1 from pm_workspace.pm_storage where scope=$1',[this.scope]);if(!result.rowCount)fail('MIGRATION_REQUIRED','PM data migration is not complete. Please retry shortly.',503);}
 async load():Promise<State>{
  if(this.active){await this.ensureMigrated(this.active);return readPmState(this.active,this.scope);}
  const client=await this.pool.connect();try{await client.query('begin isolation level repeatable read read only');await this.ensureMigrated(client);const state=await readPmState(client,this.scope);await client.query('commit');return state;}catch(error){await client.query('rollback').catch(()=>{});throw error;}finally{client.release();}
 }
 async withWriter<T>(work:()=>Promise<T>,cutoverIntent?:KpiWriteIntent):Promise<T>{
  const client=await this.pool.connect().catch(error=>{if(cutoverIntent)holdCutover();throw error;});
  const internalIntent=cutoverIntent&&isInternalWriteLane(cutoverIntent.lane)?cutoverIntent:undefined;
  let commitStarted=false,discard=false,rejection:unknown;
  try{
   await client.query('begin');await client.query("set local lock_timeout='5s'");await client.query("set local statement_timeout='20s'");
   const lock=await client.query('select pg_try_advisory_xact_lock(hashtextextended($1,0)) as acquired',['pm_workspace:'+this.scope]);if(!lock.rows[0].acquired)fail('WRITER_BUSY','Another request is saving. Retry the same request.',503);
   if(internalIntent)await claimCutover(client,this.scope,internalIntent);
   this.active=client;const result=await work();
   if(internalIntent)await completeInternalCutover(client,this.scope,internalIntent);
   commitStarted=true;
   const commit=await client.query('commit');
   if(cutoverIntent&&commit.command!=='COMMIT')holdCutover();
   return result;
  }catch(error){
   const rollback=await client.query('rollback').catch(()=>null);
   discard=rollback?.command!=='ROLLBACK';
   if(!commitStarted&&!discard)rejection=error;
   if(cutoverIntent&&(commitStarted||discard))holdCutover();
   throw error;
  }finally{
   this.active=null;client.release(discard);
   await noteCutoverRejection(this.cutover,cutoverIntent,rejection);
  }
 }
 async save(before:State,after:State,cutoverIntent?:KpiWriteIntent):Promise<void>{
  const client=this.active;if(!client)fail('WRITER_REQUIRED','Saving requires a database transaction.',503);
  const gate=await client.query("select body from pm_workspace.kpi_documents where kind='system' and id='writes'");if(!gate.rowCount||gate.rows[0].body.readOnly&&!authenticationOnlyChange(before,after))fail('READ_ONLY','Workspace is read-only for maintenance.',503);
  if(cutoverIntent){
   if(!this.cutover||(cutoverIntent.lane!=='workspace'&&!isInternalWriteLane(cutoverIntent.lane)))holdCutover();
   if(cutoverIntent.lane==='workspace')await claimCutover(client,this.scope,cutoverIntent);
  }
  await writePmState(client,this.scope,before,after);
  const known=new Set(before.activity.map(e=>e.id));await writePmAudit(client,this.scope,after.activity.filter(e=>!known.has(e.id)));
 }
}
