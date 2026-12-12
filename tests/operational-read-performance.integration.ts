import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresTaskReadRepository,type TaskQueryConnection} from '../server/read-models/postgres-task-read.ts';
import {PostgresActionReadRepository,type ActionQueryConnection} from '../server/read-models/postgres-actions.ts';
import {PostgresSearchReadRepository,type SearchQueryConnection} from '../server/read-models/postgres-search.ts';
import {PostgresPortfolioReadRepository,type PortfolioQueryConnection} from '../server/read-models/postgres-portfolio.ts';
import {actorScope} from '../src/domain/access.ts';
import type {AccessState} from '../src/domain/access.ts';
import type {Member} from '../src/domain/model.ts';
import type {TaskQuery} from '../src/domain/task-query.ts';

const NOW=new Date('2026-09-19T01:00:00.000Z');
const WORKSPACE='read-performance';
const TEAM='MASTER_ORDER_ALLOCATION';
const OTHER_TEAM='DATA_REPORT';
const baseTaskQuery:TaskQuery={queue:'',search:'',team:'',workstream:'',owner:'',status:'',priority:'',project:'',workType:'',from:'',to:'',mine:false,limit:50,sort:'due'};

function median(values:number[]){const ordered=[...values].sort((a,b)=>a-b);return ordered[Math.floor(ordered.length/2)];}
async function p50(fn:()=>Promise<unknown>,samples=5){await fn();const values:number[]=[];for(let i=0;i<samples;i++){const start=performance.now();await fn();values.push(performance.now()-start);}return median(values);}
type ExplainRow={'QUERY PLAN':Array<{Plan:{'Total Cost':number;'Plan Rows':number;'Node Type':string}}>};
const plan=(row:ExplainRow)=>row['QUERY PLAN'][0].Plan;
const planEvidence=(row:ExplainRow)=>({cost:Number(plan(row)['Total Cost']),rows:Number(plan(row)['Plan Rows']),node:String(plan(row)['Node Type'])});

const actor:Member={id:'alice',name:'Alice',email:'alice@example.invalid',googleSub:'sub-alice',role:'MEMBER',active:true,version:1,createdAt:'2026-09-01T00:00:00.000Z',defaultWeeklyCapacityHours:null};
const access:AccessState={workspaceRoles:[],teamMemberships:[{id:'tm-alice',memberId:'alice',teamId:TEAM,role:'TEAM_MEMBER',active:true,version:1,createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-01T00:00:00.000Z',source:'MANUAL'}],projectTeams:[],cutover:{mode:'ENFORCED',version:2,updatedAt:'2026-09-01T00:00:00.000Z',updatedBy:'pm'}};
const scope=actorScope(access,actor);

test('database-native operational reads meet 2.0 local rehearsal targets and expose production query plans',async()=>{
 const f=await postgresFixture();
 try{
  const runtimeRole=new URL(f.runtimeUrl).username;await f.admin.query(`grant pm_workspace_writer to ${runtimeRole}`);
  await f.admin.query(`
   insert into pm_workspace.pm_storage(scope,source_fingerprint) values('${WORKSPACE}','performance-fixture');
   insert into pm_workspace.pm_members(scope,position,id,name,email,"googleSub",role,active,version,"createdAt","defaultWeeklyCapacityHours") values
    ('${WORKSPACE}',0,'alice','Alice','alice@example.invalid','sub-alice','MEMBER',true,1,'2026-09-01T00:00:00Z',null),
    ('${WORKSPACE}',1,'bob','Bob','bob@example.invalid','sub-bob','MEMBER',true,1,'2026-09-01T00:00:00Z',null);
   insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active) values
    ('${WORKSPACE}',0,'WS_VISIBLE','${TEAM}','Visible','',1,true),
    ('${WORKSPACE}',1,'WS_HIDDEN','${OTHER_TEAM}','Hidden','',1,true);
   insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values
    ('${WORKSPACE}','tm-alice','alice','${TEAM}','TEAM_MEMBER',true,1,now(),now(),'MANUAL');
   insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values('${WORKSPACE}','ENFORCED',2,now(),'alice');
   insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt")
    select '${WORKSPACE}',g,'perf-'||g,'Task '||g,'',case when g%3=0 then 'WS_HIDDEN' else 'WS_VISIBLE' end,null,case when g%3=0 then 'bob' else 'alice' end,'NORMAL',null,date '2026-01-01'+(g%365),case when g%17=0 then 'BLOCKED' else 'IN_PROGRESS' end,false,'BAU',2,1,'alice','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z'
    from generate_series(1,10000) g;
  `);
  await f.admin.query('analyze pm_workspace.pm_tasks');
  await f.admin.query('analyze pm_workspace.pm_workstreams');

  const captured=new Map<string,{sql:string;params:unknown[]}>(),querySamples=new Map<string,number[]>();
  const connection=(kind:string):TaskQueryConnection&ActionQueryConnection&SearchQueryConnection&PortfolioQueryConnection=>({query:async(text:string,params:unknown[]=[])=>{
   const measured=!text.toLowerCase().startsWith('select count')&&!text.toLowerCase().includes('select count(*)');if(measured)captured.set(kind,{sql:text,params});
   const start=performance.now(),result=await f.pool.query(text,params);if(measured){const samples=querySamples.get(kind)??[];samples.push(performance.now()-start);querySamples.set(kind,samples);}return result;
  }});
  const tasks=new PostgresTaskReadRepository(connection('tasks'),WORKSPACE,NOW);
  const actions=new PostgresActionReadRepository(connection('actions'),WORKSPACE,NOW);
  const search=new PostgresSearchReadRepository(connection('search'),WORKSPACE,[]);
  const portfolio=new PostgresPortfolioReadRepository(connection('portfolio'),WORKSPACE,[],NOW);

  const timings={
   tasks:await p50(()=>tasks.queryTasks(scope,baseTaskQuery)),
   actions:await p50(()=>actions.queryActions(scope,{limit:50})),
   search:await p50(()=>search.search(scope,{q:'Task 99',limit:20})),
   portfolio:await p50(()=>portfolio.queryPortfolio(scope,{}))
  };
  console.info(JSON.stringify({operationalReadTimings:{rows:10000,visibleRows:6667,p50Ms:Object.fromEntries(Object.entries(timings).map(([key,value])=>[key,Number(value.toFixed(2))])),queryP50Ms:Object.fromEntries([...querySamples].map(([key,values])=>[key,Number(median(values).toFixed(2))]))}}));
  assert.ok(timings.tasks<250,`Task p50 ${timings.tasks.toFixed(1)}ms exceeds 250ms`);
  assert.ok(timings.actions<250,`Action p50 ${timings.actions.toFixed(1)}ms exceeds 250ms`);
  assert.ok(timings.search<250,`Search p50 ${timings.search.toFixed(1)}ms exceeds 250ms`);
  assert.ok(timings.portfolio<400,`Portfolio p50 ${timings.portfolio.toFixed(1)}ms exceeds 400ms`);

  // Check the real SQL payload outside the timed samples, including team scope and null handling.
  const taskRows=async(kind:'actions'|'search')=>{
   const {sql,params}=captured.get(kind)!;
   return (await f.pool.query(sql,params)).rows[0].projection.tasks as Array<Record<string,unknown>>;
  };
  const searchRows=await taskRows('search');
  const actionRows=await taskRows('actions');
  const visible=Array.from({length:10000},(_,index)=>index+1).filter(n=>n%3!==0);
  assert.deepEqual(searchRows.map(row=>row.id),visible.map(n=>'perf-'+n));
  const overdueOrBlocked=visible.filter(n=>n%17===0||Date.UTC(2026,0,1+n%365)<Date.UTC(2026,8,19));
  assert.deepEqual(actionRows.map(row=>row.id),overdueOrBlocked.map(n=>'perf-'+n));
  const original=(await f.pool.query(
   "select to_jsonb(t)-'scope'-'position' as task from pm_workspace.pm_tasks t where t.scope=$1 and t.id=$2",
   [WORKSPACE,'perf-1'])).rows[0].task;
  assert.deepEqual(searchRows[0],original);
  assert.deepEqual(actionRows[0],{
   id:original.id,title:original.title,workstream:original.workstream,projectId:'',ownerId:original.ownerId,
   dueDate:original.dueDate,status:original.status,updatedAt:original.updatedAt
  });

  const plans:Record<string,ReturnType<typeof planEvidence>>={};
  for(const [kind,capture] of captured){
   const explained=(await f.pool.query('explain (format json) '+capture.sql,capture.params)).rows[0];
   plans[kind]=planEvidence(explained);
   assert.ok(Number.isFinite(plans[kind].cost)&&plans[kind].cost>0,`${kind} EXPLAIN cost missing`);
  }
  assert.deepEqual([...captured.keys()].sort(),['actions','portfolio','search','tasks']);
  console.info(JSON.stringify({operationalReadRehearsal:{rows:10000,visibleRows:6667,p50Ms:Object.fromEntries(Object.entries(timings).map(([key,value])=>[key,Number(value.toFixed(2))])),plans}}));
 }finally{await f.close();}
});
