import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {BauService,MemoryBauStore,type BauStore} from '../server/bau-service.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {fixture,NOW} from './fixtures.ts';
import {parseBauEnvelope} from '../src/domain/bau-envelope.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';

const root='/api/recurring-bau',team='MASTER_ORDER_ALLOCATION';
const day=(offset=0)=>new Date(Date.now()+7*3600000+offset*86400000).toISOString().slice(0,10);
const definition=()=>({id:'http-maintenance',teamId:team,ownerId:'alice',
 task:{title:'HTTP recurring maintenance',description:'Synthetic test only',workstream:'MASTER_DATA',
  projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
 rule:{kind:'DAILY',anchor:day(-1),interval:1},dueRule:{kind:'CALENDAR_DAYS',offset:14}});
async function harness(){
 const state=fixture();state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.access.teamMemberships=['pm','alice','bob'].map(id=>({id:'team-'+id,memberId:id,
  teamId:id==='bob'?'DEMAND_SUPPLY':team,role:id==='pm'?'TEAM_PM' as const:'TEAM_MEMBER' as const,
  active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL' as const}));
 const memory=new MemoryBauStore(state,'http-security');
 let unavailable=false,loseCommit=false;
 const store:BauStore={scope:memory.scope,
  read:work=>{if(unavailable)throw Error('PRIVATE_BACKEND_CONNECTION');return memory.read(work);},
  transact:async work=>{
   if(unavailable)throw Error('PRIVATE_BACKEND_CONNECTION');
   const result=await memory.transact(work);
   if(loseCommit){loseCommit=false;throw Error('PRIVATE_POST_COMMIT_TRANSPORT');}
   return result;
  },
 };
 const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'http-bau-signing-test-secret-longer-than-32',googleClientId:''};
 const service=new BauService(store,cfg.secret),repository=new Repository(new MemoryStore(state));
 const handler=createApiHandler(cfg,repository,undefined,undefined,undefined,{log:()=>{}},{recurringBau:service});
 const server=createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const sessions=Object.fromEntries(state.members.map(actor=>[actor.id,issueSession(actor,cfg.secret)]));
 const request=(path=root,actor='alice',payload?:unknown,headers:Record<string,string>={})=>{
  const session=sessions[actor];
  return fetch(cfg.origin+path,{method:payload===undefined?'GET':'POST',headers:{Origin:cfg.origin,
   'Content-Type':'application/json',...(session?{Cookie:'pm_session='+session.token,'X-CSRF-Token':session.claims.csrf}:{}),...headers},
   ...(payload===undefined?{}:{body:JSON.stringify(payload)})});
 };
 const command=(command:Record<string,unknown>,requestId:string,actor='pm',headers:Record<string,string>={})=>request(root+'/commands',actor,{requestId,command},headers);
 async function activate(){
  const saved=await command({type:'SAVE_BAU_SCHEDULE',definition:definition()},'http-create-001');
  assert.equal(saved.status,200,await saved.text());
  const active=await command({type:'SET_BAU_SCHEDULE_STATE',scheduleId:'http-maintenance',version:1,status:'ACTIVE'},'http-activate-001');
  assert.equal(active.status,200,await active.text());
 }
 const previewPath=()=>root+'/http-maintenance/preview?'+new URLSearchParams({start:day(-1),endExclusive:day(4)});
 return {memory,service,request,command,activate,previewPath,
  loseNextCommit:()=>{loseCommit=true;},unavailable:()=>{unavailable=true;},
  close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}

test('BAU bound outcome HTTP rechecks current authority and binds the complete command',async()=>{
 const h=await harness();try{
  await h.activate();const preview=await (await h.request(h.previewPath())).json();
  const input={requestId:'http-bound-confirm-001',command:{type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'http-maintenance',expectedVersion:2,
   previewToken:preview.token,selected:[day(-1)]}};
  const sent=await h.request(root+'/commands','alice',input);assert.equal(sent.status,200);const result=await sent.json();
  const endpoint=root+'/outcome/check';
  assert.equal((await h.request(endpoint,'alice')).status,405);
  assert.equal((await h.request(endpoint,'alice',input,{'X-CSRF-Token':''})).status,403);
  const response=await h.request(endpoint,'alice',input);assert.equal(response.status,200);
  const outcome=await response.json();
  assert.deepEqual(outcome,{status:'completed',requestId:input.requestId,bindingVersion:1,
   commandHash:await envelopeDigest('bau',parseBauEnvelope(input)),result,actorId:'alice',workspaceId:'demo'});
  assert.doesNotMatch(JSON.stringify(outcome),new RegExp(preview.token));
  assert.equal((await h.request(endpoint,'bob',input)).status,403);
  assert.equal((await h.request(endpoint,'alice',{...input,command:{...input.command,selected:[day(0)]}})).status,409);
  h.memory.mutateState(current=>{current.access!.teamMemberships.find(row=>row.memberId==='alice')!.active=false;});
  assert.equal((await h.request(endpoint,'alice',input)).status,403);
 }finally{await h.close();}
});

test('BAU bound HTTP conflict stays recoverable without leaking snapshots',async()=>{
 const h=await harness();try{
  await h.activate();
  const input={requestId:'http-bound-conflict-001',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'http-maintenance',version:3,status:'PAUSED'}};
  const sent=await h.request(root+'/commands','pm',input);assert.equal(sent.status,409);
  const response=await h.request(root+'/outcome/check','pm',input);assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{status:'rejected',requestId:input.requestId,bindingVersion:1,
   commandHash:await envelopeDigest('bau',parseBauEnvelope(input)),error:{code:'CONFLICT',status:409},actorId:'pm',workspaceId:'demo'});
 }finally{await h.close();}
});

test('BA1 HTTP authenticates, applies CSRF and current Team scope without creating Tasks on reads',async()=>{
 const h=await harness();try{
  assert.equal((await h.request(root,'anonymous')).status,401);
  const create={type:'SAVE_BAU_SCHEDULE',definition:definition()};
  assert.equal((await h.command(create,'http-no-csrf-001','pm',{'X-CSRF-Token':''})).status,403);
  assert.equal((await h.command(create,'http-bad-origin-001','pm',{Origin:'https://evil.invalid'})).status,403);
  assert.equal((await h.command(create,'http-cross-site-001','pm',{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await h.command(create,'http-member-write-001','alice')).status,403);
  await h.activate();
  const before=h.memory.snapshot().tasks.length,response=await h.request();
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal((await response.json()).items.length,1);
  const hidden=await h.request(root,'bob');assert.deepEqual((await hidden.json()).items,[]);
  assert.equal((await h.request(h.previewPath(),'bob')).status,403);
  assert.equal((await h.request(h.previewPath())).status,200);
  assert.equal(h.memory.snapshot().tasks.length,before);
  assert.equal(h.memory.occurrences().length,0);
 }finally{await h.close();}
});

test('BA1 HTTP Confirm uses its real command envelope and replay/receipt preserve one Task',async()=>{
 const h=await harness();try{
  await h.activate();const before=h.memory.snapshot().tasks.length;
  const preview=await (await h.request(h.previewPath())).json();
  const confirm={type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'http-maintenance',expectedVersion:2,
   previewToken:preview.token,selected:[day(-1)]};
  const first=await h.command(confirm,'http-confirm-001','alice');
  const result=await first.json();assert.equal(first.status,200,JSON.stringify(result));
  assert.equal(result.length,1);assert.equal(h.memory.snapshot().tasks.length,before+1);
  const replay=await h.command(confirm,'http-confirm-001','alice');
  assert.equal(replay.status,200);assert.deepEqual(await replay.json(),result);
  const duplicate=await h.command(confirm,'http-confirm-002','alice');
  assert.equal(duplicate.status,200);assert.deepEqual(await duplicate.json(),result);
  assert.equal((await h.request(root+'/outcome/http-confirm-001')).status,503,'A bound receipt cannot be downgraded to an unbound result');
  const receipt=await h.request(root+'/outcome/check','alice',{requestId:'http-confirm-001',command:confirm});
  assert.equal(receipt.status,200);assert.deepEqual((await receipt.json()).result,result);
  assert.equal(h.memory.occurrences().length,1);
  const future=await h.command({...confirm,selected:[day(2)]},'http-future-001','alice');
  assert.equal(future.status,409);assert.equal(h.memory.snapshot().tasks.length,before+1);
  h.memory.mutateState(state=>{state.access!.teamMemberships.find(row=>row.memberId==='alice')!.active=false;});
  assert.equal((await h.request(root+'/outcome/http-confirm-001')).status,403);
  assert.equal((await h.command(confirm,'http-confirm-001','alice')).status,403);
 }finally{await h.close();}
});

test('BA1 HTTP post-commit failure is unknown, sanitized and recoverable with the same request ID',async()=>{
 const h=await harness();try{
  h.loseNextCommit();
  const response=await h.command({type:'SAVE_BAU_SCHEDULE',definition:definition()},'http-lost-create-001');
  const body=await response.json();assert.equal(response.status,503,JSON.stringify(body));
  assert.equal(body.error.outcome,'unknown');assert.equal(body.error.code,'DEPENDENCY_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(body),/PRIVATE_|CONNECTION|TRANSPORT/);
  assert.equal((await h.request(root+'/outcome/http-lost-create-001','pm')).status,503);
  const receipt=await h.request(root+'/outcome/check','pm',{requestId:'http-lost-create-001',command:{type:'SAVE_BAU_SCHEDULE',definition:definition()}});
  assert.equal(receipt.status,200);assert.equal((await receipt.json()).result.id,'http-maintenance');
  const replay=await h.command({type:'SAVE_BAU_SCHEDULE',definition:definition()},'http-lost-create-001');
  assert.equal(replay.status,200);
  assert.equal((await h.service.list('pm')).items.length,1);
  h.unavailable();const read=await h.request();
  assert.equal(read.status,503);const unavailable=await read.json();
  assert.equal(unavailable.error.outcome,undefined);assert.doesNotMatch(JSON.stringify(unavailable),/PRIVATE_/);
 }finally{await h.close();}
});

test('BA1 HTTP rejects unknown command fields before writes',async()=>{
 const h=await harness();try{
  const command={type:'SAVE_BAU_SCHEDULE',definition:definition()};
  const unknown=await h.command({...command,unexpected:true},'http-extra-field-001');
  assert.equal(unknown.status,400,await unknown.text());
  assert.equal((await h.service.list('pm')).items.length,0);
 }finally{await h.close();}
});

test('BA1 HTTP rejects unknown envelope fields before writes',async()=>{
 const h=await harness();try{
  const command={type:'SAVE_BAU_SCHEDULE',definition:definition()};
  assert.equal((await h.request(root+'/commands','pm',{requestId:'http-extra-envelope-001',command,unexpected:true})).status,400);
  assert.equal((await h.service.list('pm')).items.length,0);
 }finally{await h.close();}
});

test('BA1 HTTP rejects malformed escaped receipt IDs with a validation response',async()=>{
 const h=await harness();try{
  assert.equal((await h.request(root+'/outcome/%E0%A4%A')).status,400);
  assert.equal((await h.request(root+'/outcome/valid-id/extra')).status,400);
 }finally{await h.close();}
});

test('BA1 HTTP does not coerce stale-version or reason field types',async()=>{
 const h=await harness();try{
  await h.activate();
  const state=await h.command({type:'SET_BAU_SCHEDULE_STATE',scheduleId:'http-maintenance',version:'2',status:'PAUSED'},'http-string-version-001');
  assert.equal(state.status,400,await state.text());
  const skip=await h.command({type:'SKIP_BAU_OCCURRENCE',scheduleId:'http-maintenance',version:2,originalRecurrenceId:day(-1),reason:{unexpected:true}},'http-object-reason-001');
  assert.equal(skip.status,400,await skip.text());
  assert.equal((await h.service.list('pm')).items[0].version,2);
 }finally{await h.close();}
});
