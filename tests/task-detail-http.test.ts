import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {Repository,MemoryStore} from '../server/store.ts';
import {requestRoute} from '../server/observability.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';

test('Task Detail HTTP validates scope and query without dispatching a command',async()=>{
 const state=projectReviewFixture(),store=new MemoryStore(state);let writes=0;
 store.save=async()=>{writes++;throw Error('Read must not write');};
 const config={mode:'google' as const,origin:'http://127.0.0.1',secret:'synthetic-task-detail-test-secret-longer-than-32',googleClientId:'test'};
 const handler=createApiHandler(config,new Repository(store));
 const server=createServer((req,res)=>void handler(req,res));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 config.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const token=issueSession(state.members.find(row=>row.id==='alice')!,config.secret).token;
 const get=(query:string,authenticated=true)=>fetch(config.origin+'/api/task-detail'+query,{headers:authenticated?{Cookie:'pm_session='+token}:{}});
 try{
  const response=await get('?taskId=blocked');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const page=await response.json();assert.equal(page.task.id,'blocked');assert.equal(page.capabilities.manage,false);assert.equal(page.capabilities.edit,true);
  assert.ok(!JSON.stringify(page).includes('PRIVATE actual note'));
  assert.equal((await get('?taskId=blocked',false)).status,401);
  for(const query of ['','?taskId=','?taskId=blocked&taskId=review','?taskId=blocked&unexpected=1'])assert.equal((await get(query)).status,400,query);
  for(const taskId of ['missing','hidden-task'])assert.equal((await get('?taskId='+taskId)).status,404);
  assert.equal(writes,0);
  assert.equal(requestRoute('/api/task-detail'),'/api/task-detail');assert.equal(requestRoute('/api/task-detail/private'),'unknown');
 }finally{await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});}
});
