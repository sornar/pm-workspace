import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {issueSession} from '../server/auth.ts';
import {createApiHandler} from '../server/http.ts';
import {MemoryStore,Repository,type StateStore} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {fixture,task,NOW} from './fixtures.ts';

async function harness(unsupported=false,brokenKpi=false,hiddenProject=false){
 const state=fixture();state.projects=[{id:'project1',title:'HTTP review project',description:'PRIVATE narrative',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}];
 state.tasks=[task('task1','alice',{projectId:'project1',status:'BLOCKED'})];
 state.fte.actualEntries=[{id:'actual1',memberId:'alice',taskId:'task1',workDate:'2026-09-14',workType:'PROJECT',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:1,note:'PRIVATE actual note',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW}];
 state.outcomeLinks=[{id:'link1',targetKind:'project',targetId:'project1',kpiId:1,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}];
 if(hiddenProject)state.access={workspaceRoles:[],teamMemberships:[{id:'membership1',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}],projectTeams:[{id:'hidden-scope',projectId:'project1',teamId:'TEAM_B',version:1,createdAt:NOW}],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 let writes=0,aggregateReads=0,kpiReads=0;
 const store=new MemoryStore(state);store.save=async()=>{writes++;};
 const unsupportedStore:StateStore={load:async()=>{aggregateReads++;throw Error('Aggregate fallback forbidden');},save:async()=>{writes++;},bootstrapPage:async memberId=>({actor:state.members.find(row=>row.id===memberId)!,access:{workspaceRoles:[],teamMemberships:[],projectTeams:[]},workstreams:[]})};
 const repo=new Repository(unsupported?unsupportedStore:store),logs:Record<string,unknown>[]=[];
 const kpis=new DemoKpiStore(),readKpis=kpis.get.bind(kpis);
 kpis.get=async ids=>{kpiReads++;if(brokenKpi)throw Error('password=PRIVATE KPI source');return readKpis(ids);};
 const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret:'test-secret-longer-than-thirty-two-characters',googleClientId:'test'};
 const handler=createApiHandler(cfg,repo,undefined,kpis,undefined,{log:entry=>logs.push(entry)});
 const server=createServer((req,res)=>void handler(req,res));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const session=issueSession(state.members[hiddenProject?1:0],cfg.secret);
 return {repo,state,logs,counts:()=>({writes,aggregateReads,kpiReads}),get:(path:string,authorized=true)=>fetch(cfg.origin+path,{headers:authorized?{Cookie:'pm_session='+session.token}:{}}),close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}
const path='/api/project-review?project=project1&weekStart=2026-09-14';

test('project review memory API is read-only, no-store and contains no raw notes',async()=>{
 const h=await harness();try{
  const response=await h.get(path);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const page=await response.json();assert.equal(page.project.id,'project1');assert.equal(page.weekStart,'2026-09-14');assert.equal(page.facts.blocked,1);assert.equal(page.weeklyHours.actualHours,1);
  assert.ok(!JSON.stringify(page).includes('PRIVATE'));assert.equal(h.counts().writes,0);assert.equal(h.logs.at(-1)?.route,'/api/project-review');
 }finally{await h.close();}
});

test('project review API rejects unauthenticated, invalid/duplicate queries and missing projects',async()=>{
 const h=await harness();try{
  assert.equal((await h.get(path,false)).status,401);
  for(const query of ['project=project1&weekStart=2026-09-15','project=project1&weekStart=2026-09-14&private=SECRET','project=project1&project=project2&weekStart=2026-09-14'])assert.equal((await h.get('/api/project-review?'+query)).status,400);
  const missing=await h.get('/api/project-review?project=HIDDEN_ID&weekStart=2026-09-14');assert.equal(missing.status,404);assert.ok(!(await missing.text()).includes('HIDDEN_ID'));
  assert.equal(h.counts().writes,0);assert.ok(!JSON.stringify(h.logs).includes('SECRET'));
 }finally{await h.close();}
});

test('project review API accepts the Task list owner key and declines unavailable assignees before optional reads',async()=>{
 const h=await harness();try{
  const selected=await h.get(path+'&owner=alice');assert.equal(selected.status,200);
  const page=await selected.json();
  assert.deepEqual(page.query,{projectId:'project1',weekStart:'2026-09-14',ownerId:'alice'});
  assert.deepEqual(page.ownerOptions,[{id:'alice',name:'alice'}]);
  assert.equal(page.facts.blocked,1);assert.equal(page.weeklyHours.actualHours,1);
  assert.equal(h.counts().kpiReads,1);
  for(const suffix of ['&owner=%20alice','&owner=alice&owner=bob'])assert.equal((await h.get(path+suffix)).status,400);
  let unavailable:unknown;
  for(const id of ['bob','UnknownAssignee']){
   const response=await h.get(path+'&owner='+id);assert.equal(response.status,403);
   const failure=await response.json();assert.equal(failure.error.code,'FORBIDDEN');assert.ok(!JSON.stringify(failure).includes(id));
   if(unavailable)assert.deepEqual(failure,unavailable);else unavailable=failure;
  }
  assert.deepEqual(h.counts(),{writes:0,aggregateReads:0,kpiReads:1});
 }finally{await h.close();}
});

test('KPI source failure preserves PM/FTE facts and exposes only source availability',async()=>{
 const h=await harness(false,true);try{
  const response=await h.get(path);assert.equal(response.status,200);const page=await response.json();
  assert.equal(page.facts.blocked,1);assert.equal(page.weeklyHours.actualHours,1);assert.equal(page.outcomes,null);assert.equal(page.sources.outcomes.status,'unavailable');
  assert.ok(!JSON.stringify(page).includes('PRIVATE'));assert.ok(!JSON.stringify(h.logs).includes('password'));assert.equal(h.counts().writes,0);
 }finally{await h.close();}
});

test('store without scoped project review adapter returns unavailable without aggregate fallback',async()=>{
 const h=await harness(true);try{
  const response=await h.get(path);assert.equal(response.status,503);const page=await response.json();assert.equal(page.error.code,'DEPENDENCY_UNAVAILABLE');assert.equal(h.counts().aggregateReads,0);assert.equal(h.counts().writes,0);
 }finally{await h.close();}
});

test('authenticated Team Member cannot read hidden project IDs, facts, owners or export data',async()=>{
 const h=await harness(false,false,true);try{
  const response=await h.get(path);assert.equal(response.status,404);const body=await response.text();
  for(const hidden of ['project1','HTTP review project','PRIVATE','blocked','actualHours'])assert.ok(!body.includes(hidden),hidden);
  assert.equal(h.counts().writes,0);
 }finally{await h.close();}
});
