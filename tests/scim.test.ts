import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {MemoryStore,Repository} from '../server/store.ts';
import {createApiHandler} from '../server/http.ts';
import {ScimService,hashScimToken} from '../server/scim.ts';
import {emptyProvisioningState} from '../src/domain/provisioning.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {fixture,member,task,NOW} from './fixtures.ts';
import type {State} from '../src/domain/model.ts';

const TOKEN='scim-test-token-with-enough-entropy';
const bearer={authorization:`Bearer ${TOKEN}`};

function scimState():State{
 const state=fixture();
 state.access=emptyAccessState();
 state.access.workspaceRoles=[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}];
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.provisioning={...emptyProvisioningState(),mode:'SCIM',version:1,updatedAt:NOW,updatedBy:'pm',scimTokenHashes:[hashScimToken(TOKEN)],groupMappings:[
  {id:'map-team-a',externalId:'group-team-a',displayName:'Team A members',source:'SCIM',role:'TEAM_MEMBER',teamId:'MASTER_ORDER_ALLOCATION',version:1,createdAt:NOW,updatedAt:NOW},
  {id:'map-admins',externalId:'group-admins',displayName:'Workspace admins',source:'SCIM',role:'WORKSPACE_ADMIN',teamId:null,version:1,createdAt:NOW,updatedAt:NOW}
 ]};
 return state;
}

const userPayload=(externalId='ext-alice',userName='ext.alice@example.com')=>({
 schemas:['urn:ietf:params:scim:schemas:core:2.0:User'],externalId,userName,displayName:'External Alice',active:true
});

test('SCIM bearer authentication uses stored hashes and never accepts missing/raw mismatches',async()=>{
 const repo=new Repository(new MemoryStore(scimState())),service=new ScimService(repo);
 assert.equal((await service.handle({method:'GET',path:'/Users',query:new URLSearchParams(),headers:{}})).status,401);
 assert.equal((await service.handle({method:'GET',path:'/Users',query:new URLSearchParams(),headers:{authorization:'Bearer wrong'}})).status,401);
 const ok=await service.handle({method:'GET',path:'/Users',query:new URLSearchParams(),headers:bearer});
 assert.equal(ok.status,200);assert.equal(ok.body.schemas[0],'urn:ietf:params:scim:api:messages:2.0:ListResponse');
 assert.equal(JSON.stringify(await repo.read()).includes(TOKEN),false);
});

test('SCIM Users POST is idempotent by externalId and list pagination/filter stay bounded',async()=>{
 const repo=new Repository(new MemoryStore(scimState())),service=new ScimService(repo);
 const first=await service.handle({method:'POST',path:'/Users',query:new URLSearchParams(),headers:bearer,body:userPayload()});
 assert.equal(first.status,201);const id=String(first.body.id);
 const replay=await service.handle({method:'POST',path:'/Users',query:new URLSearchParams(),headers:bearer,body:{...userPayload(),displayName:'Renamed externally'}});
 assert.equal(replay.status,200);assert.equal(replay.body.id,id);assert.equal(replay.body.displayName,'Renamed externally');
 const state=await repo.read();assert.equal(state.members.filter(row=>row.id===id).length,1);assert.equal(state.provisioning?.users?.length,1);
 const filtered=await service.handle({method:'GET',path:'/Users',query:new URLSearchParams({filter:'userName eq "ext.alice@example.com"',startIndex:'1',count:'10'}),headers:bearer});
 assert.equal(filtered.status,200);assert.equal(filtered.body.totalResults,1);assert.equal(filtered.body.Resources[0].id,id);
 const tooLarge=await service.handle({method:'GET',path:'/Users',query:new URLSearchParams({count:'101'}),headers:bearer});
 assert.equal(tooLarge.status,400);
});

test('SCIM Group membership reconciles only configured mappings and removal revokes source-managed access',async()=>{
 const repo=new Repository(new MemoryStore(scimState())),service=new ScimService(repo);
 const created=await service.handle({method:'POST',path:'/Users',query:new URLSearchParams(),headers:bearer,body:userPayload()});const memberId=String(created.body.id);
 const unknown=await service.handle({method:'POST',path:'/Groups',query:new URLSearchParams(),headers:bearer,body:{externalId:'unknown',displayName:'Unknown',members:[{value:memberId}]}});
 assert.equal(unknown.status,409);
 const group=await service.handle({method:'POST',path:'/Groups',query:new URLSearchParams(),headers:bearer,body:{externalId:'group-team-a',displayName:'Team A members',members:[{value:memberId}]}});
 assert.ok([200,201].includes(group.status));
 let state=await repo.read();const membership=state.access?.teamMemberships.find(row=>row.memberId===memberId&&row.teamId==='MASTER_ORDER_ALLOCATION');
 assert.equal(membership?.role,'TEAM_MEMBER');assert.equal(membership?.source,'SCIM');assert.equal(membership?.active,true);
 const patch=await service.handle({method:'PATCH',path:'/Groups/map-team-a',query:new URLSearchParams(),headers:bearer,body:{schemas:['urn:ietf:params:scim:api:messages:2.0:PatchOp'],Operations:[{op:'replace',path:'members',value:[]}]}});
 assert.equal(patch.status,200);state=await repo.read();assert.equal(state.access?.teamMemberships.find(row=>row.id===membership?.id)?.active,false);
});

test('SCIM deactivation records blocked desired state without reassigning business ownership, then completes when clear',async()=>{
 const state=scimState();state.members.push(member('scim-blocked'));state.members.find(row=>row.id==='scim-blocked')!.email='blocked@example.com';
 state.tasks.push(task('open-scim','scim-blocked',{status:'IN_PROGRESS'}));
 state.provisioning!.users=[{externalId:'ext-blocked',memberId:'scim-blocked',userName:'blocked@example.com',displayName:'Blocked',source:'SCIM',active:true,version:1,createdAt:NOW,updatedAt:NOW}];
 const repo=new Repository(new MemoryStore(state)),service=new ScimService(repo);
 const blocked=await service.handle({method:'PATCH',path:'/Users/scim-blocked',query:new URLSearchParams(),headers:bearer,body:{schemas:['urn:ietf:params:scim:api:messages:2.0:PatchOp'],Operations:[{op:'replace',path:'active',value:false}]}});
 assert.equal(blocked.status,409);const after=await repo.read();assert.equal(after.members.find(row=>row.id==='scim-blocked')?.active,true);assert.equal(after.tasks.find(row=>row.id==='open-scim')?.ownerId,'scim-blocked');assert.equal(after.provisioning?.deprovisions.at(-1)?.status,'BLOCKED');
 after.tasks.find(row=>row.id==='open-scim')!.status='DONE';const clearRepo=new Repository(new MemoryStore(after)),clearService=new ScimService(clearRepo);
 const completed=await clearService.handle({method:'PATCH',path:'/Users/scim-blocked',query:new URLSearchParams(),headers:bearer,body:{schemas:['urn:ietf:params:scim:api:messages:2.0:PatchOp'],Operations:[{op:'replace',path:'active',value:false}]}});
 assert.equal(completed.status,200);const final=await clearRepo.read();assert.equal(final.members.find(row=>row.id==='scim-blocked')?.active,false);assert.equal(final.tasks.find(row=>row.id==='open-scim')?.ownerId,'scim-blocked');assert.equal(final.provisioning?.deprovisions.at(-1)?.status,'COMPLETED');
});

test('SCIM HTTP routes use bearer authority without browser cookies or CSRF and reject browser-origin use',async()=>{
 const repo=new Repository(new MemoryStore(scimState())),service=new ScimService(repo);
 const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'scim-http-test-secret-longer-than-thirty-two-characters',googleClientId:'test'};
 const handler=createApiHandler(cfg,repo,undefined,undefined,undefined,{}, {scim:service});
 const server=createServer(async(req,res)=>{if(!await handler(req,res)){res.statusCode=404;res.end('{}');}});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 try{
  const call=async(path:string,options:RequestInit={})=>{const response=await fetch(cfg.origin+path,options);return {status:response.status,type:response.headers.get('content-type'),body:await response.json()};};
  assert.equal((await call('/api/scim/v2/Users')).status,401);
  const list=await call('/api/scim/v2/Users',{headers:{Authorization:`Bearer ${TOKEN}`}});assert.equal(list.status,200);assert.match(list.type??'',/^application\/scim\+json/);
  const browser=await call('/api/scim/v2/Users',{method:'POST',headers:{Authorization:`Bearer ${TOKEN}`,Origin:cfg.origin,'Content-Type':'application/scim+json'},body:JSON.stringify(userPayload('browser-user','browser@example.com'))});assert.equal(browser.status,403);
  const created=await call('/api/scim/v2/Users',{method:'POST',headers:{Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/scim+json'},body:JSON.stringify(userPayload('http-user','http@example.com'))});assert.equal(created.status,201);
 }finally{await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});}
});
