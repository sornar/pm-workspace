import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createWebhookOutboxDelivery,type WebhookTransport,type WebhookTransportRequest} from '../server/webhook-outbox.ts';
import {encryptIntegrationSecret} from '../server/integration-secrets.ts';
import type {DnsResolver} from '../server/webhook-security.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import type {GuardedOutbox,GuardedOutboxLease,OutboxFinish} from '../server/guarded-outbox.ts';
import {holdCutover,type KpiWriteIntent,type WriteCutover} from '../server/write-cutover.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {fixture} from './fixtures.ts';

const KEY='test-only-integration-encryption-key-longer-than-32-characters';
const NOW='2026-09-19T03:00:00.000Z';
const resolvePublic:DnsResolver=async()=>[{address:'93.184.216.34',family:4}];

function stateWithOutbox(count=1){
 const state=fixture(),automation=emptyAutomationState();state.automation=automation;
 automation.endpoints.push({id:'endpoint_one',name:'Ops',url:'https://hooks.example.com/pm',encryptedSecret:encryptIntegrationSecret('shared-secret',KEY),active:true,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
 for(let index=0;index<count;index++)automation.outbox.push({id:`out_${index}`,endpointId:'endpoint_one',occurrenceId:`occ_${index}`,effectIndex:0,eventType:'pm.automation.matched',payload:{id:`evt_${index}`,type:'pm.automation.matched',summary:`Event ${index}`},status:'PENDING',attempts:0,nextAttemptAt:NOW,leaseToken:null,leaseExpiresAt:null,lastStatus:null,lastErrorCode:null,createdAt:NOW,deliveredAt:null});
 return state;
}

function queuedTransport(queue:Array<number|Error>,seen:Array<{body:string;headers:Record<string,string>;address:string}>):WebhookTransport{
 return async request=>{
  seen.push({body:request.body,headers:request.headers,address:request.address.address});
  const next=queue.shift()??204;if(next instanceof Error)throw next;
  return {status:next,retryAfter:null};
 };
}

type QueuedRequestObservations=Parameters<typeof queuedTransport>[1];

test('due webhook delivery pins a validated public address, signs the exact body, and marks 2xx delivered',async()=>{
 const repo=new Repository(new MemoryStore(stateWithOutbox())),seen:Array<{body:string;headers:Record<string,string>;address:string}>=[];
 const worker=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport:queuedTransport([204],seen)});
 const result=await worker.deliverDue(NOW),row=(await repo.read()).automation!.outbox[0];
 assert.deepEqual(result,{claimed:1,delivered:1,retried:0,dead:0});assert.equal(row.status,'DELIVERED');assert.equal(row.attempts,1);assert.equal(row.deliveredAt,NOW);assert.equal(row.leaseToken,null);
 assert.equal(seen[0].address,'93.184.216.34');assert.equal(seen[0].headers['content-type'],'application/json');assert.equal(seen[0].headers['x-pm-timestamp'],NOW);
 const expected='sha256='+createHmac('sha256','shared-secret').update(`${NOW}.${seen[0].body}`,'utf8').digest('hex');assert.equal(seen[0].headers['x-pm-signature'],expected);
});

test('Guarded outbox holds before starting any lease, DNS lookup, or transport',async()=>{
 const initial=stateWithOutbox();
 const cutover:WriteCutover={
  reserve:async()=>{assert.fail('Outbox must not claim a stub reservation');},
  missingOutcomeHeld:async()=>true,
 };
 class MeasuredStore extends MemoryStore {
  reads=0;
  override async load(){this.reads++;return super.load();}
 }
 let dns=0,sends=0;
 const options={resolver:async()=>{dns++;return resolvePublic('hooks.example.com');},
  transport:async()=>{sends++;return {status:204,retryAfter:null};}};
 const guarded=Object.assign(new MeasuredStore(initial),{cutover});
 const guard=createWebhookOutboxDelivery(new Repository(guarded),KEY,options);
 const compatibility=new MeasuredStore(initial);
 const legacy=createWebhookOutboxDelivery(new Repository(compatibility),KEY,options);
 const parent:KpiWriteIntent={lane:'automation',actorId:'opaque',requestId:'fixture.tick',digest:'e'.repeat(64)};
 const held={code:'WRITE_CUTOVER_HELD',status:503};
 await assert.rejects(()=>guard.deliverDue(NOW),held);
 await assert.rejects(()=>guard.deliverDue(NOW,parent),held);
 await assert.rejects(()=>legacy.deliverDue(NOW,parent),held);
 assert.deepEqual([guarded.reads,compatibility.reads,dns,sends],[0,0,0,0]);
 assert.deepEqual(await guarded.load(),initial);
});

const parent:KpiWriteIntent={lane:'automation',actorId:'opaque',requestId:'fixture.tick',digest:'e'.repeat(64)};

function controlledFixture(count:number){
 const state=stateWithOutbox(count),control:WriteCutover={
  reserve:async()=>assert.fail('Outbox must use its distinct admission adapter'),
  missingOutcomeHeld:async()=>true,
 };
 const repo=new Repository(Object.assign(new MemoryStore(state),{cutover:control}));
 const leases:GuardedOutboxLease[]=state.automation!.outbox.map((row,index)=>({eventId:`evt_${index}`,row,
  endpoint:state.automation!.endpoints[0],leaseToken:`lease_${index}`}));
 return {repo,leases};
}

test('Guarded handoff preserves the signed event body and isolates held and uncertain attempts',async()=>{
 const {repo,leases}=controlledFixture(5),started:string[]=[],sent:string[]=[],finished:Array<[string,string,OutboxFinish]>=[];
 const expectedBodies=new Map(leases.map(lease=>[lease.eventId,JSON.stringify(lease.row.payload)]));
 const guarded:GuardedOutbox={
  lease:async(admission,ttl)=>{assert.equal(admission,parent);assert.equal(ttl,12_000);return leases.shift()??null;},
  async handoff<T>(lease:GuardedOutboxLease,begin:()=>Promise<T>){
   if(lease.eventId==='evt_0')holdCutover();
   started.push(lease.eventId);
   const completion=begin().then<PromiseSettledResult<T>,PromiseSettledResult<T>>(
    value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason}));
   return {dispatchId:`dispatch_${lease.eventId}`,completion};
  },
  finish:async(eventId,permit,outcome)=>{finished.push([eventId,permit,outcome]);return outcome.kind;},
 };
 const worker=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,guarded,batchSize:4,leaseMs:12_000,transport:async request=>{
  const {id}=JSON.parse(request.body) as {id:string};
  assert.ok(started.includes(id));sent.push(id);
  assert.equal(request.body,expectedBodies.get(id));
  assert.equal(request.headers['x-pm-timestamp'],NOW);
  assert.equal(request.headers['x-pm-signature'],'sha256='+createHmac('sha256','shared-secret').update(`${NOW}.${request.body}`).digest('hex'));
  assert.equal(request.address.address,'93.184.216.34');
  if(id==='evt_2')return {status:429,retryAfter:'600'};
  if(id==='evt_3')throw Object.assign(new Error('Synthetic receiver accepted then dropped its response'),{code:'PRIVATE_ENDPOINT_DETAIL'});
  return {status:204,retryAfter:null};
 }});
 await assert.rejects(()=>worker.deliverDue(NOW),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(await worker.deliverDue(NOW,parent),{claimed:4,delivered:1,retried:0,dead:0});
 assert.deepEqual(sent.sort(),['evt_1','evt_2','evt_3']);
 assert.deepEqual(leases.map(lease=>lease.eventId),['evt_4']);
 assert.deepEqual(finished.sort(([a],[b])=>a.localeCompare(b)),[
  ['evt_1','dispatch_evt_1',{kind:'delivered',status:204,code:null,retryAt:null}],
  ['evt_2','dispatch_evt_2',{kind:'unknown',status:429,code:'HTTP_429',retryAt:null}],
  ['evt_3','dispatch_evt_3',{kind:'unknown',status:null,code:'WEBHOOK_TRANSPORT',retryAt:null}],
 ]);
});

test('Guarded pre-send failures use the lease and existing backoff without starting transport',async()=>{
 const {repo,leases}=controlledFixture(3),finished:Array<[string,string,OutboxFinish]>=[];
 leases[0].row.attempts=2;
 leases[1].row.attempts=4;
 leases[2].endpoint=null;
 const guarded:GuardedOutbox={
  lease:async()=>leases.shift()??null,
  handoff:async()=>assert.fail('A preparation failure must prevent handoff'),
  finish:async(eventId,permit,outcome)=>{finished.push([eventId,permit,outcome]);return outcome.kind;},
 };
 const worker=createWebhookOutboxDelivery(repo,KEY,{guarded,resolver:async()=>[],
  transport:async()=>assert.fail('Preparation failure must not send')});
 assert.deepEqual(await worker.deliverDue(NOW,parent),{claimed:3,delivered:0,retried:1,dead:2});
 assert.deepEqual(finished.sort(([a],[b])=>a.localeCompare(b)),[
  ['evt_0','lease_0',{kind:'retry',status:null,code:'WEBHOOK_DNS',retryAt:'2026-09-19T03:30:00.000Z'}],
  ['evt_1','lease_1',{kind:'dead',status:null,code:'WEBHOOK_DNS',retryAt:null}],
  ['evt_2','lease_2',{kind:'dead',status:null,code:'ENDPOINT_UNAVAILABLE',retryAt:null}],
 ]);
});

test('retryable failures follow +1m, +5m, +30m, +2h then dead-letter on attempt five',async()=>{
 const repo=new Repository(new MemoryStore(stateWithOutbox())),seen:Array<{body:string;headers:Record<string,string>;address:string}>=[];
 const worker=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport:queuedTransport([500,429,408,425,503],seen)});
 const times=['2026-09-19T03:00:00.000Z','2026-09-19T03:01:00.000Z','2026-09-19T03:06:00.000Z','2026-09-19T03:36:00.000Z','2026-09-19T05:36:00.000Z'];
 const expectedNext=['2026-09-19T03:01:00.000Z','2026-09-19T03:06:00.000Z','2026-09-19T03:36:00.000Z','2026-09-19T05:36:00.000Z'];
 for(let i=0;i<times.length;i++){
  await worker.deliverDue(times[i]);const row=(await repo.read()).automation!.outbox[0];assert.equal(row.attempts,i+1);
  if(i<4){assert.equal(row.status,'PENDING');assert.equal(row.nextAttemptAt,expectedNext[i]);}else assert.equal(row.status,'DEAD');
 }
 assert.equal(seen.length,5);
});

test('terminal 4xx and redirects dead-letter immediately while network errors remain retryable',async()=>{
 for(const [outcome,expectedCode] of [[400,'HTTP_400'],[302,'WEBHOOK_REDIRECT']] as const){
  const repo=new Repository(new MemoryStore(stateWithOutbox())),seen:QueuedRequestObservations=[];const worker=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport:queuedTransport([outcome],seen)});
  await worker.deliverDue(NOW);const row=(await repo.read()).automation!.outbox[0];assert.equal(row.status,'DEAD');assert.equal(row.lastErrorCode,expectedCode);assert.equal(row.attempts,1);
 }
 const repo=new Repository(new MemoryStore(stateWithOutbox())),seen:QueuedRequestObservations=[];const worker=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport:queuedTransport([new Error('socket failed')],seen)});
 await worker.deliverDue(NOW);const row=(await repo.read()).automation!.outbox[0];assert.equal(row.status,'PENDING');assert.equal(row.attempts,1);assert.equal(row.nextAttemptAt,'2026-09-19T03:01:00.000Z');assert.equal(row.lastErrorCode,'WEBHOOK_TRANSPORT');
});

test('Retry-After can postpone but never shorten a scheduled retry',async()=>{
 const transport:WebhookTransport=async()=>({status:429,retryAfter:'600'}),repo=new Repository(new MemoryStore(stateWithOutbox()));
 await createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport}).deliverDue(NOW);
 assert.equal((await repo.read()).automation!.outbox[0].nextAttemptAt,'2026-09-19T03:10:00.000Z');
});

test('private DNS rebinding is refused before transport and does not block another endpoint delivery',async()=>{
 const state=stateWithOutbox(2);state.automation!.endpoints.push({...state.automation!.endpoints[0],id:'endpoint_private',url:'https://private.example.com/hook'});state.automation!.outbox[0].endpointId='endpoint_private';
 const resolver:DnsResolver=async hostname=>hostname==='private.example.com'?[{address:'10.0.0.1',family:4}]:[{address:'93.184.216.34',family:4}],seen:QueuedRequestObservations=[];
 const repo=new Repository(new MemoryStore(state));const result=await createWebhookOutboxDelivery(repo,KEY,{resolver,transport:queuedTransport([204],seen)}).deliverDue(NOW);const rows=(await repo.read()).automation!.outbox;
 assert.equal(result.claimed,2);assert.equal(result.delivered,1);assert.equal(result.dead,1);assert.equal(rows[0].status,'DEAD');assert.equal(rows[0].lastErrorCode,'WEBHOOK_PRIVATE_ADDRESS');assert.equal(rows[1].status,'DELIVERED');assert.equal(seen.length,1);
});

test('concurrent workers lease one due row once',async()=>{
 const repo=new Repository(new MemoryStore(stateWithOutbox())),seen:WebhookTransportRequest[]=[];const transport:WebhookTransport=async request=>{seen.push(request);await new Promise(resolve=>setTimeout(resolve,20));return {status:204,retryAfter:null};};
 const a=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport}),b=createWebhookOutboxDelivery(repo,KEY,{resolver:resolvePublic,transport});
 const results=await Promise.all([a.deliverDue(NOW),b.deliverDue(NOW)]);assert.equal(results[0].claimed+results[1].claimed,1);assert.equal(seen.length,1);assert.equal((await repo.read()).automation!.outbox[0].status,'DELIVERED');
});
