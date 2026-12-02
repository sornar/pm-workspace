import type {Pool,PoolClient} from 'pg';
import {readPmState,writePmAudit,writePmState} from './postgres-state.ts';
import type {BauLedger,BauReceipt,BauSnapshot,BauGeneratedOccurrence,BauStore,BauHistoryData,BauHistoryPage} from './bau-service.ts';
import {decodeBauScheduleDocument,encodeBauScheduleDocument} from './bau-schedule-document.ts';
import {fail} from '../src/domain/validation.ts';
import {claimCutover,holdCutover,noteCutoverRejection,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';

const clone=<T>(x:T):T=>structuredClone(x);
const identity=(a:string,b:string)=>JSON.stringify([a,b]);
async function ledger(client:PoolClient,scope:string):Promise<BauLedger>{
 // A pg Client must not execute overlapping queries; pg@9 will reject that usage.
 const schedules=await client.query('select id,body from pm_workspace.bau_schedules where scope=$1 order by id',[scope]);
 const occurrences=await client.query('select schedule_id,original_recurrence_id::text as nominal,body from pm_workspace.bau_occurrences where scope=$1 order by schedule_id,original_recurrence_id',[scope]);
 const receipts=await client.query('select actor_id,request_id,body from pm_workspace.bau_receipts where scope=$1 order by actor_id,request_id',[scope]);
 const documents=schedules.rows.map(row=>{
  const document=decodeBauScheduleDocument(row.body);
  if(document.schedule.id!==String(row.id))fail('STATE_DATA','BAU schedule document identity mismatch.',503);
  return document;
 });
 return {
  schedules:Object.fromEntries(documents.map(row=>[row.schedule.id,row.schedule])),
  overrides:Object.fromEntries(documents.flatMap(row=>Object.entries(row.overrides))),
  occurrences:Object.fromEntries(occurrences.rows.map(row=>[identity(String(row.schedule_id),String(row.nominal)),row.body as BauGeneratedOccurrence])),
  receipts:Object.fromEntries(receipts.rows.map(row=>[identity(String(row.actor_id),String(row.request_id)),row.body as BauReceipt])),
 };
}
async function persist(client:PoolClient,scope:string,before:BauSnapshot,after:BauSnapshot):Promise<void> {
 const stateChanged=JSON.stringify(before.state)!==JSON.stringify(after.state);
 const ledgerChanged=JSON.stringify(before.ledger)!==JSON.stringify(after.ledger);
 // A committed receipt replay is a read. Maintenance must block new writes, not recovery.
 if(!stateChanged&&!ledgerChanged)return;
 const gate=await client.query("select body from pm_workspace.kpi_documents where kind='system' and id='writes'");
 if(!gate.rowCount||gate.rows[0].body?.readOnly)fail('READ_ONLY','Workspace is read-only for maintenance.',503);
 // Write PM Task rows and the native PM request audit before sidecars IN THIS SAME transaction.
 if(stateChanged){
  await writePmState(client,scope,before.state,after.state);
  const seen=new Set(before.state.activity.map(e=>e.id));
  await writePmAudit(client,scope,after.state.activity.filter(e=>!seen.has(e.id)));
 }
 for(const [id,row] of Object.entries(after.ledger.schedules)){
  const previous=before.ledger.schedules[id];
  const document=encodeBauScheduleDocument(row,after.ledger.overrides);
  const previousDocument=previous?encodeBauScheduleDocument(previous,before.ledger.overrides):undefined;
  if(JSON.stringify(previousDocument)===JSON.stringify(document))continue;
  const body=JSON.stringify(document);
  if(!previous){
   const result=await client.query('insert into pm_workspace.bau_schedules(scope,id,team_id,version,status,body) values($1,$2,$3,$4,$5,$6) on conflict do nothing returning id',
    [scope,id,row.teamId,row.version,row.status,body]);
   if(result.rowCount!==1)fail('CONFLICT','Schedule identity already exists.',409);
  }else{
   if(row.version!==previous.version+1)fail('CONFLICT','Schedule version must advance by one.',409);
   const result=await client.query('update pm_workspace.bau_schedules set version=$3,status=$4,body=$5 where scope=$1 and id=$2 and version=$6 returning id',
    [scope,id,row.version,row.status,body,previous.version]);
   if(result.rowCount!==1)fail('CONFLICT','Schedule version changed concurrently.',409);
  }
  // Preserve the same detached rule/template/override document in the immutable version ledger.
  await client.query('insert into pm_workspace.bau_schedule_versions(scope,schedule_id,version,body) values($1,$2,$3,$4)',
   [scope,id,row.version,body]);
 }
 for(const [id,row] of Object.entries(after.ledger.occurrences)){
  const previous=before.ledger.occurrences[id];
  if(previous){if(JSON.stringify(previous)!==JSON.stringify(row))fail('CONFLICT','Generated BAU mapping cannot change.',409);continue;}
  await client.query('insert into pm_workspace.bau_occurrences(scope,schedule_id,original_recurrence_id,task_id,body) values($1,$2,$3,$4,$5)',
   [scope,row.scheduleId,row.originalRecurrenceId,row.taskId,JSON.stringify(row)]);
 }
 for(const [compound,row] of Object.entries(after.ledger.receipts)){
  const previous=before.ledger.receipts[compound];
  if(previous){if(JSON.stringify(previous)!==JSON.stringify(row))fail('CONFLICT','BAU receipt cannot change.',409);continue;}
  const [actorId,requestId] = JSON.parse(compound) as [string,string];
  await client.query('insert into pm_workspace.bau_receipts(scope,actor_id,request_id,body) values($1,$2,$3,$4)',
   [scope,actorId,requestId,JSON.stringify(row)]);
 }
}
/** Transactional BAU sidecar in the SAME PM writer lock/transaction as generated Tasks. */
export class PostgresBauStore implements BauStore {
 readonly scope:string;
 readonly cutover?:WriteCutover;
 private pool:Pool;
 constructor(pool:Pool,scope:string,cutover?:WriteCutover){this.pool=pool;this.scope=scope;this.cutover=cutover;}
 private async load(client:PoolClient):Promise<BauSnapshot>{
  const marker=await client.query('select 1 from pm_workspace.pm_storage where scope=$1',[this.scope]);
  if(!marker.rows.length)fail('MIGRATION_REQUIRED','PM workspace is not initialized.',503);
  return {state:await readPmState(client,this.scope),ledger:await ledger(client,this.scope)};
 }
 async read<T>(work:(draft:BauSnapshot)=>T|Promise<T>):Promise<T>{
  const client=await this.pool.connect();
  try{
   await client.query('begin isolation level repeatable read read only');
   const snapshot=await this.load(client),result=await work(snapshot);
   await client.query('commit');return clone(result);
  }catch(error){await client.query('rollback').catch(()=>{});throw error;}
  finally{client.release();}
 }
 async readHistory<T>(scheduleId:string,page:BauHistoryPage,work:(draft:BauSnapshot,history:BauHistoryData)=>T|Promise<T>):Promise<T>{
  const client=await this.pool.connect();
  try{
   await client.query('begin isolation level repeatable read read only');
   const snapshot=await this.load(client);
   const count=await client.query('select count(*)::int as total from pm_workspace.bau_schedule_versions where scope=$1 and schedule_id=$2',[this.scope,scheduleId]);
   const versions=await client.query('select version,body from pm_workspace.bau_schedule_versions where scope=$1 and schedule_id=$2 order by version desc limit $3 offset $4',
    [this.scope,scheduleId,page.limit,page.offset]);
   const items=versions.rows.map(row=>{
    const entry=decodeBauScheduleDocument(row.body);
    if(entry.schedule.id!==scheduleId||entry.schedule.version!==row.version)fail('STATE_DATA','Invalid BAU version identity.',503);
    return entry;
   });
   const result=await work(snapshot,{items,total:count.rows[0].total});
   await client.query('commit');return clone(result);
  }catch(error){await client.query('rollback').catch(()=>{});throw error;}
  finally{client.release();}
 }
 async transact<T>(work:(draft:BauSnapshot,claimWrite?:()=>Promise<void>,readTaskReceipt?:(actorId:string,requestId:string)=>Promise<boolean>)=>Promise<T>,intent?:KpiWriteIntent):Promise<T>{
  const client=await this.pool.connect().catch(error=>{if(intent)holdCutover();throw error;});
  let commitStarted=false,discard=false,rejection:unknown;
  try{
   await client.query('begin');
   await client.query("set local lock_timeout='5s'");
   await client.query("set local statement_timeout='30s'");
   // Same lock used by PostgresStateStore.withWriter: never commit BAU occurrence without the PM Task.
   await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",['pm_workspace:'+this.scope]);
   const before=await this.load(client),after=clone(before);
   const readTaskReceipt=async(actorId:string,requestId:string)=>{
    const result=await client.query('select 1 from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',
     [this.scope,actorId,requestId]);
    return Boolean(result.rowCount);
   };
   const result=await work(after,this.cutover&&intent?()=>claimCutover(client,this.scope,intent):undefined,readTaskReceipt);
   await persist(client,this.scope,before,after);
   commitStarted=true;
   const committed=await client.query('commit');
   if(intent&&committed.command!=='COMMIT')holdCutover();
   return clone(result);
  }catch(error){
   const rollback=await client.query('rollback').catch(()=>null);
   discard=rollback?.command!=='ROLLBACK';
   if(intent&&(commitStarted||discard))holdCutover();
   rejection=error;
   throw error;
  }finally{
   client.release(discard);
   await noteCutoverRejection(this.cutover,intent,rejection);
  }
 }
}
