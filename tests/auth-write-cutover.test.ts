import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {Readable} from 'node:stream';
import test from 'node:test';
import type {Pool} from 'pg';
import {issueChallenge,issueSession,type Identity} from '../server/auth.ts';
import {createApiHandler} from '../server/http.ts';
import {MemoryLoginLimiter,PostgresLoginLimiter,type LoginLimiter} from '../server/login-limiter.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import type {KpiWriteIntent,WriteCutover} from '../server/write-cutover.ts';
import {fixture} from './fixtures.ts';

const origin='https://fixture.example.invalid';
const secret='fixture-auth-cutover-signing-secret';

async function invoke(handler:ReturnType<typeof createApiHandler>,method:string,path:string,headers:Record<string,string>,payload?:unknown){
 const req=Object.assign(Readable.from(payload===undefined?[]:[Buffer.from(JSON.stringify(payload))]),{
  url:path,method,socket:{remoteAddress:'127.0.0.1'},
  headers:{host:new URL(origin).host,origin,'content-type':'application/json',...headers},
 });
 const recorded=new Map<string,string|string[]>(),events=new EventEmitter();
 const res=Object.assign(events,{statusCode:0,writableEnded:false,body:'',
  setHeader:(name:string,value:string|string[])=>recorded.set(name.toLowerCase(),value),
  end(body=''){this.body=body;this.writableEnded=true;events.emit('finish');},
 });
 assert.equal(await handler(req as unknown as IncomingMessage,res as unknown as ServerResponse),true);
 return {status:res.statusCode,body:res.body,cache:recorded.get('cache-control'),cookies:recorded.get('set-cookie')};
}

function authFixture(verify:(raw:string)=>Promise<Identity>){
 const state=fixture(),trail:string[]=[],intents:KpiWriteIntent[]=[];
 let held=false,inWriter=false;
 const control:WriteCutover={
  reserve:async intent=>{assert.equal(inWriter,false);trail.push(`reserve:${intent.lane}`);intents.push(intent);return held?'held':'reserved';},
  missingOutcomeHeld:async()=>held,
 };
 class Writer extends MemoryStore {
  readonly cutover=control;
  async withWriter<T>(work:()=>Promise<T>,intent?:KpiWriteIntent){
   trail.push(`state:${intent?.lane}`);assert.equal(intent?.lane,'auth');inWriter=true;
   try{return await work();}finally{inWriter=false;}
  }
 }
 const store=new Writer(state),limiter:LoginLimiter={consume:async(buckets,intent)=>{
  assert.equal(intent?.lane,'limiter');assert.ok(buckets.every(row=>/^[0-9a-f]{64}$/.test(row.key)));trail.push('limit');
 }};
 const handler=createApiHandler({mode:'google',origin,secret,googleClientId:'fixture-client'},
  new Repository(store),verify,undefined,limiter,{log:()=>{}});
 return {state,store,trail,intents,handler,hold:()=>{held=true;}};
}

test('Google admits separate phases before persisting and keeps session and login-status behavior',async()=>{
 const challenge=issueChallenge(secret),raw='synthetic-google-id-token';
 const app=authFixture(async credential=>{
  assert.equal(credential,raw);app.trail.push('verify');
  return {sub:'sub-pm',email:'pm@gmail.com',email_verified:true,nonce:challenge.nonce};
 });
 const signedIn=await invoke(app.handler,'POST','/api/auth/google',
  {cookie:`pm_challenge=${challenge.token}`,'x-login-nonce':challenge.nonce},{credential:raw});
 assert.equal(signedIn.status,200);
 assert.deepEqual(JSON.parse(signedIn.body),{ok:true});
 assert.ok(Array.isArray(signedIn.cookies)&&signedIn.cookies[0].startsWith('pm_session='));
 assert.match(signedIn.cookies[1],/^pm_challenge=;.*Path=\/api\/auth.*Max-Age=0/);
 assert.deepEqual(app.trail,['reserve:limiter','limit','verify','reserve:limiter','limit','reserve:auth','state:auth']);
 assert.equal(new Set(app.intents.map(intent=>intent.requestId)).size,3);
 for(const value of [raw,challenge.nonce,challenge.token,'127.0.0.1','pm@gmail.com','sub-pm']){
  assert.ok(!JSON.stringify(app.intents).includes(value));
 }
 assert.deepEqual((await app.store.load()).activity.map(row=>[row.action,row.requestId,row.requestHash]),[['LOGIN_SUCCESS','','']]);

 app.trail.length=0;
 const established=issueSession(app.state.members[0],secret),firstLogin=issueSession(app.state.members[1],secret);
 const status=await invoke(app.handler,'GET','/api/auth/status',{cookie:`pm_session=${established.token}`});
 assert.deepEqual(JSON.parse(status.body),{status:'authenticated',csrf:established.claims.csrf,expiresAt:established.claims.exp});
 assert.deepEqual(app.trail,[]);
 const firstStatus=await invoke(app.handler,'GET','/api/auth/status',{cookie:`pm_session=${firstLogin.token}`});
 assert.equal(firstStatus.status,200);
 assert.deepEqual(app.trail,['reserve:auth','state:auth']);
 app.hold();
 assert.equal((await invoke(app.handler,'GET','/api/auth/status',{cookie:`pm_session=${firstLogin.token}`})).status,200);
 assert.deepEqual(app.trail,['reserve:auth','state:auth']);
});

test('Google verification paused at cutoff cannot start the account effect or issue a session',async()=>{
 const challenge=issueChallenge(secret);
 let verifierStarted!:()=>void,release!:()=>void;
 const entered=new Promise<void>(resolve=>{verifierStarted=resolve;});
 const paused=new Promise<void>(resolve=>{release=resolve;});
 const app=authFixture(async()=>{
  verifierStarted();await paused;
  return {sub:'sub-pm',email:'pm@gmail.com',email_verified:true,nonce:challenge.nonce};
 });
 const pending=invoke(app.handler,'POST','/api/auth/google',
  {cookie:`pm_challenge=${challenge.token}`,'x-login-nonce':challenge.nonce},{credential:'synthetic-token'});
 try{
  await Promise.race([entered,pending]);
  assert.deepEqual(app.trail,['reserve:limiter','limit']);
  app.hold();
 }finally{release();}
 assert.deepEqual(await pending,{status:503,body:'',cache:'no-store',cookies:undefined});
 assert.deepEqual(app.trail,['reserve:limiter','limit','reserve:limiter']);
 assert.deepEqual((await app.store.load()).activity,[]);
});

test('Guarded limiter completes the claimed effect before 429 and holds uncertain commits',async()=>{
 const scope='fixture',bucket='a'.repeat(64),trail:string[]=[];
 const intent:KpiWriteIntent={lane:'limiter',actorId:'opaque-actor',requestId:'synthetic-phase-id',digest:'b'.repeat(64)};
 let disconnected=false;
 const writer={
  async query(sql:string,params?:unknown[]){
   if(sql.includes('pm_cutover.claim')){trail.push('claim');assert.deepEqual(params,[scope,intent.lane,intent.actorId,intent.requestId,intent.digest]);}
   else if(sql.includes('pm_cutover.consume_limiter')){
    trail.push('buckets');assert.deepEqual(params,[scope,JSON.stringify([{key:bucket,limit:1}])]);
    return {rows:[{bucket,hits:2}]};
   }else if(sql.includes('pm_cutover.complete_internal'))trail.push('complete');
   else {
    trail.push(sql);
    if(disconnected&&(sql==='commit'||sql==='rollback'))throw Error('synthetic lost reply');
   }
   return {command:sql.toUpperCase(),rows:[]};
  },
  release(discard:boolean){trail.push(discard?'discard':'release');},
 };
 const pool={connect:async()=>writer} as unknown as Pool;
 const cutover:WriteCutover={reserve:async()=> 'reserved',missingOutcomeHeld:async()=>true,reject:async()=>{trail.push('reject');}};
 const limiter=new PostgresLoginLimiter('postgresql://fixture:fixture@db.example.supabase.co:5432/postgres',pool,{scope,control:cutover});
 const buckets=[{key:bucket,limit:1}];
 await assert.rejects(()=>limiter.consume(buckets),{code:'WRITE_CUTOVER_HELD',status:503});
 await assert.rejects(()=>new MemoryLoginLimiter().consume(buckets,intent),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(trail,[]);
 await assert.rejects(()=>limiter.consume(buckets,intent),{code:'RATE_LIMIT',status:429});
 assert.deepEqual(trail,['begin','claim','buckets','complete','commit','release']);
 trail.length=0;disconnected=true;
 await assert.rejects(()=>limiter.consume(buckets,intent),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.deepEqual(trail,['begin','claim','buckets','complete','commit','rollback','discard']);
});
