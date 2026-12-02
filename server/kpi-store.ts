import {supabaseTls} from './supabase-tls.ts';
import {PostgresKpiPeriodStore} from './kpi-period-postgres.ts';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {Pool} from 'pg';
import {fail,record} from '../src/domain/validation.ts';
import {validateControlUrl} from './supabase-control.ts';
import type {KpiTransaction,JsonDoc} from './kpi-protocol.ts';
import {DEFAULT_TEAMS,DEFAULT_WORKSTREAM_TEAM_ID} from '../src/domain/model.ts';
import {claimCutover,noteCutoverRejection,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';

export type KpiRow=Record<string,unknown> & {id:number;team:string;team_id:string;workstream_id:string|null};
export interface KpiTeam {team_id:string;team_name:string;sort_order:number;is_active:boolean;}
export interface KpiWorkstream {id:string;team_id:string;name:string;is_active:boolean;}
export interface KpiStore {readonly cutover?:WriteCutover;get(ids:number[]):Promise<KpiRow[]>;list(limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>):Promise<KpiRow[]>;teams():Promise<KpiTeam[]>;workstreams():Promise<KpiWorkstream[]>;transaction<T>(work:(tx:KpiTransaction)=>Promise<T>,cutoverIntent?:KpiWriteIntent):Promise<T>;}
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
function assertClassification(rows:KpiRow[],teams:KpiTeam[],workstreams:KpiWorkstream[]):void {
 for(const row of rows){const team=teams.find(t=>t.team_id===row.team_id&&t.team_name===row.team&&t.is_active);if(!team)fail('VALIDATION','Choose an active KPI team.',400);if(row.workstream_id){const workstream=workstreams.find(w=>w.id===row.workstream_id&&w.team_id===row.team_id&&w.is_active);if(!workstream)fail('VALIDATION','Choose an active Workstream from the same Team.',400);}}
}

/** Demo data never connects to Supabase. Each test server supplies its own path. */
export class DemoKpiStore implements KpiStore{
 private rows:KpiRow[]=[];private docs:Record<string,JsonDoc>={'system:writes':{readOnly:false}};private receipts:Record<string,JsonDoc>={};private audit:JsonDoc[]=[];private ready:Promise<void>;private pending:Promise<unknown>=Promise.resolve();private path?:string;
 constructor(path?:string){this.path=path;this.ready=path?readFile(path,'utf8').then(raw=>{const value=JSON.parse(raw);if(Array.isArray(value))this.rows=value;else{this.rows=value.rows;this.docs=value.docs;this.receipts=value.receipts;this.audit=value.audit;}}).catch(error=>{if(error.code!=='ENOENT')throw error;}):Promise.resolve();}
 async get(ids:number[]){const wanted=new Set(validateKpiIds(ids));await this.ready;await this.pending;return structuredClone(this.rows.filter(row=>wanted.has(row.id)));}
 async list(limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>){await this.ready;await this.pending;const rows=visibleTeamIds?[...this.rows].filter(row=>visibleTeamIds.has(row.team_id)):this.rows;return structuredClone([...rows].sort((a,b)=>Number(a.sort_order)-Number(b.sort_order)||a.id-b.id).slice(offset,offset+limit));}
 async teams(){return demoTeams();}
 async workstreams(){return demoWorkstreams();}
 transaction<T>(work:(tx:KpiTransaction)=>Promise<T>):Promise<T>{const operation=this.pending.then(async()=>{
  await this.ready;const next=structuredClone({rows:this.rows,docs:this.docs,receipts:this.receipts,audit:this.audit});
  const tx:KpiTransaction={teams:()=>this.teams(),workstreams:()=>this.workstreams(),get:async ids=>structuredClone(next.rows.filter(r=>ids.includes(r.id))),
   put:async rows=>{const teams=await this.teams(),workstreams=await this.workstreams();assertClassification(rows,teams,workstreams);return rows.map(row=>{const index=next.rows.findIndex(r=>r.id===row.id),now=new Date().toISOString();const saved={...row,pm_revision:Number(index<0?0:next.rows[index].pm_revision??0)+1,created_at:index<0?now:next.rows[index].created_at,updated_at:now};if(index<0)next.rows.push(saved);else next.rows[index]=saved;return structuredClone(saved);});},
   drop:async ids=>{next.rows=next.rows.filter(r=>!ids.includes(r.id));},
   document:async(kind,id)=>structuredClone(next.docs[kind+':'+id]??null),documents:async kind=>structuredClone(Object.entries(next.docs).filter(([key])=>key.startsWith(kind+':')).map(([,v])=>v)),
   writeDocument:async(kind,id,doc)=>{next.docs[kind+':'+id]=structuredClone(doc);},
   receipt:async id=>structuredClone(next.receipts[id]??null),writeReceipt:async(id,doc)=>{if(next.receipts[id])fail('CONFLICT','Receipt already exists.',409);next.receipts[id]=structuredClone(doc);},
   audit:async doc=>{next.audit.push(structuredClone(doc));},events:async(limit,offset)=>structuredClone([...next.audit].reverse().slice(offset,offset+limit))};
  const result=await work(tx);if(this.path){await mkdir(dirname(this.path),{recursive:true});await writeFile(this.path+'.tmp',JSON.stringify(next),'utf8');await rename(this.path+'.tmp',this.path);}this.rows=next.rows;this.docs=next.docs;this.receipts=next.receipts;this.audit=next.audit;return structuredClone(result);
 });this.pending=operation.catch(()=>{});return operation;}
 async save(rows:KpiRow[]){return this.transaction(tx=>tx.put(rows));}
 async remove(ids:number[]){return this.transaction(tx=>tx.drop(ids));}
}

/** Dedicated server role, fixed tables and parameterized values; never a REST proxy. */
export class PostgresKpiStore implements KpiStore{
 private pool:Pool;private scope:string;readonly cutover?:WriteCutover;
 constructor(url:string,scope:string,pool?:Pool,cutover?:WriteCutover|((writer:Pool)=>WriteCutover)){validateControlUrl(url);this.scope=scope;this.pool=pool??new Pool({connectionString:url,ssl:supabaseTls(),max:1,idleTimeoutMillis:1000,connectionTimeoutMillis:10000,query_timeout:15000,statement_timeout:12000,application_name:'pm-workspace-kpi'});this.cutover=typeof cutover==='function'?cutover(this.pool):cutover;this.pool.on('error',()=>{});}
 /** KP1 shares this existing server-role pool and its KPI transaction lock. */
 periodStore():PostgresKpiPeriodStore{return new PostgresKpiPeriodStore(this.pool,this.scope,this.cutover);}
 async close(){await this.pool.end();}
 async transaction<T>(work:(tx:KpiTransaction)=>Promise<T>,cutoverIntent?:KpiWriteIntent):Promise<T>{
  const client=await this.pool.connect();let commitStarted=false,discard=false,rejection:unknown;
  try{
   await client.query('begin');await client.query("set local lock_timeout='5s'");await client.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
   const tx:KpiTransaction={
    claimWrite:this.cutover?intent=>claimCutover(client,this.scope,intent):undefined,
    teams:async()=>(await client.query('select team_id,team_name,sort_order,is_active from public.teams order by sort_order,team_name')).rows,
    workstreams:async()=>(await client.query('select id,"teamId" as team_id,name,coalesce(active,true) as is_active from pm_workspace.pm_workstreams where scope=$1 order by position,id',[this.scope])).rows,
    get:async ids=>(await client.query('select *, start_date::text as start_date,end_date::text as end_date from public.kpis where id=any($1::bigint[]) for update',[ids])).rows.map(normalizeDatabaseRow),
    put:async rows=>{await client.query('savepoint kpi_put');try{const teamRows=await client.query('select team_id,team_name,is_active from public.teams where is_active=true and team_id=any($1::text[])',[[...new Set(rows.map(r=>r.team_id))]]),workstreamRows=await client.query('select id,"teamId" as team_id,coalesce(active,true) as is_active from pm_workspace.pm_workstreams where scope=$1 and id=any($2::text[])',[this.scope,[...new Set(rows.map(r=>r.workstream_id).filter(Boolean))]]);assertClassification(rows,teamRows.rows,workstreamRows.rows.map((w:{id:string;team_id:string;is_active:boolean})=>({...w,name:w.id})));const payload=rows.map(row=>({...row,workstream_scope:row.workstream_id?this.scope:null}));return (await client.query(`insert into public.kpis (${dbFields.join(',')}) select ${dbFields.join(',')} from jsonb_populate_recordset(null::public.kpis,$1::jsonb) on conflict(id) do update set ${dbFields.filter(f=>f!=='id').map(f=>`${f}=excluded.${f}`).join(',')} returning *,start_date::text as start_date,end_date::text as end_date`,[JSON.stringify(payload)])).rows.map(normalizeDatabaseRow);}catch(error){await client.query('rollback to savepoint kpi_put');if(['kpi_active_team','kpi_workstream_team'].includes(String((error as {constraint?:string}).constraint)))fail('VALIDATION',(error as {constraint?:string}).constraint==='kpi_workstream_team'?'Choose an active Workstream from the same Team.':'Choose an active KPI team.',400);if(String((error as {code?:string}).code??'').startsWith('23'))fail('VALIDATION','KPI violates a database constraint.',400);throw error;}finally{await client.query('release savepoint kpi_put');}},
    drop:async ids=>{await client.query('delete from public.kpis where id=any($1::bigint[])',[ids]);},
    document:async(kind,id)=>(await client.query('select body from pm_workspace.kpi_documents where kind=$1 and id=$2',[kind,id])).rows[0]?.body??null,
    documents:async kind=>(await client.query('select body from pm_workspace.kpi_documents where kind=$1 order by id',[kind])).rows.map(r=>r.body),
    writeDocument:async(kind,id,doc)=>{await client.query('insert into pm_workspace.kpi_documents(kind,id,body) values($1,$2,$3) on conflict(kind,id) do update set body=excluded.body',[kind,id,JSON.stringify(doc)]);},
    receipt:async id=>(await client.query('select body from pm_workspace.kpi_receipts where id=$1',[id])).rows[0]?.body??null,
    writeReceipt:async(id,doc)=>{await client.query('insert into pm_workspace.kpi_receipts(id,body) values($1,$2)',[id,JSON.stringify(doc)]);},
    audit:async doc=>{await client.query('insert into pm_workspace.kpi_audit(id,body) values($1,$2)',[doc.id,JSON.stringify(doc)]);},
    events:async(limit,offset)=>(await client.query('select body from pm_workspace.kpi_audit order by created_at desc,id desc limit $1 offset $2',[limit,offset])).rows.map(r=>r.body)
   };const result=await work(tx);commitStarted=true;await client.query('commit');return result;
  }catch(error){
   const rollback=await client.query('rollback').catch(()=>null);
   discard=rollback?.command!=='ROLLBACK';
   if(!commitStarted&&!discard)rejection=error;
   throw error;
  }finally{
   client.release(discard);
   await noteCutoverRejection(this.cutover,cutoverIntent,rejection);
  }
 }
 async get(ids:number[]){const wanted=validateKpiIds(ids);const result=await this.pool.query('select *,start_date::text as start_date,end_date::text as end_date from public.kpis where id=any($1::bigint[])',[wanted]);return result.rows.map(normalizeDatabaseRow);}
 async list(limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>){const teams=visibleTeamIds?[...visibleTeamIds]:null;const result=await this.pool.query('select *, start_date::text as start_date, end_date::text as end_date from public.kpis where ($3::text[] is null or team_id=any($3::text[])) order by sort_order,id limit $1 offset $2',[limit,offset,teams]);return result.rows.map(normalizeDatabaseRow);}
 async teams(){const result=await this.pool.query('select team_id,team_name,sort_order,is_active from public.teams order by sort_order,team_name');return result.rows as KpiTeam[];}
 async workstreams(){const result=await this.pool.query('select id,"teamId" as team_id,name,coalesce(active,true) as is_active from pm_workspace.pm_workstreams where scope=$1 order by position,id',[this.scope]);return result.rows as KpiWorkstream[];}
}
function normalizeDatabaseRow(row:KpiRow):KpiRow {const {workstream_scope,...value}=row as KpiRow&{workstream_scope?:unknown};void workstream_scope;return {...value,id:Number(row.id),target:Number(row.target),actual:Number(row.actual),workstream_id:row.workstream_id??null,last_year_result:row.last_year_result==null?null:Number(row.last_year_result),created_at:row.created_at instanceof Date?row.created_at.toISOString():row.created_at,updated_at:row.updated_at instanceof Date?row.updated_at.toISOString():row.updated_at} as KpiRow;}
