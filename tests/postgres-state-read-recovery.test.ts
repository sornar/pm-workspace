import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {PM_TABLES,tableRows} from '../server/pm-tables.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import type {State} from '../src/domain/model.ts';
import {readFteState,FTE_TABLE_NAMES} from '../server/fte-tables.ts';
import {readAutomationState,AUTOMATION_TABLE_NAMES} from '../server/automation-tables.ts';
import {readAccessState,ACCESS_TABLE_NAMES} from '../server/access-tables.ts';
import {readProvisioningState,PROVISIONING_TABLE_NAMES} from '../server/provisioning-store.ts';
import {PostgresBootstrapReadRepository} from '../server/bootstrap.ts';
import {PostgresTaskContextReadRepository} from '../server/task-context.ts';
import {PostgresTaskReadRepository} from '../server/read-models/postgres-task-read.ts';
import {PostgresTaskDetailReadRepository} from '../server/read-models/postgres-task-detail.ts';
import {PostgresActionReadRepository} from '../server/read-models/postgres-actions.ts';
import {PostgresSearchReadRepository} from '../server/read-models/postgres-search.ts';
import {PostgresOutcomeReadRepository} from '../server/read-models/postgres-outcomes.ts';
import {PostgresPortfolioReadRepository} from '../server/read-models/postgres-portfolio.ts';
import {PostgresOverviewReadRepository} from '../server/read-models/overview-sql.ts';
import {actorScope,emptyAccessState} from '../src/domain/access.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {member,fixture} from './fixtures.ts';

const workspace='synthetic-workspace';
const actor=member('synthetic-member');
const access=emptyAccessState();
const scope=actorScope(access,actor);
const now=new Date('2026-01-01T00:00:00.000Z');
const query={limit:10};
const kpis:never[]=[];
const page={synthetic:true};
const context={syntheticContext:true};
const bootstrap={actor,access};
let expectedContextMode:'COMPATIBILITY'|'ENFORCED'='COMPATIBILITY';
let expectedContextVersion=0;
const begin='begin isolation level repeatable read read only';
const migration='select 1 from pm_workspace.pm_storage where scope=$1';
const url='postgresql://user:pass@db.example.supabase.co:5432/postgres';
const emptyState={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
const pmSql='select jsonb_build_object('+PM_TABLES.map(def=>`'${def.table}',(select coalesce(jsonb_agg(to_jsonb(r) order by position),'[]') from pm_workspace.pm_${def.table} r where scope=$1)`).join(',')+') as tables';
const auditSql='select a.id,a.actor_id as "actorId",a.action,a.entity_id as "entityId",a.detail,a.created_at as "createdAt",r.request_id as "requestId",r.request_hash as "requestHash",r.result,a.changes from (select * from pm_workspace.pm_event_requests where scope=$1 order by position desc limit 100) r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id order by r.position';

type Entry='bootstrapPage'|'taskContext'|'taskPage'|'taskDetailPage'|'actionPage'|'searchPage'|'outcomePage'|'portfolioPage'|'overviewPage'|'load';
type Mode='normal'|'begin-fails'|'work-fails'|'read-fails'|'migration-missing'|'commit-rollback'|'commit-unknown'|'socket';
const entries:Entry[]=['bootstrapPage','taskContext','taskPage','taskDetailPage','actionPage','searchPage','outcomePage','portfolioPage','overviewPage','load'];
const scopedEntries=entries.filter(entry=>entry!=='load');
type Row=Record<string,unknown>;
type Result={rows:Row[];rowCount:number|null;command:string};
const select=(rows:Row[]=[]):Result=>({rows,rowCount:rows.length,command:'SELECT'});
const probe='select synthetic_repository_probe';
const probeLabels=['bootstrapPage','taskContext','taskPage','taskDetailPage','actionPage','searchPage','outcomePage','portfolioPage','overviewPage'];
function expectedProbes(entry:Entry):string[]{return entry==='load'?[]:entry==='taskContext'?['bootstrapPage','taskContext']:[entry];}
let stubCalls=0;
let currentPool:SyntheticPool|undefined;

// Capture the exact SQL produced by the real readers, but first constrain each
// statement to its expected table, projection family and ordering.
async function readStatements():Promise<string[]>{
 const statements:string[]=[];
 const quoted='"[a-z_]+"(?:::text as "[a-z_]+")?';
 async function capture(names:readonly string[],orders:readonly string[],reader:(db:{query:(sql:string,params?:unknown[])=>Promise<Result>},scope:string)=>Promise<unknown>,plain=false){
  let index=0;
  const db={query:async(sql:string,params?:unknown[])=>{
   assert.ok(index<names.length,'unexpected extra reader query');
   assert.deepEqual(params,[workspace]);
   const columns=plain?'[a-z_,]+':`${quoted}(?:,${quoted})*`;
   const pattern=new RegExp(`^select ${columns} from pm_workspace\\.${names[index]} where scope=\\$1${orders[index]}$`);
   assert.match(sql,pattern);
   statements.push(sql);index++;
   return select();
  }};
  await reader(db,workspace);
  assert.equal(index,names.length);
 }
 await capture(FTE_TABLE_NAMES,[
  ' order by "task_id","member_id"',' order by "id"',' order by "id"',' order by "id"',' order by "id"',' order by "id"',' order by "member_id","week_start"',' order by "id"',' order by "id"'
 ],readFteState);
 await capture(AUTOMATION_TABLE_NAMES,AUTOMATION_TABLE_NAMES.map(()=>' order by id'),readAutomationState);
 // The cutover projection is unquoted, unlike the three collections.
 await capture(ACCESS_TABLE_NAMES.slice(0,3),[' order by id',' order by id',' order by id'],async(db,s)=>{
  let index=0;
  await readAccessState({query:async(sql,params)=>{
   if(index++<3)return db.query(sql,params);
   assert.equal(sql,'select mode,version,updated_at,updated_by from pm_workspace.pm_access_cutover where scope=$1');
   assert.deepEqual(params,[workspace]);statements.push(sql);return select();
  }},s);
 });
 await capture(PROVISIONING_TABLE_NAMES,['',' order by source,external_id',' order by id',' order by source,external_id',' order by source,external_id'],readProvisioningState,true);
 return statements;
}

class SyntheticPool {
 mode:Mode;
 reads:string[];
 tables:Record<string,Row[]>|undefined;
 acquisitions:SyntheticClient[]=[];
 idle:SyntheticClient|undefined;
 failureProbe:string|undefined;
 original=new Error('synthetic work failure');
 rollbackError=new Error('synthetic rollback failure');
 socketError=new Error('synthetic socket failure');
 constructor(mode:Mode,reads:string[]){this.mode=mode;this.reads=reads;}
 async connect(){
  const client=this.idle??new SyntheticClient(this,this.acquisitions.length===0);
  this.idle=undefined;
  assert.equal(client.checkedOut,false);
  client.checkedOut=true;this.acquisitions.push(client);return client;
 }
 release(client:SyntheticClient,error?:Error){
  assert.equal(client.checkedOut,true);client.checkedOut=false;
  if(!error)this.idle=client;
 }
}
class SyntheticClient extends EventEmitter {
 pool:SyntheticPool;
 first:boolean;
 checkedOut=false;
 commands:string[]=[];
 probes:string[]=[];
 releases:unknown[]=[];
 socketListeners=0;
 constructor(pool:SyntheticPool,first:boolean){super();this.pool=pool;this.first=first;}
 async query(sql:string,params?:unknown[]):Promise<Result>{
  this.commands.push(sql);
  const mode=this.first?this.pool.mode:'normal';
  if(sql===begin){
   assert.equal(params,undefined);
   if(mode==='begin-fails')throw this.pool.original;
   return {rows:[],rowCount:null,command:'BEGIN'};
  }
  if(sql==='rollback'){
   assert.equal(params,undefined);
   if(mode==='begin-fails'||mode==='work-fails')throw this.pool.rollbackError;
   return {rows:[],rowCount:null,command:'ROLLBACK'};
  }
  if(sql==='commit'){
   assert.equal(params,undefined);
   return {rows:[],rowCount:null,command:mode==='commit-rollback'?'ROLLBACK':mode==='commit-unknown'?'UNKNOWN':'COMMIT'};
  }
  if(sql===migration){
   assert.deepEqual(params,[workspace]);
   if(mode==='work-fails')throw this.pool.original;
   if(mode==='migration-missing')return select();
   if(mode==='socket'){
    this.socketListeners=this.listenerCount('error');
    const guard=()=>{};
    if(!this.socketListeners)this.on('error',guard);
    try{this.emit('error',this.pool.socketError);}finally{if(!this.socketListeners)this.removeListener('error',guard);}
   }
   return select([{ready:1}]);
  }
  if(sql===probe){
   assert.equal(this.checkedOut,true);
   assert.equal(this.pool.acquisitions.at(-1),this);
   assert.ok(Array.isArray(params));
   const label=params[1];
   assert.ok(typeof label==='string');
   assert.ok(probeLabels.includes(label));
   assert.deepEqual(params,[workspace,label,42]);
   this.probes.push(label);
   if(mode==='read-fails'&&label===this.pool.failureProbe)throw this.pool.original;
   return select([{client:this}]);
  }
  if(sql===pmSql){
   assert.deepEqual(params,[workspace]);
   if(mode==='read-fails')throw this.pool.original;
   return select([{tables:this.pool.tables??Object.fromEntries(PM_TABLES.map(def=>[def.table,[]]))}]);
  }
  if(this.pool.reads.includes(sql)||sql===auditSql){
   assert.deepEqual(params,[workspace]);return select();
  }
  throw new Error('Unexpected synthetic SQL: '+sql);
 }
 release(error?:Error){this.releases.push(error);this.pool.release(this,error);}
}

type Facade={
 bootstrapPage(id:string):Promise<unknown>;taskContext(id:string):Promise<unknown>;
 taskPage(s:typeof scope,q:typeof query,n:Date):Promise<unknown>;
 taskDetailPage(s:typeof scope,id:string,n:Date):Promise<unknown>;
 actionPage(s:typeof scope,q:typeof query,n:Date):Promise<unknown>;
 searchPage(s:typeof scope,q:typeof query,k:never[]):Promise<unknown>;
 outcomePage(s:typeof scope,q:typeof query,k:never[],n:Date):Promise<unknown>;
 portfolioPage(s:typeof scope,q:typeof query,k:never[],n:Date):Promise<unknown>;
 overviewPage(s:typeof scope,q:typeof query,n:Date):Promise<unknown>;
 load():Promise<unknown>;
 pool:unknown;active:unknown;
};
function invoke(store:Facade,entry:Entry):Promise<unknown>{
 switch(entry){
  case 'bootstrapPage':return store.bootstrapPage(actor.id);
  case 'taskContext':return store.taskContext(actor.id);
  case 'taskPage':return store.taskPage(scope,query,now);
  case 'taskDetailPage':return store.taskDetailPage(scope,'synthetic-task',now);
  case 'actionPage':return store.actionPage(scope,query,now);
  case 'searchPage':return store.searchPage(scope,query,kpis);
  case 'outcomePage':return store.outcomePage(scope,query,kpis,now);
  case 'portfolioPage':return store.portfolioPage(scope,query,kpis,now);
  case 'overviewPage':return store.overviewPage(scope,query,now);
  case 'load':return store.load();
 }
}
function expected(entry:Entry):unknown{
 if(entry==='bootstrapPage')return bootstrap;
 if(entry==='taskContext')return {actor,context};
 if(entry==='load')return emptyState;
 return page;
}
async function withStubs(work:()=>Promise<void>){
 type StubRepo={db:{query:(sql:string,params?:unknown[])=>Promise<Result>};workspaceScope?:string;scope?:string;now?:Date;kpis?:readonly unknown[]};
 async function check(repo:StubRepo,label:string,scopeField:'scope'|'workspaceScope',hasNow=false,hasKpis=false){
  stubCalls++;
  assert.equal(repo[scopeField],workspace);
  if(hasNow)assert.equal(repo.now,now);
  if(hasKpis)assert.equal(repo.kpis,kpis);
  assert.ok(currentPool);
  const result=await repo.db.query(probe,[workspace,label,42]);
  assert.equal(result.rows[0]?.client,currentPool.acquisitions.at(-1));
 }
 type Replacement=[object,string,(...args:unknown[])=>Promise<unknown>];
 const replacements:Replacement[]=[
  [PostgresBootstrapReadRepository.prototype,'read',async function(this:StubRepo,id){assert.equal(id,actor.id);await check(this,'bootstrapPage','workspaceScope');return bootstrap;}],
  [PostgresTaskContextReadRepository.prototype,'read',async function(this:StubRepo,s,mode,version){assert.deepEqual(s,scope);assert.equal(mode,expectedContextMode);assert.equal(version,expectedContextVersion);await check(this,'taskContext','workspaceScope');return context;}],
  [PostgresTaskReadRepository.prototype,'queryTasks',async function(this:StubRepo,s,q){assert.equal(s,scope);assert.equal(q,query);await check(this,'taskPage','workspaceScope',true);return page;}],
  [PostgresTaskDetailReadRepository.prototype,'queryTaskDetail',async function(this:StubRepo,s,id){assert.equal(s,scope);assert.equal(id,'synthetic-task');await check(this,'taskDetailPage','scope',true);return page;}],
  [PostgresActionReadRepository.prototype,'queryActions',async function(this:StubRepo,s,q){assert.equal(s,scope);assert.equal(q,query);await check(this,'actionPage','workspaceScope',true);return page;}],
  [PostgresSearchReadRepository.prototype,'search',async function(this:StubRepo,s,q){assert.equal(s,scope);assert.equal(q,query);await check(this,'searchPage','workspaceScope',false,true);return page;}],
  [PostgresOutcomeReadRepository.prototype,'queryOutcomes',async function(this:StubRepo,s,q){assert.equal(s,scope);assert.equal(q,query);await check(this,'outcomePage','workspaceScope',true,true);return page;}],
  [PostgresPortfolioReadRepository.prototype,'queryPortfolio',async function(this:StubRepo,s,q){assert.equal(s,scope);assert.equal(q,query);await check(this,'portfolioPage','workspaceScope',true,true);return page;}],
  [PostgresOverviewReadRepository.prototype,'queryOverview',async function(this:StubRepo,s,q){assert.equal(s,scope);assert.equal(q,query);await check(this,'overviewPage','scope',true);return page;}]
 ];
 const originals=replacements.map(([prototype,name])=>Object.getOwnPropertyDescriptor(prototype,name));
 try{
  replacements.forEach(([prototype,name,replacement])=>{Object.defineProperty(prototype,name,{value:replacement,writable:true,configurable:true});});
  await work();
 }finally{
  replacements.forEach(([prototype,name],index)=>{
   const descriptor=originals[index];
   if(descriptor)Object.defineProperty(prototype,name,descriptor);else Reflect.deleteProperty(prototype,name);
  });
 }
}
async function withStore(pool:SyntheticPool,work:(store:Facade)=>Promise<void>){
 const instance=new PostgresStateStore(url,workspace);
 const store=instance as unknown as Facade;
 const original=store.pool;
 const previousPool=currentPool;
 currentPool=pool;
 store.pool=pool;
 try{await work(store);}finally{currentPool=previousPool;store.active=null;store.pool=original;await instance.close();}
}
function includesError(error:unknown,target:unknown):boolean{
 if(error===target)return true;
 if(!error||typeof error!=='object'||!('transactionErrors' in error))return false;
 const errors=error.transactionErrors;
 return Array.isArray(errors)&&errors.some((item:unknown)=>includesError(item,target));
}
async function failureOf(work:()=>Promise<unknown>):Promise<unknown>{
 let failed=false,result:unknown;
 try{await work();}catch(error){failed=true;result=error;}
 assert.ok(failed,'read unexpectedly succeeded');return result;
}
function loadCommands(reads:string[]):string[]{return [migration,pmSql,...reads,auditSql];}

for(const entry of scopedEntries){
 test(`${entry}: synthetic extra-client scoped read does not use the active placeholder`,async()=>withStubs(async()=>{
  const pool=new SyntheticPool('normal',await readStatements());
  await withStore(pool,async store=>{
   let writerQueries=0;
   store.active={query:async()=>{writerQueries++;throw new Error('writer used by scoped read');}};
   assert.deepEqual(await invoke(store,entry),expected(entry));
   const client=pool.acquisitions[0];
   assert.deepEqual(client.commands,[begin,migration,...expectedProbes(entry).map(()=>probe),'commit']);
   assert.deepEqual(client.probes,expectedProbes(entry));
   assert.deepEqual(client.releases,[undefined]);
   assert.equal(client.listenerCount('error'),0);
   assert.equal(writerQueries,0);
   assert.deepEqual(await invoke(store,entry),expected(entry));
   assert.equal(pool.acquisitions[1],client);
  });
 }));
}

for(const entry of entries){
 test(`${entry}: read failure with successful rollback preserves identity and discards`,async()=>withStubs(async()=>{
  const pool=new SyntheticPool('read-fails',await readStatements());
  pool.failureProbe=entry;
  await withStore(pool,async store=>{
   const failure=await failureOf(()=>invoke(store,entry));
   assert.equal(failure,pool.original);
   const first=pool.acquisitions[0];
   const work=entry==='load'?[pmSql]:expectedProbes(entry).map(()=>probe);
   assert.deepEqual(first.commands,[begin,migration,...work,'rollback']);
   assert.deepEqual(first.probes,expectedProbes(entry));
   assert.equal(first.commands.includes('commit'),false);
   assert.equal(first.releases.length,1);
   assert.ok(first.releases[0] instanceof Error);
   assert.equal(first.listenerCount('error'),0);
   assert.deepEqual(await invoke(store,entry),expected(entry));
   const second=pool.acquisitions[1];
   assert.notEqual(second,first);
   assert.deepEqual(second.probes,expectedProbes(entry));
   assert.deepEqual(second.commands,entry==='load'?[begin,...loadCommands(pool.reads),'commit']:[begin,migration,...expectedProbes(entry).map(()=>probe),'commit']);
  });
 }));
 test(`${entry}: missing migration marker stops work and discards`,async()=>withStubs(async()=>{
  const pool=new SyntheticPool('migration-missing',await readStatements());
  await withStore(pool,async store=>{
   const callsBefore=stubCalls;
   const failure=await failureOf(()=>invoke(store,entry));
   assert.ok(failure&&typeof failure==='object'&&'code' in failure);
   assert.equal(failure.code,'MIGRATION_REQUIRED');
   const first=pool.acquisitions[0];
   assert.equal(stubCalls,callsBefore);
   assert.deepEqual(first.commands,[begin,migration,'rollback']);
   assert.deepEqual(first.probes,[]);
   assert.equal(first.commands.includes('commit'),false);
   assert.equal(first.releases.length,1);
   assert.ok(first.releases[0] instanceof Error);
   assert.equal(first.listenerCount('error'),0);
   assert.deepEqual(await invoke(store,entry),expected(entry));
   const second=pool.acquisitions[1];
   assert.notEqual(second,first);
   assert.deepEqual(second.probes,expectedProbes(entry));
   assert.deepEqual(second.commands,entry==='load'?[begin,...loadCommands(pool.reads),'commit']:[begin,migration,...expectedProbes(entry).map(()=>probe),'commit']);
  });
 }));
}

test('taskContext forwards enforced cutover mode and version',async()=>withStubs(async()=>{
 const pool=new SyntheticPool('normal',await readStatements());
 access.cutover={mode:'ENFORCED',version:7,updatedAt:'2026-01-01T00:00:00.000Z',updatedBy:actor.id};
 expectedContextMode='ENFORCED';expectedContextVersion=7;
 try{await withStore(pool,async store=>assert.deepEqual(await invoke(store,'taskContext'),expected('taskContext')));}
 finally{delete access.cutover;expectedContextMode='COMPATIBILITY';expectedContextVersion=0;}
}));

test('load: nonempty members and tasks survive standalone read',async()=>{
 const pool=new SyntheticPool('normal',await readStatements());
 const seed=materializeCurrent(fixture());
 pool.tables=Object.fromEntries(PM_TABLES.map(def=>[def.table,tableRows(seed,def)]));
 await withStore(pool,async store=>{
  const state=await store.load() as State;
  assert.deepEqual(state.members.map(member=>[member.id,member.role,member.active]),[['pm','PM',true],['alice','MEMBER',true],['bob','MEMBER',true]]);
  assert.deepEqual(state.tasks.map(task=>[task.id,task.ownerId,task.title]),[['task1','alice','Sample task'],['task2','bob','Sample task']]);
  assert.deepEqual(pool.acquisitions[0].commands,[begin,...loadCommands(pool.reads),'commit']);
 });
});

test('load: standalone healthy empty state',async()=>{
 const pool=new SyntheticPool('normal',await readStatements());
 await withStore(pool,async store=>{
  assert.deepEqual(await store.load(),emptyState);
  const client=pool.acquisitions[0];
  assert.deepEqual(client.commands,[begin,...loadCommands(pool.reads),'commit']);
  assert.deepEqual(client.releases,[undefined]);
  assert.equal(client.listenerCount('error'),0);
  assert.deepEqual(await store.load(),emptyState);
  assert.equal(pool.acquisitions[1],client);
 });
});

for(const entry of entries){
 for(const mode of ['begin-fails','work-fails'] as const){
  test(`${entry}: ${mode} and failed rollback retain both errors and discard`,async()=>withStubs(async()=>{
   const pool=new SyntheticPool(mode,await readStatements());
   await withStore(pool,async store=>{
    const failure=await failureOf(()=>invoke(store,entry));
    assert.ok(includesError(failure,pool.original));
    assert.ok(includesError(failure,pool.rollbackError));
    const first=pool.acquisitions[0];
    assert.equal(first.commands[0],begin);
    assert.equal(first.commands.at(-1),'rollback');
    assert.equal(first.releases.length,1);
    assert.ok(first.releases[0] instanceof Error);
    assert.equal(first.listenerCount('error'),0);
    assert.deepEqual(await invoke(store,entry),expected(entry));
    assert.notEqual(pool.acquisitions[1],first);
    if(entry==='load')assert.deepEqual(pool.acquisitions[1].commands,[begin,...loadCommands(pool.reads),'commit']);
   });
  }));
 }
}

for(const entry of entries){
 for(const mode of ['commit-rollback','commit-unknown','socket'] as const){
  test(`${entry}: ${mode} cannot return success or reuse the client`,async()=>withStubs(async()=>{
   const pool=new SyntheticPool(mode,await readStatements());
   await withStore(pool,async store=>{
    const failure=await failureOf(()=>invoke(store,entry));
    const first=pool.acquisitions[0];
    assert.equal(first.commands.at(-1),'rollback');
    assert.equal(first.releases.length,1);
    assert.ok(first.releases[0] instanceof Error);
    assert.equal(first.listenerCount('error'),0);
    if(mode==='socket'){
     assert.ok(first.socketListeners>0);
     assert.ok(includesError(failure,pool.socketError));
     assert.equal(first.commands.includes('commit'),false);
    }else{
     assert.ok(failure instanceof Error);
     assert.equal((failure as Error & {outcome?:string}).outcome,mode==='commit-rollback'?'rejected':'uncertain');
     assert.ok(first.commands.includes('commit'));
     if(entry==='load')assert.deepEqual(first.commands,[begin,...loadCommands(pool.reads),'commit','rollback']);
    }
    assert.deepEqual(await invoke(store,entry),expected(entry));
    assert.notEqual(pool.acquisitions[1],first);
    if(entry==='load')assert.deepEqual(pool.acquisitions[1].commands,[begin,...loadCommands(pool.reads),'commit']);
   });
  }));
 }
}

test('load active-writer branch succeeds without transaction, acquisition or release',async()=>{
 const pool=new SyntheticPool('normal',await readStatements());
 await withStore(pool,async store=>{
  const writer=new SyntheticClient(pool,false);
  store.active=writer;
  assert.deepEqual(await store.load(),emptyState);
  assert.deepEqual(writer.commands,loadCommands(pool.reads));
  assert.deepEqual(writer.releases,[]);
  assert.equal(pool.acquisitions.length,0);
  assert.equal(store.active,writer);
 });
});

test('load active-writer branch preserves a later state-read failure',async()=>{
 const pool=new SyntheticPool('read-fails',await readStatements());
 await withStore(pool,async store=>{
  const writer=new SyntheticClient(pool,true);
  store.active=writer;
  await assert.rejects(store.load(),error=>error===pool.original);
  assert.deepEqual(writer.commands,[migration,pmSql]);
  assert.deepEqual(writer.releases,[]);
  assert.equal(pool.acquisitions.length,0);
  assert.equal(store.active,writer);
 });
});

test('load active-writer branch uses the writer without acquisition or release when migration fails',async()=>{
 const pool=new SyntheticPool('normal',await readStatements());
 await withStore(pool,async store=>{
  const original=new Error('synthetic active writer failure');
  let queries=0,releases=0;
  store.active={query:async(sql:string,params?:unknown[])=>{
   queries++;
   assert.equal(sql,migration);
   assert.deepEqual(params,[workspace]);
   throw original;
  },release:()=>{releases++;}};
  await assert.rejects(store.load(),error=>error===original);
  assert.equal(queries,1);
  assert.equal(releases,0);
  assert.equal(pool.acquisitions.length,0);
 });
});
