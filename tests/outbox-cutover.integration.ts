import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createServer,request as httpRequest} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Pool} from 'pg';
import {createAutomationRuntime} from '../server/automation-runtime.ts';
import {PostgresGuardedOutbox} from '../server/guarded-outbox.ts';
import {encryptIntegrationSecret,signWebhook} from '../server/integration-secrets.ts';
import {PostgresStateStore,readPmState,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {createWebhookOutboxDelivery,type WebhookTransport} from '../server/webhook-outbox.ts';
import {PostgresWriteCutover,type KpiWriteIntent} from '../server/write-cutover.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {parseEnvelope} from '../src/domain/validation.ts';
import {fixture,NOW,task,envelope} from './fixtures.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const scope='test-outbox-cutover';
const sessionSecret='local-only-outbox-owner-session-secret';
const encryptionKey='local-only-outbox-encryption-key-at-least-32-characters';
const receiverSecret='synthetic-receiver-signature-key';
const endpointHost='outbox-fixture.example.invalid';
const dueDate='2000-01-01';
const leaseMs=10_000;

function gate(){
 let open!:()=>void;
 const waiting=new Promise<void>(resolve=>{open=resolve;});
 return {open,waiting};
}

async function reached<T>(pause:Promise<void>,job:Promise<T>){
 await Promise.race([pause,job.then(()=>{throw new Error('Job completed before reaching the fixture pause.');})]);
}

test('Webhook outbox cutover fences pre-send and preserves unknown receiver outcomes',{timeout:70_000},async()=>{
 const db=await postgresFixture(),loginNames:string[]=[],pools:Pool[]=[];
 const beforeSend=gate(),resumeSend=gate(),receiverArrived=gate(),dropAcknowledgement=gate();
 const arrivals:{id:string;subject:string}[]=[],transportStarts:string[]=[];
 const jobs:Promise<unknown>[]=[];
 const transportFinished=new Set<string>();
 let dropSubject:string|undefined;
 const receiver=createServer((req,res)=>{
  const chunks:Buffer[]=[];
  req.on('data',(chunk:Buffer)=>chunks.push(chunk));
  req.on('end',()=>{
   try{
    const body=Buffer.concat(chunks).toString('utf8');
    const sent=JSON.parse(body) as {id:string;subject:{key:string}};
    const timestamp=req.headers['x-pm-timestamp'];
    assert.equal(req.method,'POST');assert.equal(req.url,'/receiver');
    assert.equal(typeof timestamp,'string');
    assert.equal(req.headers['x-pm-signature'],signWebhook(body,receiverSecret,String(timestamp)));
    assert.match(sent.id,/^evt_/);
    arrivals.push({id:sent.id,subject:sent.subject.key});
    if(sent.subject.key===dropSubject){
     receiverArrived.open();
     void dropAcknowledgement.waiting.then(()=>req.socket.destroy());
     return;
    }
    res.writeHead(204).end();
   }catch{res.writeHead(400).end();}
  });
 });
 const transport:WebhookTransport=({url,body,headers,timeoutMs})=>{
  assert.equal(url.hostname,endpointHost);
  const {id}=JSON.parse(body) as {id:string};transportStarts.push(id);
  return new Promise<{status:number;retryAfter:null}>((resolve,reject)=>{
   const req=httpRequest({hostname:'127.0.0.1',port:(receiver.address() as AddressInfo).port,path:'/receiver',method:'POST',
    agent:false,headers:{...headers,'content-length':String(Buffer.byteLength(body))}},res=>{
    res.resume();res.on('end',()=>resolve({status:res.statusCode!,retryAfter:null}));
    res.on('error',reject);
   });
   req.on('error',reject);
   req.setTimeout(timeoutMs,()=>req.destroy(new Error('Synthetic receiver timed out.')));
   req.end(body);
  }).finally(()=>{transportFinished.add(id);});
 };

 async function login(role:'pm_workspace_writer'|'pm_kpi_server'|'pm_cutover_ingress'){
  const name='pm_outbox_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('hex');
  await db.admin.query(`create role ${name} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls`);
  loginNames.push(name);
  await db.admin.query(`grant ${role} to ${name}`);
  const address=new URL(db.adminUrl);address.username=name;address.password=password;
  const pool=new Pool({connectionString:address.href,ssl:false,max:2});pools.push(pool);
  return {name,pool};
 }

 async function deployment(name:string,pauseDns=false){
  const writer=await login('pm_workspace_writer'),kpi=await login('pm_kpi_server'),ingress=await login('pm_cutover_ingress');
  for(const [kind,loginName] of [['workspace',writer.name],['kpi',kpi.name],['ingress',ingress.name]]){
   await db.admin.query('select pm_cutover.register_writer($1,$2,$3,$4)',[loginName,kind,scope,name]);
  }
  const control=new PostgresWriteCutover(ingress.pool,writer.pool,scope);
  const repo=new Repository(new PostgresStateStore('postgresql://fixture:fixture@fixture.supabase.co/postgres',scope,writer.pool,control));
  const guarded=new PostgresGuardedOutbox(writer.pool,scope);
  const finish=guarded.finish.bind(guarded);
  const finishes:{args:Parameters<typeof finish>;result:Awaited<ReturnType<typeof finish>>}[]=[];
  guarded.finish=async(...args)=>{const result=await finish(...args);finishes.push({args,result});return result;};
  const delivery=createWebhookOutboxDelivery(repo,encryptionKey,{guarded,leaseMs,
   resolver:async hostname=>{
    assert.equal(hostname,endpointHost);
    if(pauseDns){beforeSend.open();await resumeSend.waiting;}
    return [{address:'93.184.216.34',family:4}];
   },transport,
  });
  const parents=new Map<string,KpiWriteIntent>();
  const runtime=createAutomationRuntime(repo,scope,{deliverDue(now,parent){
   assert.ok(parent);parents.set(parent.requestId,parent);
   return delivery.deliverDue(now,parent);
  }});
  const tick=(requestId:string,now=new Date().toISOString())=>runtime.tick(now,{secret:sessionSecret,requestId});
  const addEvent=async(title:string)=>{
   const command=parseEnvelope(envelope({type:'CREATE_TASK',fields:{title,workstream:'MASTER_DATA',workType:'BAU',estimatedHours:2,dueDate}}));
   const intent:KpiWriteIntent={lane:'workspace',actorId:'pm',requestId:command.requestId,digest:commandHash(command.command)};
   assert.equal(await control.reserve(intent),'reserved');
   const result=await repo.transact(state=>applyCommand(state,'pm',command),intent);
   return 'task:'+result.id;
  };
  return {delivery,parents,tick,addEvent,finish,finishes,writer:writer.pool};
 }

 const read=async()=>(await readPmState(db.admin,scope)).automation!;
 const ledger=async(eventId:unknown)=>{
  const result=await db.admin.query<{phase:string;lease_expires_at:Date|null;dispatch_uuid:string|null}>(
   'select phase,lease_expires_at,dispatch_uuid from pm_cutover.outbox_event where scope=$1 and event_id=$2',[scope,eventId]);
  assert.equal(result.rowCount,1);
  return result.rows[0];
 };
 const cutoff=()=>db.admin.query('select pm_cutover.close_generation()');
 const open=(name:string)=>db.admin.query('select pm_cutover.reopen($1,$2)',[name,scope]);

 try{
  await new Promise<void>((resolve,reject)=>{receiver.once('error',reject);receiver.listen(0,'127.0.0.1',resolve);});
  await db.admin.query("set statement_timeout='3s'");
  const initial=fixture();
  initial.tasks=[task('before-cutoff','alice',{title:'Pre-send fixture event',dueDate})];
  initial.access={...emptyAccessState(),workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  initial.automation=emptyAutomationState();
  initial.automation.endpoints.push({id:'outbox-fixture-endpoint',name:'Synthetic loopback',url:`https://${endpointHost}/receiver`,
   encryptedSecret:encryptIntegrationSecret(receiverSecret,encryptionKey),active:true,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
  initial.automation.rules.push({id:'outbox-fixture-rule',teamId:null,name:'Overdue fixture',enabled:true,condition:{type:'TASK_OVERDUE_FOR',days:1},
   effects:[{type:'WEBHOOK',endpointId:'outbox-fixture-endpoint'}],version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
  const seed=materializeCurrent(initial),empty={...structuredClone(seed),members:[],tasks:[],projects:[],links:[],updates:[],activity:[],current:[],access:undefined,automation:undefined};
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'isolated webhook fixture')",[scope]);
  await db.admin.query('begin');await writePmState(db.admin,scope,empty,seed);await db.admin.query('commit');
  await cutoff();
  const entry=await deployment('synthetic-outbox-entry',true),second=await deployment('synthetic-outbox-second'),fallback=await deployment('synthetic-outbox-fallback');
  for(const lane of ['classic','period','workspace','bau','auth','scim','limiter','google_groups','automation']){
   await db.admin.query("select pm_cutover.resolve_inherited_hold('*',$1,'local fixture verified no retained writer')",[lane]);
  }
  await open('synthetic-outbox-entry');

  const firstId=randomUUID(),first=entry.tick(firstId);jobs.push(first);
  await reached(beforeSend.waiting,first);
  const before=await read(),parent=entry.parents.get(firstId+'.tick');
  assert.ok(parent);
  assert.deepEqual(before.runs.map(row=>[row.id,row.status]),[['run_'+firstId,'COMPLETED']]);
  assert.equal(before.outbox.length,1);assert.equal(before.outbox[0].attempts,0);
  const firstEvent=before.outbox[0].payload.id;
  assert.equal((await ledger(firstEvent)).phase,'leased');
  assert.equal((await db.admin.query("select status from pm_cutover.admission where scope=$1 and lane='automation' and request=$2",[scope,parent.requestId])).rows[0]?.status,'committed');
  await cutoff();await open('synthetic-outbox-second');
  resumeSend.open();
  assert.equal((await first).id,'run_'+firstId);
  assert.equal(transportStarts.length,0);assert.equal(arrivals.length,0);
  assert.deepEqual((await read()).runs,before.runs);
  assert.equal((await ledger(firstEvent)).phase,'ready');

  dropSubject=await second.addEvent('Receiver accepted but did not acknowledge');
  const droppedId=randomUUID(),dropped=second.tick(droppedId);jobs.push(dropped);
  await reached(receiverArrived.waiting,dropped);
  const atReceiver=arrivals.find(row=>row.subject===dropSubject)!;
  const waiting=(await read()).outbox.find(row=>row.payload.id===atReceiver.id);
  assert.ok(waiting);assert.equal(waiting.status,'PENDING');
  const inflight=await ledger(atReceiver.id);
  assert.ok(['armed','started'].includes(inflight.phase));
  assert.ok(inflight.lease_expires_at);assert.ok(inflight.dispatch_uuid);
  // An exclusive cutoff lock can be acquired while the receiver still withholds its reply.
  await db.admin.query('begin');
  try{await db.admin.query('select 1 from pm_cutover.state where singleton for update');}
  finally{await db.admin.query('rollback');}
  assert.equal((await db.admin.query("select pg_try_advisory_xact_lock(hashtextextended('pm_cutover:outbox_egress',0)) as clear")).rows[0].clear,true);
  const independent=await second.addEvent('Independent event for the fallback sweep');
  assert.equal(transportFinished.has(atReceiver.id),false);
  dropAcknowledgement.open();
  assert.equal((await dropped).id,'run_'+droppedId);
  const unknownParent=second.parents.get(droppedId+'.tick');assert.ok(unknownParent);
  const afterDrop=(await read()).outbox.find(row=>row.id===waiting.id);
  assert.ok(afterDrop);assert.equal(afterDrop.status,'PENDING');assert.equal(afterDrop.deliveredAt,null);
  assert.equal((await ledger(atReceiver.id)).phase,'unknown');
  assert.equal(second.finishes.find(row=>row.args[0]===atReceiver.id)?.result,'unknown');
  await assert.rejects(second.writer.query('select 1 from pm_cutover.outbox_event where scope=$1',[scope]),{code:'42501'});
  const protectedRow=(await db.admin.query('select to_jsonb(e) as metadata from pm_cutover.outbox_event as e where scope=$1 and event_id=$2',[scope,atReceiver.id])).rows[0].metadata;
  assert.equal(Object.hasOwn(protectedRow,'payload'),false);
  assert.match(protectedRow.payload_digest,/^\\x[0-9a-f]{64}$/);
  for(const value of [endpointHost,receiverSecret,dropSubject])assert.equal(JSON.stringify(protectedRow).includes(value),false);
  await cutoff();await open('synthetic-outbox-fallback');

  const waitMs=Math.max(0,inflight.lease_expires_at.getTime()-Date.now())+25;
  assert.ok(waitMs<=leaseMs+1000,'The fixture waits for its bounded original lease');
  await delay(waitMs);
  assert.equal((await db.admin.query('select clock_timestamp() > $1::timestamptz as expired',[inflight.lease_expires_at])).rows[0].expired,true);
  const afterLease=new Date().toISOString();
  const fallbackId=randomUUID();await fallback.tick(fallbackId,afterLease);
  const freshParent=fallback.parents.get(fallbackId+'.tick');assert.ok(freshParent);
  await fallback.delivery.deliverDue(afterLease,freshParent);
  assert.equal(arrivals.filter(row=>row.id===atReceiver.id).length,1);
  assert.equal(transportStarts.filter(id=>id===atReceiver.id).length,1);
  const independentArrival=arrivals.filter(row=>row.subject===independent);
  assert.equal(independentArrival.length,1);
  const final=await read();
  assert.equal(final.outbox.find(row=>row.payload.id===independentArrival[0].id)?.status,'DELIVERED');
  assert.equal(final.outbox.find(row=>row.id===waiting.id)?.status,'PENDING');
  assert.equal((await ledger(atReceiver.id)).phase,'unknown');
  assert.equal((await ledger(independentArrival[0].id)).phase,'delivered');
  assert.equal(final.runs.find(row=>row.id==='run_'+droppedId)?.status,'COMPLETED');
  for(const worker of [second,fallback]){
   await assert.rejects(worker.delivery.deliverDue(afterLease,unknownParent),{code:'WRITE_CUTOVER_HELD'});
   await assert.rejects(worker.finish(atReceiver.id,inflight.dispatch_uuid,{kind:'delivered',status:204,code:null,retryAt:null}),{code:'WRITE_CUTOVER_HELD'});
  }
  const savedFinish=fallback.finishes.find(row=>row.args[0]===independentArrival[0].id&&row.result==='delivered');assert.ok(savedFinish);
  const replaySnapshot=await read(),receiverCount=arrivals.length;
  assert.deepEqual(await fallback.finish(...savedFinish.args),savedFinish.result);
  assert.deepEqual(await fallback.finish(...savedFinish.args),savedFinish.result);
  assert.deepEqual(await read(),replaySnapshot);
  assert.equal((await db.admin.query('select count(*)::int as count from pm_cutover.outbox_receipt where permit_uuid=$1',[savedFinish.args[1]])).rows[0].count,1);
  assert.equal(arrivals.length,receiverCount);
  assert.equal(arrivals.filter(row=>row.id===atReceiver.id).length,1);
 }finally{
  resumeSend.open();dropAcknowledgement.open();
  receiver.closeAllConnections();await new Promise<void>(resolve=>receiver.close(()=>resolve()));
  await Promise.allSettled(jobs);
  await Promise.all(pools.map(pool=>pool.end()));
  try{for(const name of loginNames)await db.admin.query(`drop role ${name}`);}finally{await db.close();}
 }
});
