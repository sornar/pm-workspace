import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {postgresFixture} from './support/postgres-fixture.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';
import {readPmState,writePmState} from '../server/postgres-state.ts';
import {actorScope} from '../src/domain/access.ts';
import {DEFAULT_TEAMS,emptyFteState,type State} from '../src/domain/model.ts';
import {publicData} from '../src/domain/engine.ts';
import {taskDetailView} from '../src/domain/task-detail-view.ts';
import {PostgresTaskDetailReadRepository} from '../server/read-models/postgres-task-detail.ts';
import {MemoryOverviewReadRepository} from '../server/read-models/memory-overview.ts';
import {PostgresOverviewReadRepository} from '../server/read-models/overview-sql.ts';

const workspace='overview-read',weekStart='2026-09-14',A='MASTER_ORDER_ALLOCATION',B='DEMAND_SUPPLY';
const now=new Date('2026-10-05T03:00:00.000Z');

test('scoped Overview SQL preserves authorization, parity and bounded transport',async t=>{
 const f=await postgresFixture();
 try{
  await f.admin.query(`grant pm_workspace_writer to ${new URL(f.runtimeUrl).username}`);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'fixture')",[workspace]);
  const before:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
  const source=projectReviewFixture();
  source.links=[
   {id:'comparison-visible-link',sourceId:'blocked',targetId:'review',active:true,createdAt:now.toISOString()},
   {id:'comparison-hidden-link',sourceId:'blocked',targetId:'hidden-task',active:true,createdAt:now.toISOString()}
  ];
  await f.admin.query('begin');
  try{await writePmState(f.admin,workspace,before,source);await f.admin.query('commit');}
  catch(error){await f.admin.query('rollback');throw error;}
  let state=await readPmState(f.pool,workspace);
  const scope=(id:string)=>actorScope(state.access,state.members.find(row=>row.id===id)!);
  const sql=new PostgresOverviewReadRepository(f.pool,workspace,now);
  const expected=(id:string,query:{weekStart:string;teamId?:string;projectId?:string})=>
   new MemoryOverviewReadRepository(state,now).queryOverview(scope(id),query);

  await t.test('Admin, Team PM and members match the reference for project and Team filters',async()=>{
   for(const id of ['pm','charlie','alice','frank']){
    const projectQuery={weekStart,projectId:'cross'};
    assert.deepEqual(await sql.queryOverview(scope(id),projectQuery),await expected(id,projectQuery),id+' project');
   }
   for(const id of ['pm','charlie','alice','frank']){
    const teamQuery={weekStart,teamId:A};
    assert.deepEqual(await sql.queryOverview(scope(id),teamQuery),await expected(id,teamQuery),id+' Team');
   }
   await assert.rejects(()=>sql.queryOverview(scope('alice'),{weekStart,teamId:B}),(error:any)=>error.status===403);
  });

  await t.test('stale admin and membership authority cannot bypass current PostgreSQL access',async()=>{
   const staleAdmin=scope('pm');
   await f.admin.query("update pm_workspace.pm_workspace_roles set role='USER' where scope=$1 and member_id='pm'",[workspace]);
   try{await assert.rejects(()=>sql.queryOverview(staleAdmin,{weekStart,projectId:'cross'}),(error:any)=>error.status===404);}
   finally{await f.admin.query("update pm_workspace.pm_workspace_roles set role='WORKSPACE_ADMIN' where scope=$1 and member_id='pm'",[workspace]);}
   const staleMember=scope('alice');
   await f.admin.query("update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id='alice'",[workspace]);
   try{await assert.rejects(()=>sql.queryOverview(staleMember,{weekStart,projectId:'cross'}),(error:any)=>error.status===404);}
   finally{await f.admin.query("update pm_workspace.pm_team_memberships set active=true where scope=$1 and member_id='alice'",[workspace]);}
  });

  await t.test('same IDs in another workspace never enter the selected Overview',async()=>{
   const other=projectReviewFixture();
   other.projects.forEach(project=>project.title='OTHER SCOPE PROJECT');
   other.tasks.forEach(task=>task.title='OTHER SCOPE TASK');
   await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values('overview-other','fixture')");
   await f.admin.query('begin');
   try{await writePmState(f.admin,'overview-other',before,other);await f.admin.query('commit');}
   catch(error){await f.admin.query('rollback');throw error;}
   const query={weekStart,projectId:'cross'};
   const actual=await sql.queryOverview(scope('alice'),query);
   assert.deepEqual(actual,await expected('alice',query));
   assert.ok(!JSON.stringify(actual).includes('OTHER SCOPE'));
  });

  await t.test('COMPATIBILITY mode remains equivalent to the reference',async()=>{
   await f.admin.query("update pm_workspace.pm_access_cutover set mode='COMPATIBILITY' where scope=$1",[workspace]);
   try{
    state=await readPmState(f.pool,workspace);
    for(const id of ['pm','alice']){
     for(const query of [{weekStart,projectId:'cross'},{weekStart,teamId:B}]){
      assert.deepEqual(await sql.queryOverview(scope(id),query),await expected(id,query),id+' '+JSON.stringify(query));
     }
    }
   }finally{
    await f.admin.query("update pm_workspace.pm_access_cutover set mode='ENFORCED' where scope=$1",[workspace]);
    state=await readPmState(f.pool,workspace);
   }
  });

  await t.test('10k unrelated tasks do not widen query count, payload, scope or private Actual notes',async()=>{
   let queries=0,bytes=0,queryMs=0;
   const db={query:async(text:string,params?:unknown[])=>{
    queries++;const started=performance.now();const result=await f.pool.query(text,params);queryMs+=performance.now()-started;
    const raw=JSON.stringify(result.rows);bytes+=Buffer.byteLength(raw);
    for(const forbidden of ['PRIVATE actual note','PRIVATE project narrative','googleSub','@gmail.com','HIDDEN'])assert.ok(!raw.includes(forbidden),forbidden);
    return result;
   }};
   const reader=new PostgresOverviewReadRepository(db,workspace,now),query={weekStart,teamId:A,projectId:'cross'};
   const initial=await reader.queryOverview(scope('alice'),query);
   assert.equal(initial.sourceStates.workspace,'available');assert.equal(initial.sourceStates.fte,'available');
   const baseline={queries,bytes,queryMs};
   await f.admin.query(`insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt")
    select $1,100+g,'overview-unrelated-'||g,'Unrelated','PRIVATE unrelated','MASTER_DATA','unrelated','alice','NORMAL',null,date '2026-01-01','IN_PROGRESS',false,'BAU',null,1,'alice',$2::timestamptz,$2::timestamptz from generate_series(1,10000) g`,[workspace,now.toISOString()]);
   queries=0;bytes=0;queryMs=0;
   assert.deepEqual(await reader.queryOverview(scope('alice'),query),initial);
   assert.equal(bytes,baseline.bytes);assert.equal(queries,baseline.queries);assert.ok(queries<=2);
   console.info(JSON.stringify({overviewTransport:{unrelatedTasks:10000,baselineQueries:baseline.queries,queries,baselineBytes:baseline.bytes,bytes,baselineMs:Number(baseline.queryMs.toFixed(2)),queryMs:Number(queryMs.toFixed(2))}}));
  });
  await t.test('same-fixture legacy versus scoped reads preserve facts and reduce data transport',async()=>{
   const client=await f.pool.connect(),actorId='alice',taskId='blocked',query={weekStart,teamId:A,projectId:'cross'};
   const assertPrivateExcluded=(value:unknown)=>{
    const json=JSON.stringify(value);
    for(const marker of ['PRIVATE actual note','PRIVATE project narrative','PRIVATE unrelated','OTHER SCOPE','HIDDEN','hidden-task','comparison-hidden-link','"email":','"googleSub":'])assert.ok(!json.includes(marker),marker);
   };
   type Db=Parameters<typeof readPmState>[0];
   async function measure<T>(read:(db:Db)=>Promise<T>,payload:(value:T)=>unknown,scoped=false){
    let queries=0,dbRowJsonBytes=0,queryMs=0;
    const db:Db={query:(async(text:string,params?:unknown[])=>{
     queries++;const start=performance.now(),result=await client.query(text,params);queryMs+=performance.now()-start;
     dbRowJsonBytes+=Buffer.byteLength(JSON.stringify(result.rows),'utf8');
     if(scoped)assertPrivateExcluded(result.rows);
     return result;
    }) as Db['query']};
    const start=performance.now(),value=await read(db),publicJsonBytes=Buffer.byteLength(JSON.stringify(payload(value)),'utf8');
    return {value,metrics:{queries,dbRowJsonBytes,publicJsonBytes,queryMs:Number(queryMs.toFixed(2)),elapsedMs:Number((performance.now()-start).toFixed(2))}};
   }
   try{
    // Reuse the existing 10k fixture. All compared reads share one read-only snapshot.
    await client.query('begin isolation level repeatable read read only');
    const legacy=await measure(db=>readPmState(db,workspace),value=>publicData(value,false,DEFAULT_TEAMS,actorId));
    const currentScope=actorScope(legacy.value.access,legacy.value.members.find(member=>member.id===actorId)!);
    const overview=await measure(db=>new PostgresOverviewReadRepository(db,workspace,now).queryOverview(currentScope,query),value=>value,true);
    const detail=await measure(db=>new PostgresTaskDetailReadRepository(db,workspace,now).queryTaskDetail(currentScope,taskId),value=>value,true);
    assert.equal(legacy.value.tasks.filter(task=>task.id.startsWith('overview-unrelated-')).length,10000);
    assert.deepEqual(overview.value,await new MemoryOverviewReadRepository(legacy.value,now).queryOverview(currentScope,query));
    assert.deepEqual(detail.value,taskDetailView(legacy.value,currentScope,taskId,now));
    // Negative control: the guard must reject a full private server State, but not permitted task narrative.
    assert.throws(()=>assertPrivateExcluded(legacy.value));
    assertPrivateExcluded(overview.value);assertPrivateExcluded(detail.value);
    assert.equal(detail.value.task.description,'PRIVATE task description');
    assert.deepEqual(detail.value.related.map(task=>task.id),['review']);
    assert.equal(overview.value.projects.find(row=>row.project.id==='cross')?.effort?.plannedHours,8);
    assert.equal(overview.value.projects.find(row=>row.project.id==='cross')?.effort?.actualHours,2);
    const combinedScoped={queries:overview.metrics.queries+detail.metrics.queries,dbRowJsonBytes:overview.metrics.dbRowJsonBytes+detail.metrics.dbRowJsonBytes,publicJsonBytes:overview.metrics.publicJsonBytes+detail.metrics.publicJsonBytes};
    assert.ok(overview.metrics.queries>0&&detail.metrics.queries>0);
    assert.ok(combinedScoped.queries<legacy.metrics.queries);
    assert.ok(combinedScoped.dbRowJsonBytes<legacy.metrics.dbRowJsonBytes);
    assert.ok(combinedScoped.publicJsonBytes<legacy.metrics.publicJsonBytes);
    await client.query('commit');
    console.info(JSON.stringify({scopedReadComparison:{
     syntheticOnly:true,productionTouched:false,workspace,actorId,taskId,query,now:now.toISOString(),unrelatedTasks:10000,
     scope:'data-read layer, excluding HTTP/session/bootstrap and transaction setup; legacy overfetch versus equivalent selected UI facts',
     bytes:'UTF-8 serialized database-row JSON and public business JSON, not wire or compressed HTTP bytes',
     legacy:legacy.metrics,overview:overview.metrics,taskDetail:detail.metrics,combinedScoped,
     timing:'single sample, fixed legacy-first order; informational only, no production SLA or timing assertion'
    }}));
   }catch(error){await client.query('rollback').catch(()=>{});throw error;}
   finally{client.release();}
  });
 }finally{await f.close();}
});
