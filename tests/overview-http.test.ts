import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {Repository,MemoryStore} from '../server/store.ts';
import {requestRoute} from '../server/observability.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';
import {getOverview,getTaskDetail} from '../src/lib/client.ts';

test('Overview HTTP is a scoped no-store read with strict filters and no command dispatch',async()=>{
 const state=projectReviewFixture(),store=new MemoryStore(state);let writes=0;
 store.save=async()=>{writes++;throw Error('Read must not write');};
 const config={mode:'google' as const,origin:'http://127.0.0.1',secret:'synthetic-overview-test-secret-longer-than-32',googleClientId:'test'};
 const handler=createApiHandler(config,new Repository(store));
 const server=createServer((req,res)=>void handler(req,res));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 config.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const token=issueSession(state.members.find(row=>row.id==='alice')!,config.secret).token;
 const get=(query:string,authenticated=true)=>fetch(config.origin+'/api/overview'+query,{headers:authenticated?{Cookie:'pm_session='+token}:{}});
 try{
  const response=await get('?weekStart=2026-09-14&project=cross');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const page=await response.json();assert.equal(page.query.weekStart,'2026-09-14');assert.equal(page.query.projectId,'cross');assert.deepEqual(page.projects.map((row:any)=>row.project.id),['cross']);
  assert.ok(!JSON.stringify(page).includes('PRIVATE actual note'));assert.ok(!JSON.stringify(page).includes('PRIVATE project narrative'));assert.ok(!JSON.stringify(page).includes('HIDDEN'));
  assert.equal((await get('?weekStart=2026-09-14',false)).status,401);
  for(const query of ['', '?weekStart=2026-10-06','?weekStart=2026-09-14&weekStart=2026-09-21','?weekStart=2026-09-14&unexpected=1'])assert.equal((await get(query)).status,400,query);
  assert.equal((await get('?weekStart=2026-09-14&team=DEMAND_SUPPLY')).status,403);
  for(const projectId of ['hidden','missing'])assert.equal((await get('?weekStart=2026-09-14&project='+projectId)).status,404);
  assert.equal(writes,0);
  assert.equal(requestRoute('/api/overview'),'/api/overview');assert.equal(requestRoute('/api/overview/private'),'unknown');
 }finally{await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});}
});

test('scoped read client encodes approved Overview and Task Detail queries',async()=>{
 const original=globalThis.fetch,seen:string[]=[];globalThis.fetch=async input=>{seen.push(String(input));return new Response('{}',{status:200,headers:{'content-type':'application/json'}});};
 try{await getOverview({weekStart:'2026-09-14',teamId:'MASTER ORDER/ALLOC',projectId:'cross ?#'});await getTaskDetail('task /?#');}finally{globalThis.fetch=original;}
 assert.deepEqual(seen,['/api/overview?weekStart=2026-09-14&team=MASTER+ORDER%2FALLOC&project=cross+%3F%23','/api/task-detail?taskId=task+%2F%3F%23']);
});
