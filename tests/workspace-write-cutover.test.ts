import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {Readable} from 'node:stream';
import test from 'node:test';
import type {Pool} from 'pg';
import {issueSession} from '../server/auth.ts';
import {createApiHandler} from '../server/http.ts';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import type {CutoverAdmission,KpiWriteIntent,WriteCutover} from '../server/write-cutover.ts';
import {commandHash} from '../src/domain/engine.ts';
import type {Envelope,Member,State} from '../src/domain/model.ts';
import {fail} from '../src/domain/validation.ts';
import {envelope,fixture} from './fixtures.ts';

const origin='https://fixture.example.invalid';
const secret='synthetic-session-key-for-workspace-write-cutover';
const makeHandler=(repository:Repository)=>createApiHandler({mode:'demo',origin,secret,googleClientId:''},
 repository,undefined,undefined,undefined,{log:()=>{}});

async function post(handler:ReturnType<typeof makeHandler>,actor:Member,payload:Envelope){
 const {token,claims}=issueSession(actor,secret);
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]),{url:'/api/commands',method:'POST',headers:{
  host:new URL(origin).host,origin,cookie:`pm_session=${token}`,'x-csrf-token':claims.csrf,'content-type':'application/json',
 }});
 const headers=new Map<string,string>();
 const events=new EventEmitter();
 const res=Object.assign(events,{statusCode:0,writableEnded:false,body:'',
  setHeader:(name:string,value:string)=>headers.set(name.toLowerCase(),value),
  end(body=''){this.body=body;this.writableEnded=true;events.emit('finish');},
 });
 assert.equal(await handler(req as unknown as IncomingMessage,res as unknown as ServerResponse),true);
 return {status:res.statusCode,body:res.body,cache:headers.get('cache-control')};
}

test('Workspace authorizes before reserve, keeps native replay, and passes intent only to effects',async()=>{
 const state=fixture(),actor=state.members[0],trail:Array<[string,KpiWriteIntent]> = [];
 let inWriter=false,decision:CutoverAdmission='held';
 class ControlledStore extends MemoryStore {
  cutover?:WriteCutover;
  async withWriter<T>(work:()=>Promise<T>,intent?:KpiWriteIntent):Promise<T>{
   inWriter=true;
   if(intent)trail.push(['writer',intent]);
   try{return await work();}finally{inWriter=false;}
  }
  async receipt(actorId:string,requestId:string){
   assert.equal(inWriter,true);
   const receipt=(await this.load()).activity.find(row=>row.actorId===actorId&&row.requestId===requestId);
   return receipt?{requestHash:receipt.requestHash,result:receipt.result}:null;
  }
  override async save(before:State,after:State,intent?:KpiWriteIntent){
   if(intent)trail.push(['save',intent]);
   await super.save(before,after);
  }
 }
 const store=new ControlledStore(state),handler=makeHandler(new Repository(store));
 const legacy=envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Legacy saved title'}},'legacy-update');
 const earlier=await post(handler,actor,legacy);
 assert.equal(earlier.status,200);
 const current=envelope({type:'UPDATE_TASK',id:'task1',version:2,patch:{title:'Guarded title'}},'guarded-update');
 store.cutover={
  reserve:async intent=>{assert.equal(inWriter,false);trail.push(['reserve',intent]);return decision;},
  missingOutcomeHeld:async()=>true,
 };
 assert.deepEqual(await post(handler,actor,legacy),earlier);
 assert.equal((await post(handler,{...actor,googleSub:'sub-unrelated'},current)).status,403);
 assert.deepEqual(trail,[]);
 const held={status:503,body:'',cache:'no-store'};
 assert.deepEqual(await post(handler,actor,current),held);
 decision='committed';
 assert.deepEqual(await post(handler,actor,current),held);
 assert.equal((await store.load()).tasks[0].title,'Legacy saved title');
 trail.length=0;
 decision='reserved';
 const saved=await post(handler,actor,current);
 assert.equal(saved.status,200);
 const intent={lane:'workspace',actorId:actor.id,requestId:current.requestId,digest:commandHash(current.command)};
 assert.deepEqual(trail,[['reserve',intent],['writer',intent],['save',intent]]);
 decision='held';
 assert.deepEqual(await post(handler,actor,current),saved);
 assert.equal(trail.length,3);
 assert.equal((await store.load()).activity.length,2);
});

const intent:KpiWriteIntent={lane:'workspace',actorId:'pm',requestId:'fixture-write',digest:'f'.repeat(64)};

test('Workspace records rejection after acknowledged rollback and holds uncertain effects',async()=>{
 const trace:string[]=[];
 let failCommit=false,failRollback=false;
 const client={
  async query(text:string){
   const verb=text.split(' ')[0];trace.push(verb);
   if((verb==='commit'&&failCommit)||(verb==='rollback'&&failRollback))throw Error('synthetic lost database reply');
   return {command:verb.toUpperCase(),rows:[{acquired:true}]};
  },
  release(discard:boolean){trace.push(discard?'discard':'release');},
 };
 const pool={connect:async()=>client,on:()=>{}} as unknown as Pool;
 const store=new PostgresStateStore('postgresql://fixture:fixture@db.example.supabase.co:5432/postgres','fixture',pool,{
  reserve:async()=> 'reserved',missingOutcomeHeld:async()=>true,
  reject:async value=>{assert.deepEqual(value,intent);trace.push('reject');},
 });
 const rejectCommand=async()=>fail('FORBIDDEN','Synthetic invalid action',403);
 await assert.rejects(()=>store.withWriter(rejectCommand,intent),{code:'FORBIDDEN',status:403});
 assert.deepEqual(trace.slice(-3),['rollback','release','reject']);
 trace.length=0;failCommit=true;
 await assert.rejects(()=>store.withWriter(async()=>null,intent),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(trace.slice(-3),['commit','rollback','release']);
 assert.ok(!trace.includes('reject'));
 trace.length=0;failRollback=true;
 await assert.rejects(()=>store.withWriter(rejectCommand,intent),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(trace.slice(-2),['rollback','discard']);
 assert.ok(!trace.includes('reject'));
});
