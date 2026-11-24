import {supabaseTls} from './supabase-tls.ts';
import {postgresTransaction,transactionFailure} from './postgres-failed-transaction.ts';
import {postgresSavepoint} from './period-savepoints.ts';
import {DemoKpiTransactionScope} from './demo-kpi-transaction-scope.ts';
import {PostgresKpiTransactionScope} from './postgres-kpi-transaction-scope.ts';
import {assertKpiCloneIsolated} from './kpi-clone-isolation.ts';
import {PostgresKpiPeriodStore} from './kpi-period-postgres.ts';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {Pool} from 'pg';
import {DomainError,fail,record} from '../src/domain/validation.ts';
import {validateControlUrl} from './supabase-control.ts';
import type {KpiTransaction,JsonDoc} from './kpi-protocol.ts';
import {DEFAULT_TEAMS,DEFAULT_WORKSTREAM_TEAM_ID} from '../src/domain/model.ts';

export type KpiRow=Record<string,unknown> & {id:number;team:string;team_id:string;workstream_id:string|null};
export interface KpiTeam {team_id:string;team_name:string;sort_order:number;is_active:boolean;}
export interface KpiWorkstream {id:string;team_id:string;name:string;is_active:boolean;}
export interface KpiStore {get(ids:number[]):Promise<KpiRow[]>;list(limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>):Promise<KpiRow[]>;teams():Promise<KpiTeam[]>;workstreams():Promise<KpiWorkstream[]>;transaction<T>(work:(tx:KpiTransaction)=>Promise<T>):Promise<T>;}
const fields=['id','name','owner','team','team_id','workstream_id','department','target','actual','unit','start_date','end_date','remark','smart','sort_order','rating_grade','midyear_comment','yearend_comment','rating_criteria','last_year_result','rating_justification'];
const dbFields=['id','name','owner','team','team_id','workstream_scope','workstream_id','department','target','actual','unit','start_date','end_date','remark','smart','sort_order','rating_grade','midyear_comment','yearend_comment','rating_criteria','last_year_result','rating_justification'];
export function validateKpiRows(value:unknown):KpiRow[]{
 if(!Array.isArray(value)||value.length<1||value.length>200)fail('VALIDATION','Send 1–200 KPI rows.',400);
 const ids=new Set<number>();
 return value.map(input=>{
  const row=record(input);
  if(Object.keys(row).some(key=>!fields.includes(key)))fail('VALIDATION','Unknown KPI field.',400);
  const id=row.id;if(typeof id!=='number'||!Number.isSafeInteger(id)||id<1||ids.has(id))fail('VALIDATION','Invalid or duplicate KPI ID.',400);ids.add(id);
  for(const key of ['name','owner','team','team_id','unit'])if(typeof row[key]!=='string'||!row[key].trim()||row[key].length>500)fail('VALIDATION',`Invalid KPI ${key}.`,400);
  const workstream=row.workstream_id;if(workstream!=null&&(typeof workstream!=='string'||!workstream.trim()||workstream.length>250))fail('VALIDATION','Invalid KPI workstream_id.',400);
  for(const key of ['department','remark','midyear_comment','yearend_comment','rating_justification'])if(row[key]!=null&&(typeof row[key]!=='string'||row[key].length>20000))fail('VALIDATION',`Invalid KPI ${key}.`,400);
  for(const key of ['target','actual'])if(typeof row[key]!=='number'||!Number.isFinite(row[key]))fail('VALIDATION',`Invalid KPI ${key}.`,400);
  if(row.last_year_result!=null&&(typeof row.last_year_result!=='number'||!Number.isFinite(row.last_year_result)))fail('VALIDATION','Invalid last year result.',400);
  if(!Number.isInteger(row.rating_grade)||Number(row.rating_grade)<1||Number(row.rating_grade)>5||!Number.isSafeInteger(row.sort_order)||Math.abs(Number(row.sort_order))>2147483647)fail('VALIDATION','Invalid rating or ordering.',400);
  for(const key of ['start_date','end_date']){const date=row[key];if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)fail('VALIDATION','Invalid KPI date.',400);}
  if(String(row.end_date)<String(row.start_date))fail('VALIDATION','KPI end date must follow start date.',400);
  for(const key of ['smart','rating_criteria']){record(row[key]);if(JSON.stringify(row[key]).length>50000)fail('VALIDATION','KPI detail is too large.',400);}
  const criteria=record(row.rating_criteria),thresholds=['rating2Min','rating3Min','rating4Min','rating5Min'].map(k=>criteria[k]);
  if(Object.keys(criteria).length&&thresholds.some((v,i)=>typeof v!=='number'||!Number.isFinite(v)||(i>0&&Number(v)<=Number(thresholds[i-1]))))fail('VALIDATION','Rating thresholds must be finite numbers in ascending order.',400);
  return {...row,id,team:String(row.team),team_id:String(row.team_id),workstream_id:workstream==null?null:String(workstream),department:row.department??null,remark:row.remark??null,last_year_result:row.last_year_result??null,midyear_comment:row.midyear_comment??'',yearend_comment:row.yearend_comment??'',rating_justification:row.rating_justification??''} as KpiRow;
 });
}
export function validateKpiIds(value:unknown):number[]{if(!Array.isArray(value)||value.length<1||value.length>200||value.some(id=>typeof id!=='number'||!Number.isSafeInteger(id)||id<1))fail('VALIDATION','Invalid KPI IDs.',400);return [...new Set(value)] as number[];}

function demoTeams():KpiTeam[]{return DEFAULT_TEAMS.map(team=>({team_id:team.id,team_name:team.name,sort_order:team.sortOrder,is_active:team.active}));}
function demoWorkstreams():KpiWorkstream[]{return [
 {id:'MASTER_DATA',team_id:DEFAULT_WORKSTREAM_TEAM_ID,name:'Master Data',is_active:true},
 {id:'ORDERING',team_id:DEFAULT_WORKSTREAM_TEAM_ID,name:'Ordering',is_active:true},
 {id:'ALLOCATION',team_id:DEFAULT_WORKSTREAM_TEAM_ID,name:'Allocation Management',is_active:true}
];}
function classificationMessage(rows:KpiRow[],teams:KpiTeam[],workstreams:KpiWorkstream[]):string|undefined {
 for(const row of rows){const team=teams.find(t=>t.team_id===row.team_id&&t.team_name===row.team&&t.is_active);if(!team)return 'Choose an active KPI team.';if(row.workstream_id){const workstream=workstreams.find(w=>w.id===row.workstream_id&&w.team_id===row.team_id&&w.is_active);if(!workstream)return 'Choose an active Workstream from the same Team.';}}
 return undefined;
}
function assertClassification(rows:KpiRow[],teams:KpiTeam[],workstreams:KpiWorkstream[]):void {
 const message=classificationMessage(rows,teams,workstreams);if(message)fail('VALIDATION',message,400);
}

// These guards cover the same resolved path in this process only. They are not
// a cross-process lock, an alias detector or durable recovery evidence.
const uncertainDemoKpiPaths=new Set<string>();
type DemoKpiPathState={active:boolean;generation:number};
const demoKpiPathStates=new Map<string,DemoKpiPathState>();
const demoKpiPathKey=(value:string)=>{const absolute=resolve(value);return process.platform==='win32'?absolute.toLowerCase():absolute;};
function demoKpiPathState(key:string):DemoKpiPathState {
 let state=demoKpiPathStates.get(key);if(!state){state={active:false,generation:0};demoKpiPathStates.set(key,state);}return state;
}
function demoKpiWriteUncertain(cause?:unknown):never {
 const error=new DomainError('WRITE_UNCERTAIN','Demo KPI write could not be confirmed. Preserve the original request and inspect the snapshot before resuming.',503);
 Object.assign(error,{outcome:'unknown'});
 if(cause!==undefined)Object.defineProperty(error,'cause',{value:cause});
 throw error;
}
function receiptDocument(value:unknown):JsonDoc {
 if(!value||typeof value!=='object'||Array.isArray(value))fail('RECEIPT_CORRUPT','KPI receipt cannot be verified.',503);
 return value as JsonDoc;
}
// File snapshots use JSON number semantics, where -0 and 0 serialize alike.
// Normalize only plain data; the roundtrip check still rejects other lossy values.
function normalizeDemoJsonZeros<T>(value:T):T {
 const seen=new Set<object>();
 function visit(v:unknown):unknown {
  if(typeof v==='number')return Object.is(v,-0)?0:v;
  if(!v||typeof v!=='object'||seen.has(v))return v;
  const proto=Object.getPrototypeOf(v);
  if(proto!==Object.prototype&&proto!==Array.prototype&&proto!==null)return v;
  seen.add(v);
  for(const key of Object.keys(v)){
   const descriptor=Object.getOwnPropertyDescriptor(v,key)!;
   if('value' in descriptor)Object.defineProperty(v,key,{...descriptor,value:visit(descriptor.value)});
  }
  return v;
 }
 return visit(value) as T;
}

/** Demo data never connects to Supabase. Each test server supplies its own path. */
export class DemoKpiStore implements KpiStore{
 private rows:KpiRow[]=[];private docs:Record<string,JsonDoc>={'system:writes':{readOnly:false},'system:kpi-writes':{readOnly:false}};private receipts:Record<string,JsonDoc>={};private audit:JsonDoc[]=[];private ready:Promise<void>;private pending:Promise<unknown>=Promise.resolve();private path?:string;private pathKey?:string;private pathState?:DemoKpiPathState;private generation=0;
 constructor(path?:string){const file=path?resolve(path):undefined;this.path=file;this.pathKey=file?demoKpiPathKey(file):undefined;this.pathState=this.pathKey?demoKpiPathState(this.pathKey):undefined;this.generation=this.pathState?.generation??0;this.ready=file?readFile(file,'utf8').then(raw=>{const value=normalizeDemoJsonZeros(JSON.parse(raw));if(Array.isArray(value))this.rows=value;else{this.rows=value.rows;this.docs={'system:kpi-writes':{readOnly:false},...value.docs};this.receipts=value.receipts;this.audit=value.audit;}}).catch(error=>{if(error.code!=='ENOENT')throw error;}):Promise.resolve();}
 private requireCertain(){if(this.pathKey&&uncertainDemoKpiPaths.has(this.pathKey))demoKpiWriteUncertain();}
 private requireCurrent(){this.requireCertain();if(this.pathState&&(this.pathState.active||this.generation!==this.pathState.generation))demoKpiWriteUncertain();}
 async get(ids:number[]){const wanted=new Set(validateKpiIds(ids));await this.ready;await this.pending;this.requireCurrent();return structuredClone(this.rows.filter(row=>wanted.has(row.id)));}
 async list(limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>){await this.ready;await this.pending;this.requireCurrent();const rows=visibleTeamIds?[...this.rows].filter(row=>visibleTeamIds.has(row.team_id)):this.rows;return structuredClone([...rows].sort((a,b)=>Number(a.sort_order)-Number(b.sort_order)||a.id-b.id).slice(offset,offset+limit));}
 async teams(){return demoTeams();}
 async workstreams(){return demoWorkstreams();}
 transaction<T>(work:(tx:KpiTransaction)=>Promise<T>):Promise<T>{const operation=this.pending.then(async()=>{
  await this.ready;this.requireCertain();const guard=this.pathState;
  if(guard?.active){if(this.pathKey)uncertainDemoKpiPaths.add(this.pathKey);demoKpiWriteUncertain();}
  if(guard&&this.generation!==guard.generation)demoKpiWriteUncertain();
  if(guard)guard.active=true;
  try{
  const current={rows:this.rows,docs:this.docs,receipts:this.receipts,audit:this.audit};let next=structuredClone(current),savepointActive=false;assertKpiCloneIsolated(next);
  const scope=new DemoKpiTransactionScope();
  const staged=<V>(value:V):V=>{const copy=structuredClone(value);assertKpiCloneIsolated(copy);return this.path?normalizeDemoJsonZeros(copy):copy;};
  const tx:KpiTransaction={withSavepoint:work=>scope.operation(async()=>{
    if(savepointActive)throw Error('Nested KPI savepoints are not supported.');
    const saved=structuredClone(next);savepointActive=true;
    try{try{return {ok:true,value:await scope.runChild(work)};}catch(error){next=saved;if(scope.poisoned)throw scope.error;return {ok:false,error};}}finally{savepointActive=false;}
   }),teams:()=>scope.operation(()=>this.teams()),workstreams:()=>scope.operation(()=>this.workstreams()),
   get:ids=>scope.operation(async()=>structuredClone(next.rows.filter(r=>ids.includes(r.id)))),
   put:rows=>scope.operation(async()=>{const input=staged(rows);scope.assertActive();const teams=await this.teams();scope.assertActive();const workstreams=await this.workstreams();scope.assertActive();assertClassification(input,teams,workstreams);const working=next.rows.slice();const prepared=input.map(row=>{const index=working.findIndex(r=>r.id===row.id),now=new Date().toISOString();const saved={...row,pm_revision:Number(index<0?0:working[index].pm_revision??0)+1,created_at:index<0?now:working[index].created_at,updated_at:now};if(index<0)working.push(saved);else working[index]=saved;return saved;});const result=structuredClone(prepared);scope.assertActive();next.rows=working;return result;}),
   drop:ids=>scope.operation(async()=>{next.rows=next.rows.filter(r=>!ids.includes(r.id));}),
   document:(kind,id)=>scope.operation(async()=>structuredClone(next.docs[kind+':'+id]??null)),
   documents:kind=>scope.operation(async()=>structuredClone(Object.entries(next.docs).filter(([key])=>key.startsWith(kind+':')).map(([,v])=>v))),
   writeDocument:(kind,id,doc)=>scope.operation(async()=>{const copy=staged(doc);scope.assertActive();next.docs[kind+':'+id]=copy;}),
   receipt:id=>scope.operation(async()=>Object.hasOwn(next.receipts,id)?structuredClone(receiptDocument(next.receipts[id])):null),
   writeReceipt:(id,doc)=>scope.operation(async()=>{if(Object.hasOwn(next.receipts,id))fail('CONFLICT','Receipt already exists.',409);const copy=staged(doc);scope.assertActive();Object.defineProperty(next.receipts,id,{value:copy,writable:true,enumerable:true,configurable:true});}),
   audit:doc=>scope.operation(async()=>{const copy=staged(doc);scope.assertActive();next.audit.push(copy);}),
   events:(limit,offset)=>scope.operation(async()=>structuredClone([...next.audit].reverse().slice(offset,offset+limit)))};
  const result=await scope.runRoot(()=>work(tx));this.requireCertain();const committed=structuredClone(next),resultCopy=structuredClone(result);assertKpiCloneIsolated(committed);assertKpiCloneIsolated(resultCopy);
  if(this.path){normalizeDemoJsonZeros(committed);normalizeDemoJsonZeros(resultCopy);const serialized=JSON.stringify(committed);if(!isDeepStrictEqual(committed,JSON.parse(serialized)))throw new TypeError('Demo KPI snapshot is not JSON-roundtrippable.');const changed=serialized!==JSON.stringify(current);if(changed&&guard&&guard.generation>=Number.MAX_SAFE_INTEGER){if(this.pathKey)uncertainDemoKpiPaths.add(this.pathKey);demoKpiWriteUncertain();}await mkdir(dirname(this.path),{recursive:true});try{await writeFile(this.path+'.tmp',serialized,'utf8');this.requireCertain();await rename(this.path+'.tmp',this.path);this.requireCertain();}catch(error){if(this.pathKey)uncertainDemoKpiPaths.add(this.pathKey);demoKpiWriteUncertain(error);}if(changed&&guard){guard.generation++;this.generation=guard.generation;}}this.rows=committed.rows;this.docs=committed.docs;this.receipts=committed.receipts;this.audit=committed.audit;return resultCopy;
  }finally{if(guard)guard.active=false;}
 });this.pending=operation.catch(()=>{});return operation;}
 async save(rows:KpiRow[]){return this.transaction(tx=>tx.put(rows));}
 async remove(ids:number[]){return this.transaction(tx=>tx.drop(ids));}
}

/** Dedicated server role, fixed tables and parameterized values; never a REST proxy. */
export class PostgresKpiStore implements KpiStore{
 private pool:Pool;private scope:string;
 constructor(url:string,scope:string,pool?:Pool){validateControlUrl(url);this.scope=scope;this.pool=pool??new Pool({connectionString:url,ssl:supabaseTls(),max:1,idleTimeoutMillis:1000,connectionTimeoutMillis:10000,query_timeout:15000,statement_timeout:12000,application_name:'pm-workspace-kpi'});this.pool.on('error',()=>{});}
 /** KP1 shares this existing server-role pool and its KPI transaction lock. */
 periodStore():PostgresKpiPeriodStore{return new PostgresKpiPeriodStore(this.pool,this.scope);}
 async close(){await this.pool.end();}
 async transaction<T>(work:(tx:KpiTransaction)=>Promise<T>):Promise<T>{
  const client=await this.pool.connect();return postgresTransaction(client,async(transaction)=>{
   type FailureNode=Readonly<{value:unknown;previous:FailureNode|null}>;
   let failures:FailureNode|null=null;
   const currentFailures=():FailureNode|null=>failures;
   const recordFailure=(value:unknown):void=>{failures={value,previous:failures};};
   const latch=(value:unknown):void=>{
    recordFailure(value);transaction.markUncertain();
    try{transaction.fail(value,{outcome:'uncertain'});}catch(notificationError){recordFailure(notificationError);}
   };
   const snapshotFailures=():unknown[]=>{
    const reversed:unknown[]=[];
    for(let node=failures;node;node=node.previous)Object.defineProperty(reversed,reversed.length,{value:node.value,writable:true,enumerable:true,configurable:true});
    const values:unknown[]=[];
    for(let i=reversed.length-1;i>=0;i--)Object.defineProperty(values,values.length,{value:reversed[i],writable:true,enumerable:true,configurable:true});
    return values;
   };
   const scope=new PostgresKpiTransactionScope(error=>latch(error));
   const rawQuery=async(sql:string,params?:unknown[])=>{
    transaction.checkSocket();
    const pendingFailure=currentFailures();if(pendingFailure)throw pendingFailure.value;
    try{const result=await client.query(sql,params);transaction.checkSocket();return result;}
    catch(error){const failure=transactionFailure('KPI transaction query failed.',[error]);latch(failure);throw error;}
   };
   try{
    await rawQuery('begin');await rawQuery("set local lock_timeout='5s'");await rawQuery("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
    const query=(sql:string,params?:unknown[])=>{scope.assertActive();return rawQuery(sql,params);};
    let savepointActive=false;
    const poisonSavepoint=(error:unknown)=>{latch(error);};
    const commandSavepoint=postgresSavepoint(sql=>query(sql),poisonSavepoint,'kpi_command_work');
    const putSavepoint=postgresSavepoint(sql=>query(sql),poisonSavepoint,'kpi_put');
    const guardedOperation=<V>(work:()=>Promise<V>):Promise<V>=>scope.operation(async()=>{
     try{return await work();}catch(error){latch(transactionFailure('KPI transaction operation failed.',[error]));throw error;}
    });
   const tx:KpiTransaction={
    withSavepoint:work=>scope.operation(async()=>{
     if(savepointActive)throw Error('Nested KPI savepoints are not supported.');
     savepointActive=true;
     try{return await commandSavepoint(()=>scope.runChild(work));}finally{savepointActive=false;}
    }),
    teams:()=>guardedOperation(async()=>(await query('select team_id,team_name,sort_order,is_active from public.teams order by sort_order,team_name')).rows),
    workstreams:()=>guardedOperation(async()=>(await query('select id,"teamId" as team_id,name,coalesce(active,true) as is_active from pm_workspace.pm_workstreams where scope=$1 order by position,id',[this.scope])).rows),
    get:ids=>guardedOperation(async()=>(await query('select *, start_date::text as start_date,end_date::text as end_date from public.kpis where id=any($1::bigint[]) for update',[ids])).rows.map(normalizeDatabaseRow)),
    put:rows=>scope.operation(async()=>{
     const attempted=await putSavepoint(async()=>{
      let localValidation=false;
      try{
       const payload=rows.map(row=>{
        const snapshot=Object.assign(Object.create(null) as KpiRow,row);delete snapshot.toJSON;
        if(snapshot.workstream_id!=null&&(typeof snapshot.workstream_id!=='string'||!snapshot.workstream_id.trim())){localValidation=true;fail('VALIDATION','Invalid KPI workstream_id.',400);}
        snapshot.workstream_scope=snapshot.workstream_id?this.scope:null;return snapshot;
       });
       const teamRows=await query('select team_id,team_name,is_active from public.teams where is_active=true and team_id=any($1::text[])',[[...new Set(payload.map(r=>r.team_id))]]);
       const workstreamRows=await query('select id,"teamId" as team_id,coalesce(active,true) as is_active from pm_workspace.pm_workstreams where scope=$1 and id=any($2::text[])',[this.scope,[...new Set(payload.map(r=>r.workstream_id).filter(Boolean))]]);
       const message=classificationMessage(payload,teamRows.rows,workstreamRows.rows.map((w:{id:string;team_id:string;is_active:boolean})=>({...w,name:w.id})));
       if(message){localValidation=true;fail('VALIDATION',message,400);}
       const sql=`insert into public.kpis (${dbFields.join(',')}) select ${dbFields.join(',')} from jsonb_populate_recordset(null::public.kpis,$1::jsonb) on conflict(id) do update set ${dbFields.filter(f=>f!=='id').map(f=>`${f}=excluded.${f}`).join(',')} returning *,start_date::text as start_date,end_date::text as end_date`;
       let serialized:string|undefined;
       try{serialized=JSON.stringify(payload);}catch(error){const failure=transactionFailure('KPI put serialization failed.',[error]);latch(failure);throw failure;}
       return (await query(sql,[serialized])).rows.map(normalizeDatabaseRow);
      }catch(error){
       if(!localValidation)latch(transactionFailure('KPI put failed.',[error]));
       throw error;
      }
     });
     if(attempted.ok)return attempted.value;
     throw attempted.error;
    }),
    drop:ids=>guardedOperation(async()=>{await query('delete from public.kpis where id=any($1::bigint[])',[ids]);}),
    document:(kind,id)=>guardedOperation(async()=>(await query('select body from pm_workspace.kpi_documents where kind=$1 and id=$2',[kind,id])).rows[0]?.body??null),
    documents:kind=>guardedOperation(async()=>(await query('select body from pm_workspace.kpi_documents where kind=$1 order by id',[kind])).rows.map(r=>r.body)),
    writeDocument:(kind,id,doc)=>guardedOperation(async()=>{await query('insert into pm_workspace.kpi_documents(kind,id,body) values($1,$2,$3) on conflict(kind,id) do update set body=excluded.body',[kind,id,JSON.stringify(doc)]);}),
    receipt:id=>guardedOperation(async()=>{const result=await query('select body from pm_workspace.kpi_receipts where id=$1',[id]);return result.rows.length?receiptDocument(result.rows[0].body):null;}),
    writeReceipt:(id,doc)=>guardedOperation(async()=>{await query('insert into pm_workspace.kpi_receipts(id,body) values($1,$2)',[id,JSON.stringify(doc)]);}),
    audit:doc=>guardedOperation(async()=>{await query('insert into pm_workspace.kpi_audit(id,body) values($1,$2)',[doc.id,JSON.stringify(doc)]);}),
    events:(limit,offset)=>guardedOperation(async()=>(await query('select body from pm_workspace.kpi_audit order by created_at desc,id desc limit $1 offset $2',[limit,offset])).rows.map(r=>r.body))
   };
    let result!:T;
    try{result=await scope.runRoot(()=>work(tx));}
    finally{if(scope.notificationFailed)latch(scope.notificationError);if(scope.poisoned&&!failures)latch(scope.error);}
    const pendingFailure=currentFailures();if(pendingFailure)throw pendingFailure.value;
    return result;
   }catch(error){
    if(failures){
     const diagnostics:unknown[]=[error],recorded=snapshotFailures();
     for(let i=0;i<recorded.length;i++)Object.defineProperty(diagnostics,diagnostics.length,{value:recorded[i],writable:true,enumerable:true,configurable:true});
     throw transactionFailure('KPI transaction failed.',diagnostics);
    }
    throw error;
   }
  },undefined,{strictSocketErrors:true});
 }
 async get(ids:number[]){const wanted=validateKpiIds(ids);const result=await this.pool.query('select *,start_date::text as start_date,end_date::text as end_date from public.kpis where id=any($1::bigint[])',[wanted]);return result.rows.map(normalizeDatabaseRow);}
 async list(limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>){const teams=visibleTeamIds?[...visibleTeamIds]:null;const result=await this.pool.query('select *, start_date::text as start_date, end_date::text as end_date from public.kpis where ($3::text[] is null or team_id=any($3::text[])) order by sort_order,id limit $1 offset $2',[limit,offset,teams]);return result.rows.map(normalizeDatabaseRow);}
 async teams(){const result=await this.pool.query('select team_id,team_name,sort_order,is_active from public.teams order by sort_order,team_name');return result.rows as KpiTeam[];}
 async workstreams(){const result=await this.pool.query('select id,"teamId" as team_id,name,coalesce(active,true) as is_active from pm_workspace.pm_workstreams where scope=$1 order by position,id',[this.scope]);return result.rows as KpiWorkstream[];}
}
function normalizeDatabaseRow(row:KpiRow):KpiRow {const {workstream_scope,...value}=row as KpiRow&{workstream_scope?:unknown};void workstream_scope;return {...value,id:Number(row.id),target:Number(row.target),actual:Number(row.actual),workstream_id:row.workstream_id??null,last_year_result:row.last_year_result==null?null:Number(row.last_year_result),created_at:row.created_at instanceof Date?row.created_at.toISOString():row.created_at,updated_at:row.updated_at instanceof Date?row.updated_at.toISOString():row.updated_at} as KpiRow;}
