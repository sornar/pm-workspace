import test from 'node:test';
import assert from 'node:assert/strict';
import type {PoolClient} from 'pg';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {issueSession} from '../server/auth.ts';
import {createApiHandler} from '../server/http.ts';
import {Repository} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresStateStore,readPmState,writePmState} from '../server/postgres-state.ts';
import {PostgresProjectReviewReadRepository,type ProjectReviewQueryConnection} from '../server/read-models/postgres-project-review.ts';
import {PostgresTaskReadRepository} from '../server/read-models/postgres-task-read.ts';
import {MemoryProjectReviewReadRepository} from '../server/read-models/memory-project-review.ts';
import {actorScope} from '../src/domain/access.ts';
import {normalizeTaskQuery} from '../src/domain/task-query.ts';
import {DomainError} from '../src/domain/validation.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import type {ProjectReviewPage,ProjectReviewQuery} from '../src/domain/project-review.ts';
import {reviewCounts,reviewSnapshot} from '../src/domain/project-review-brief.ts';
import {fixture,NOW} from './fixtures.ts';

const checked=new Date('2026-10-04T10:00:00.000Z'),week='2026-09-14',workspace='wr1-read';
const A='MASTER_ORDER_ALLOCATION',B='DEMAND_SUPPLY';
const query:ProjectReviewQuery={projectId:'cross',weekStart:week};
const kpis=[{id:1,name:'Visible KPI',team:'Team A',team_id:A,workstream_id:null,comment:'PRIVATE KPI comment'},
 {id:2,name:'HIDDEN KPI',team:'Team B',team_id:B,workstream_id:null}];


const comparable=(page:ProjectReviewPage)=>({...page,sources:{...page.sources,outcomes:{...page.sources.outcomes,checkedAt:'independent KPI check'}}});
const errorStatus=(status:number)=>(error:unknown)=>error instanceof DomainError&&error.status===status&&!/cross|hidden|DEMAND_SUPPLY|PRIVATE/.test(error.message);

test('WR1 scoped PostgreSQL projection: parity, fresh access, optional sources and bounded reads',async t=>{
 const f=await postgresFixture();
 try{
  await f.admin.query(`grant pm_workspace_writer to ${new URL(f.runtimeUrl).username}`);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'fixture')",[workspace]);
  const source=projectReviewFixture(),before={...fixture(),members:[],tasks:[],projects:[],current:[],fte:emptyFteState()};
  await f.admin.query('begin');
  try{await writePmState(f.admin,workspace,before,source);await f.admin.query('commit');}catch(error){await f.admin.query('rollback');throw error;}
  let state=await readPmState(f.pool,workspace);
  const scope=(id:string)=>actorScope(state.access,state.members.find(row=>row.id===id)!);
  const sql=new PostgresProjectReviewReadRepository(f.pool,workspace,checked,{kpis:async()=>kpis});
  await t.test('Admin / Team PM / Member match memory for selected Teams, past and year-boundary weeks',async()=>{
   for(const actor of ['pm','charlie','alice','bob'])for(const selection of [query,{...query,weekStart:'2025-12-29'},{...query,teamId:actor==='bob'?B:A},{...query,projectId:actor==='bob'?'hidden':'empty'},{...query,projectId:actor==='bob'?'hidden':'archived'}]){
    const expected=await new MemoryProjectReviewReadRepository(state,checked,{kpis:async()=>kpis}).queryProjectReview(scope(actor),selection);
    const actual=await sql.queryProjectReview(scope(actor),selection);
    assert.deepEqual(comparable(actual),comparable(expected),actor+' '+JSON.stringify(selection));
    assert.ok(Number.isFinite(Date.parse(actual.sources.outcomes.checkedAt)));
   }
   const alice=await sql.queryProjectReview(scope('alice'),query),teamPm=await sql.queryProjectReview(scope('charlie'),query);
   assert.equal(alice.facts.total,5);assert.equal(alice.facts.blocked,1);
   assert.deepEqual(alice.weeklyHours,{plannedHours:8,actualHours:2,planEntryCount:1,actualEntryCount:1});
   assert.equal(alice.project.ownerId,undefined);assert.equal(teamPm.items.find(row=>row.sourceId==='decision')?.canAct,false,'cross-Team project must remain restricted');
   assert.equal(alice.items.find(row=>row.sourceId==='request1')?.requesterName,'FTE requester only');
   assert.ok(teamPm.items.some(row=>row.sourceKind==='PROJECT_PLAN'));assert.ok(alice.items.some(row=>row.sourceKind==='FTE'));
   for(const value of ['PRIVATE','HIDDEN','googleSub','@gmail.com','bob'])assert.ok(!JSON.stringify(alice).includes(value),value);
  });
  await t.test('assignees and queue totals follow the selected Team on both read models',async()=>{
   const memory=new MemoryProjectReviewReadRepository(state,checked,{kpis:async()=>kpis});
   const tasks=new PostgresTaskReadRepository(f.pool,workspace,checked);
   const all=await sql.queryProjectReview(scope('pm'),query);
   assert.deepEqual(all.ownerOptions,[{id:'alice',name:'alice'},{id:'bob',name:'bob'}]);
   const selected=await sql.queryProjectReview(scope('pm'),{...query,ownerId:'bob'});
   assert.equal(selected.facts.total,1);assert.deepEqual(selected.weeklyHours,all.weeklyHours);
   assert.deepEqual(selected.items.filter(row=>row.sourceKind==='TASK').map(row=>row.sourceId),['hidden-task']);
   assert.ok(all.items.some(row=>row.sourceKind==='DUE_CHANGE'&&row.sourceId==='due1'));
   assert.ok(!selected.items.some(row=>row.sourceKind==='DUE_CHANGE'));
   for(const [actor,teamId,ownerId] of [['pm',A,'alice'],['charlie',A,'alice'],['alice',A,'alice'],['bob',B,'bob']] as const){
    const selection={...query,teamId,ownerId},actorScope=scope(actor);
    const page=await sql.queryProjectReview(actorScope,selection);
    assert.deepEqual(comparable(page),comparable(await memory.queryProjectReview(actorScope,selection)));
    assert.deepEqual(page.ownerOptions,[{id:ownerId,name:ownerId}]);
    assert.equal(page.facts.total,ownerId==='alice'?5:1);
    assert.equal(page.facts.open+page.facts.done,page.facts.total);
    for(const [metric,filter] of [['open','queue=open'],['done','status=DONE'],['blocked','status=BLOCKED'],['overdue','queue=overdue'],['review','status=IN_REVIEW'],['unscheduled','queue=unscheduled']] as const){
     const params=new URLSearchParams(filter);
     params.set('project',query.projectId);params.set('team',teamId);params.set('owner',ownerId);
     const queue=await tasks.queryTasks(actorScope,normalizeTaskQuery(params));
     assert.equal(page.facts[metric],queue.total);
     assert.ok(queue.items.every(task=>task.ownerId===ownerId&&task.projectId===query.projectId&&task.status!=='CANCELLED'));
     if(metric==='open')assert.deepEqual(queue.items.map(task=>task.id),ownerId==='alice'?['blocked','review','returned','undated']:['hidden-task']);
     if(metric==='done')assert.deepEqual(queue.items.map(task=>task.id),ownerId==='alice'?['done']:[]);
    }
   }
  });
  await t.test('invalid / hidden / forged and revoked access fail without optional reads',async()=>{
   let calls=0;const guarded=new PostgresProjectReviewReadRepository(f.pool,workspace,checked,{kpis:async()=>{calls++;return kpis;}});
   await assert.rejects(()=>guarded.queryProjectReview(scope('alice'),{...query,weekStart:'2026-09-15'}),errorStatus(400));
   await assert.rejects(()=>guarded.queryProjectReview(scope('alice'),{...query,projectId:'hidden'}),errorStatus(404));
   await assert.rejects(()=>guarded.queryProjectReview(scope('alice'),{...query,teamId:B}),errorStatus(403));
   for(const ownerId of ['bob','unknown'])await assert.rejects(()=>guarded.queryProjectReview(scope('alice'),{...query,ownerId}),
    {status:403,message:'FORBIDDEN: Assignee unavailable for this review.'});
   await assert.rejects(()=>guarded.queryProjectReview(scope('pm'),{...query,teamId:A,ownerId:'bob'}),errorStatus(403));
   const forged={...scope('pm'),memberId:'alice'};await assert.rejects(()=>guarded.queryProjectReview(forged,{...query,projectId:'hidden'}),errorStatus(404));
   const stale=scope('alice');await f.admin.query("update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id='alice'",[workspace]);
   await assert.rejects(()=>guarded.queryProjectReview(stale,query),errorStatus(404));
   await f.admin.query("update pm_workspace.pm_team_memberships set active=true where scope=$1 and member_id='alice'",[workspace]);
   await f.admin.query("update pm_workspace.pm_members set active=false where scope=$1 and id='alice'",[workspace]);
   await assert.rejects(()=>guarded.queryProjectReview(stale,query),errorStatus(403));
   await f.admin.query("update pm_workspace.pm_members set active=true where scope=$1 and id='alice'",[workspace]);assert.equal(calls,0);
  });
  await t.test('same project, Task and ledger IDs in another workspace never enter this projection',async()=>{
   const otherScope='wr1-other',other=projectReviewFixture();other.projects.forEach(row=>{row.title='OTHER WORKSPACE PROJECT';});other.tasks.forEach(row=>{row.title='OTHER WORKSPACE TASK';});
   await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'fixture')",[otherScope]);
   await f.admin.query('begin');try{await writePmState(f.admin,otherScope,before,other);await f.admin.query('commit');}catch(error){await f.admin.query('rollback');throw error;}
   const actual=await sql.queryProjectReview(scope('alice'),query),expected=await new MemoryProjectReviewReadRepository(state,checked,{kpis:async()=>kpis}).queryProjectReview(scope('alice'),query);
   assert.deepEqual(comparable(actual),comparable(expected));assert.ok(!JSON.stringify(actual).includes('OTHER WORKSPACE'));
  });
  await t.test('Workspace Admin demotion and Team PM downgrade immediately replace stale capabilities',async()=>{
   const admin=scope('pm'),teamPm=scope('charlie');
   await f.admin.query("update pm_workspace.pm_workspace_roles set role='USER' where scope=$1 and member_id='pm'",[workspace]);
   try{await assert.rejects(()=>sql.queryProjectReview(admin,query),errorStatus(404));}finally{await f.admin.query("update pm_workspace.pm_workspace_roles set role='WORKSPACE_ADMIN' where scope=$1 and member_id='pm'",[workspace]);}
   await f.admin.query("update pm_workspace.pm_team_memberships set role='TEAM_MEMBER' where scope=$1 and member_id='charlie'",[workspace]);
   try{
    const actual=await sql.queryProjectReview(teamPm,query);assert.equal(actual.items.find(row=>row.sourceId==='review')?.canAct,false);
    assert.ok(!actual.items.some(row=>row.sourceKind==='PROJECT_PLAN'));assert.ok(!actual.items.some(row=>row.sourceId==='request1'));
   }finally{await f.admin.query("update pm_workspace.pm_team_memberships set role='TEAM_PM' where scope=$1 and member_id='charlie'",[workspace]);}
  });
  await t.test('returned FTE owner reviews follow manager visibility and match memory',async()=>{
   await f.admin.query("update pm_workspace.pm_fte_owner_reviews set status='RETURNED',decided_at=$2::timestamptz where scope=$1 and id='owner-review'",[workspace,NOW]);
   try{
    const returned=structuredClone(state);returned.fte.ownerReviews[0].status='RETURNED';returned.fte.ownerReviews[0].decidedAt=NOW;
    for(const id of ['pm','charlie','alice']){
     const actual=await sql.queryProjectReview(scope(id),query),expected=await new MemoryProjectReviewReadRepository(returned,checked,{kpis:async()=>kpis}).queryProjectReview(scope(id),query);
     assert.deepEqual(comparable(actual),comparable(expected));assert.equal(actual.items.some(row=>row.sourceId==='owner-review'),id!=='alice');
    }
   }finally{await f.admin.query("update pm_workspace.pm_fte_owner_reviews set status='PENDING',decided_at=null where scope=$1 and id='owner-review'",[workspace]);}
  });
  await t.test('compatibility fallback agrees with existing domain roles',async()=>{
   await f.admin.query("update pm_workspace.pm_access_cutover set mode='COMPATIBILITY' where scope=$1",[workspace]);state=await readPmState(f.pool,workspace);
   for(const id of ['pm','alice'])assert.deepEqual(comparable(await sql.queryProjectReview(scope(id),query)),comparable(await new MemoryProjectReviewReadRepository(state,checked,{kpis:async()=>kpis}).queryProjectReview(scope(id),query)));
   await f.admin.query("update pm_workspace.pm_access_cutover set mode='ENFORCED' where scope=$1",[workspace]);state=await readPmState(f.pool,workspace);
  });
  await t.test('partial FTE / KPI differs from empty entries and never erases PM facts',async()=>{
   const none=await sql.queryProjectReview(scope('alice'),{...query,weekStart:'2026-09-21'});assert.equal(none.weeklyHours?.actualEntryCount,0);assert.equal(none.sources.fte.status,'ready');
   const unavailable=new PostgresProjectReviewReadRepository(f.pool,workspace,checked,{fteAvailable:false,kpis:async()=>{throw new Error('PRIVATE upstream detail');}});
   const partial=await unavailable.queryProjectReview(scope('alice'),query);assert.equal(partial.weeklyHours,null);assert.equal(partial.outcomes,null);assert.equal(partial.sources.fte.status,'unavailable');assert.equal(partial.facts.blocked,1);assert.ok(!JSON.stringify(partial).includes('PRIVATE'));
  });
  await t.test('StateStore uses readonly scoped repository and recovers a real optional SQL failure with a savepoint',async()=>{
   let failFte=true;const statements:string[]=[];
   const store=Object.assign(Object.create(PostgresStateStore.prototype),{scope:workspace,pool:{connect:async()=>{
    const client=await f.pool.connect();
    return {query:async(text:string,params?:unknown[])=>{statements.push(text);if(failFte&&text.startsWith('/* project-review:fte */')){failFte=false;return client.query('select 1/0');}return client.query(text,params);},release:()=>client.release()} as unknown as PoolClient;
   }},load:()=>{throw new Error('Aggregate load is forbidden');}}) as PostgresStateStore;
   const partial=await store.projectReviewPage(scope('alice'),query,checked,{kpis:async()=>kpis});
   assert.equal(partial.sources.fte.status,'unavailable');assert.equal(partial.weeklyHours,null);assert.equal(partial.facts.blocked,1);assert.equal(partial.sources.outcomes.status,'ready');
   assert.ok(statements.includes('begin isolation level repeatable read read only'));assert.ok(statements.includes('rollback to savepoint wr1_fte'));assert.ok(statements.includes('commit'));
   const recovered=await store.projectReviewPage(scope('alice'),query,checked,{kpis:async()=>kpis});assert.equal(recovered.weeklyHours?.actualHours,2);
   assert.equal((await f.pool.query('select 1 as ok')).rows[0].ok,1);
  });
  await t.test('authenticated HTTP uses the PostgreSQL adapter with no-store, permitted exports and no aggregate/write fallback',async http=>{
   let writes=0,aggregateReads=0;
   const store=Object.assign(Object.create(PostgresStateStore.prototype),{scope:workspace,pool:f.pool,load:()=>{aggregateReads++;throw new Error('Aggregate load forbidden');},save:()=>{writes++;throw new Error('Write forbidden');}}) as PostgresStateStore;
   let kpiReads=0;
   const kpiStore=new DemoKpiStore();kpiStore.get=async()=>{kpiReads++;return kpis;};
   const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret:'isolated-test-secret-longer-than-thirty-two-characters',googleClientId:'test'};
   const logs:Record<string,unknown>[]=[],requests:unknown[]=[];
   const handler=createApiHandler(cfg,new Repository(store),undefined,kpiStore,undefined,{log:entry=>logs.push(entry)},{
    reviewAdvisor:async(counts,language)=>{requests.push({counts,language});return null;},
   });
   const server=createServer((req,res)=>void handler(req,res));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
   cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
   const {token,claims}=issueSession(state.members.find(row=>row.id==='alice')!,cfg.secret);
   const get=(params:string,authenticated=true)=>fetch(cfg.origin+'/api/project-review?'+params,{headers:authenticated?{Cookie:'pm_session='+token}:{}});
   try{
    const params='project=cross&weekStart='+week,response=await get(params);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    const page=await response.json();assert.equal(page.facts.blocked,1);assert.equal(page.weeklyHours.actualHours,2);assert.equal(page.project.ownerId,undefined);
    assert.ok(!/PRIVATE|HIDDEN|googleSub|@gmail.com/.test(JSON.stringify(page)));
    assert.equal((await get(params,false)).status,401);assert.equal((await get('project=cross&weekStart=2026-09-15')).status,400);
    const hidden=await get('project=hidden&weekStart='+week);assert.equal(hidden.status,404);assert.ok(!(await hidden.text()).includes('HIDDEN PROJECT'));
    assert.equal(writes,0);assert.equal(aggregateReads,0);assert.equal(logs.at(-1)?.route,'/api/project-review');
    await http.test('meeting brief rechecks the SQL scope and sends only scoped task counts to the advisor',async()=>{
     const selection=params+'&owner=alice&team='+A;
     const selected=await get(selection);assert.equal(selected.status,200);
     const report:ProjectReviewPage=await selected.json(),initialKpiReads=kpiReads;
     assert.ok(report.facts.open>0);
     const brief=(filter:string,snapshot=reviewSnapshot(report.facts))=>fetch(cfg.origin+'/api/project-review/brief?'+filter,{
      method:'POST',headers:{Cookie:'pm_session='+token,Origin:cfg.origin,'X-CSRF-Token':claims.csrf,'Content-Type':'application/json'},
      body:JSON.stringify({language:'th',snapshot}),
     });
     assert.equal((await brief('project=hidden&weekStart='+week)).status,404);
     assert.equal((await brief(params+'&team='+B)).status,403);
     assert.equal((await brief(selection,'0/0/0/0/0/0/0')).status,409);
     assert.equal(requests.length,0);
     const result=await brief(selection);assert.equal(result.status,200);
     assert.deepEqual(await result.json(),{source:'local'});
     assert.deepEqual(requests,[{counts:reviewCounts(report.facts),language:'th'}]);
     assert.equal(kpiReads,initialKpiReads);assert.equal(writes,0);assert.equal(aggregateReads,0);
     assert.equal(logs.at(-1)?.route,'/api/project-review/brief');
    });
   }finally{await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});}
  });
  await t.test('selected-column transport stays fixed with 12000 unrelated Tasks and uses existing project index',async()=>{
   const captured:Array<{text:string;params:unknown[];bytes:number}>=[];const db:ProjectReviewQueryConnection={query:async(text,params=[])=>{const result=await f.pool.query(text,params);const serialized=JSON.stringify(result.rows);for(const privateValue of ['PRIVATE','googleSub','@gmail.com','sourceSnapshot'])assert.ok(!serialized.includes(privateValue),privateValue);captured.push({text,params,bytes:Buffer.byteLength(serialized)});return result;}};
   const reader=new PostgresProjectReviewReadRepository(db,workspace,checked,{kpis:async()=>kpis});
   const initial=await reader.queryProjectReview(scope('alice'),query);assert.equal(captured.length,2);const bytes=captured.reduce((total,row)=>total+row.bytes,0);captured.length=0;
   await f.admin.query(`insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt")
    select $1,100+g,'unrelated-'||g,'Unrelated','PRIVATE unrelated','MASTER_DATA','unrelated','alice','NORMAL',null,date '2026-01-01'+(g%365),'IN_PROGRESS',false,'BAU',null,1,'alice',$2::timestamptz,$2::timestamptz from generate_series(1,12000) g`,[workspace,NOW]);
   await f.admin.query('analyze pm_workspace.pm_tasks');
   const after=await reader.queryProjectReview(scope('alice'),query);assert.deepEqual(comparable(after),comparable(initial));assert.equal(captured.length,2);assert.equal(captured.reduce((total,row)=>total+row.bytes,0),bytes);
   const pm=captured.find(row=>row.text.startsWith('/* project-review:pm */'))!;
   const plan=(await f.pool.query('explain (analyze,buffers,format json) '+pm.text,pm.params)).rows[0]['QUERY PLAN'];
   assert.ok(JSON.stringify(plan).includes('pm_tasks_projectid'),'selected project must use the existing project index');
   console.info(JSON.stringify({projectReviewExplain:{unrelatedTasks:12000,dataQueries:captured.length,projectionBytes:bytes,index:'pm_tasks_projectid',executionMs:plan[0]['Execution Time'],planningMs:plan[0]['Planning Time']}}));
  });
 }finally{await f.close();}
});
