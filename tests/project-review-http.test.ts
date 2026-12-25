import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {issueSession} from '../server/auth.ts';
import {createApiHandler,type ApiServices} from '../server/http.ts';
import {MemoryStore,Repository,type StateStore} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {MemoryLoginLimiter} from '../server/login-limiter.ts';
import {fixture,task,NOW} from './fixtures.ts';

async function harness(unsupported=false,brokenKpi=false,hiddenProject=false,services:ApiServices={},secondAssignee=false){
 const state=fixture();state.projects=[{id:'project1',title:'HTTP review project',description:'PRIVATE narrative',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}];
 state.tasks=[task('task1','alice',{projectId:'project1',status:'BLOCKED',dueDate:'2000-01-01'})];
 if(secondAssignee)state.tasks.push(task('extra','bob',{projectId:'project1',title:'PRIVATE',status:'DONE'}));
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
 const handler=createApiHandler(cfg,repo,undefined,kpis,new MemoryLoginLimiter(()=>0),{log:entry=>logs.push(entry)},services);
 const server=createServer((req,res)=>void handler(req,res));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const session=issueSession(state.members[hiddenProject?1:0],cfg.secret);
 const brief=(payload:unknown={language:'en',snapshot:'1/0/1/1/1/0/0'},suffix='',headers:Record<string,string>={})=>
  fetch(cfg.origin+'/api/project-review/brief?project=project1&weekStart=2026-09-14'+suffix,{method:'POST',
   headers:{Cookie:'pm_session='+session.token,'Content-Type':'application/json',Origin:cfg.origin,'X-CSRF-Token':session.claims.csrf,...headers},body:JSON.stringify(payload)});
 return {repo,state,logs,brief,counts:()=>({writes,aggregateReads,kpiReads}),get:(path:string,authorized=true)=>fetch(cfg.origin+path,{headers:authorized?{Cookie:'pm_session='+session.token}:{}}),close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}
const path='/api/project-review?project=project1&weekStart=2026-09-14';

test('weekly brief uses the permitted projection without an AI grant or optional source reads',async()=>{
 const h=await harness();try{
  const response=await h.brief();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{source:'local'});
  assert.deepEqual(h.counts(),{writes:0,aggregateReads:0,kpiReads:0});
  assert.equal(h.logs.at(-1)?.route,'/api/project-review/brief');
 }finally{await h.close();}
});

test('weekly brief rejects stale counts, client prompts, CSRF failures and out-of-scope filters before inference',async()=>{
 let calls=0;
 const services={reviewAdvisor:async()=>{calls++;return null;}};
 const h=await harness(false,false,false,services),hidden=await harness(false,false,true,services);
 try{
  assert.equal((await h.brief(undefined,'',{Cookie:''})).status,401);
  for(const headers of [{'X-CSRF-Token':'invalid'},{Origin:'https://untrusted.invalid'}] as Record<string,string>[]){
   assert.equal((await h.brief(undefined,'',headers)).status,403);
  }
  for(const payload of [{language:'de',snapshot:'1/0/1/1/1/0/0'},{language:'en',snapshot:'1/0/1/1/1/0/0',prompt:'PRIVATE'},null,{language:'en'}]){
   assert.equal((await h.brief(payload)).status,400);
  }
  assert.equal((await h.brief({language:'th',snapshot:'0/0/0/0/0/0/0'})).status,409);
  assert.equal((await h.brief(undefined,'&owner=bob')).status,403);
  assert.equal((await h.brief(undefined,'&team=SECRET')).status,403);
  assert.equal((await h.brief(undefined,'&project=project1')).status,400);
  assert.equal((await hidden.brief()).status,404);
  assert.equal(calls,0);
  assert.ok(!JSON.stringify(h.logs).includes('PRIVATE'));
  assert.equal(h.counts().writes,0);
 }finally{await h.close();await hidden.close();}
});

test('weekly brief forwards only server counts after scope checks and limits repeated requests',async()=>{
 const inputs:unknown[]=[];
 const advice={focus:'blocked' as const,question:'Which obstacle can the team clear first?'};
 const h=await harness(false,false,false,{reviewAdvisor:async(counts,language)=>{inputs.push({counts,language});return advice;}},true);
 try{
  const first=await h.brief(undefined,'&owner=alice');
  assert.equal(first.status,200);assert.deepEqual(await first.json(),{source:'arsa',...advice});
  assert.deepEqual(inputs,[{counts:{total:1,done:0,open:1,blocked:1,overdue:1,review:0,unscheduled:0},language:'en'}]);
  const repeated=await h.brief(undefined,'&owner=alice');
  assert.deepEqual(await repeated.json(),{source:'local'});
  assert.equal(inputs.length,1);
  assert.equal(h.counts().kpiReads,0);
  assert.ok(!JSON.stringify(h.logs).includes('alice'));
 }finally{await h.close();}
});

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
