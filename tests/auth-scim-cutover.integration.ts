import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {createServer,type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {Pool} from 'pg';
import {issueSession} from '../server/auth.ts';
import {createApiHandler} from '../server/http.ts';
import {loginBucket} from '../server/login-limiter.ts';
import {PostgresStateStore,readPmState,writePmState} from '../server/postgres-state.ts';
import {ScimService,hashScimToken} from '../server/scim.ts';
import {Repository} from '../server/store.ts';
import {PostgresWriteCutover,reserveInternalWrite,type KpiWriteIntent} from '../server/write-cutover.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyProvisioningState} from '../src/domain/provisioning.ts';
import {envelope,fixture,member,NOW,task} from './fixtures.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const scope='test-auth-scim';
const secret='local-only-auth-scim-fixture-session-secret';
const token='initial-local-only-scim-bearer-token';
const rotatedToken='rotated-local-only-scim-bearer-token';
const blockedId='scim_usr_'+hashScimToken('ext-blocked').slice(0,24);
const user=(externalId:string)=>({externalId,userName:`${externalId}@example.com`,displayName:externalId,active:true});
const patch=(op:string,path:string,value:unknown)=>({schemas:['urn:ietf:params:scim:api:messages:2.0:PatchOp'],Operations:[{op,path,value}]});

function gate(){
 let open!:()=>void;
 const waiting=new Promise<void>(resolve=>{open=resolve;});
 return {waiting,open};
}

async function reached(entered:Promise<void>,request:Promise<Response>){
 await Promise.race([entered,request.then(res=>{throw new Error(`Request finished before the fixture pause with status ${res.status}`);})]);
}

async function held(res:Response){
 assert.equal(res.status,503);
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.equal(res.headers.get('set-cookie'),null);
 assert.equal(await res.text(),'');
}

class PausingCutover extends PostgresWriteCutover {
 onReservation?:(intent:KpiWriteIntent)=>Promise<void>;
 override async reserve(intent:KpiWriteIntent){
  const disposition=await super.reserve(intent);
  if(disposition==='reserved')await this.onReservation?.(intent);
  return disposition;
 }
}

test('Auth and SCIM cutover: real startup roles, phase cutoff and quarantined fallback',async()=>{
 const f=await postgresFixture(),roles:string[]=[],pools:Pool[]=[],servers:Server[]=[];
 const verifyEntered=gate(),verification=gate(),scimEntered=gate(),scimContinue=gate();
 const state=materializeCurrent(fixture());
 state.members.find(row=>row.id==='alice')!.googleSub='';
 state.members.push({...member(blockedId),email:'blocked@example.com',googleSub:''});
 state.tasks.push(task('open-scim',blockedId,{status:'IN_PROGRESS'}));
 state.access={...emptyAccessState(),workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 state.provisioning={...emptyProvisioningState(),mode:'SCIM',version:1,updatedAt:NOW,updatedBy:'pm',scimTokenHashes:[hashScimToken(token)],
  users:[{externalId:'ext-blocked',memberId:blockedId,userName:'blocked@example.com',displayName:'Blocked',source:'SCIM',active:true,version:1,createdAt:NOW,updatedAt:NOW}],
  groupMappings:[{id:'map-team-a',externalId:'group-team-a',displayName:'Team A',source:'SCIM',role:'TEAM_MEMBER',teamId:'MASTER_ORDER_ALLOCATION',version:1,createdAt:NOW,updatedAt:NOW}]};

 async function login(capability:'pm_workspace_writer'|'pm_kpi_server'|'pm_cutover_ingress'){
  const name='pm_cutover_auth_'+randomBytes(6).toString('hex'),password=randomBytes(24).toString('hex');
  await f.admin.query(`create role ${name} login password '${password}' nosuperuser nocreatedb nocreaterole inherit nobypassrls`);
  roles.push(name);
  await f.admin.query(`grant ${capability} to ${name}`);
  const address=new URL(f.adminUrl);address.username=name;address.password=password;
  const pool=new Pool({connectionString:address.href,ssl:false,max:2});pools.push(pool);
  return {name,pool};
 }

 async function surface(writer:Pool,ingress:Pool){
  const control=new PausingCutover(ingress,writer,scope);
  const store=new PostgresStateStore('postgresql://fixture:fixture@fixture.supabase.co/postgres',scope,writer,control);
  const repo=new Repository(store),cfg={mode:'google' as const,origin:'http://127.0.0.1',secret,googleClientId:'synthetic'};
  const handle=createApiHandler(cfg,repo,async credential=>{
   const [nonce,id,wait]=credential.split('|');
   if(wait==='paused'){verifyEntered.open();await verification.waiting;}
   return {nonce,sub:'sub-'+id,email:`${id}@gmail.com`,email_verified:true,name:id};
  },undefined,store.loginLimiter,{log:()=>{}},{scim:new ScimService(repo)});
  const server=createServer((req,res)=>{void handle(req,res);});servers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  function request(path:string,method='GET',headers:Record<string,string>={},payload?:unknown){
   return fetch(cfg.origin+path,{method,headers,signal:AbortSignal.timeout(25_000),
    ...(payload===undefined?{}:{body:JSON.stringify(payload)})});
  }
  async function google(id:string,intent='signin',paused=false){
   const challenge=await request('/api/auth/config'),{nonce}=await challenge.json();
   const cookie=challenge.headers.getSetCookie()[0].split(';')[0];
   return request('/api/auth/google','POST',{Cookie:cookie,Origin:cfg.origin,'Content-Type':'application/json','X-Login-Nonce':nonce},
    {credential:[nonce,id,paused?'paused':'verify'].join('|'),intent});
  }
  function scim(path:string,method='GET',payload?:unknown,bearer=token){
   return request('/api/scim/v2'+path,method,{Authorization:'Bearer '+bearer,'Content-Type':'application/scim+json'},payload);
  }
  return {control,store,request,google,scim,origin:cfg.origin};
 }

 const close=()=>f.admin.query('select pm_cutover.close_generation()');
 const open=(deployment:string)=>f.admin.query('select pm_cutover.reopen($1,$2)',[deployment,scope]);
 const admissions=(requestId:string)=>f.admin.query(`select lane,status,request from pm_cutover.admission
  where scope=$1 and split_part(request,'.',1)=$2 order by lane,request`,[scope,requestId]).then(result=>result.rows);

 try{
  console.log('fixture-checkpoint seed');
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'isolated auth and scim')",[scope]);
  const empty={...structuredClone(state),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined,provisioning:undefined};
  await f.admin.query('begin');await writePmState(f.admin,scope,empty,state);await f.admin.query('commit');
  const currentWriter=await login('pm_workspace_writer'),currentIngress=await login('pm_cutover_ingress');
  const fallbackWriter=await login('pm_workspace_writer'),fallbackIngress=await login('pm_cutover_ingress'),fallbackKpi=await login('pm_kpi_server');
  const current=await surface(currentWriter.pool,currentIngress.pool);
  const fallback=await surface(fallbackWriter.pool,fallbackIngress.pool);
  console.log('fixture-checkpoint first-cutoff');
  await close();
  for(const [deployment,writer,ingress,kpi] of [['auth-current',currentWriter.name,currentIngress.name,new URL(f.runtimeUrl).username],
   ['auth-fallback',fallbackWriter.name,fallbackIngress.name,fallbackKpi.name]]){
   for(const [loginName,capability] of [[writer,'workspace'],[ingress,'ingress'],[kpi,'kpi']]){
    await f.admin.query('select pm_cutover.register_writer($1,$2,$3,$4)',[loginName,capability,scope,deployment]);
   }
  }
  await held(await current.google('alice'));
  await held(await current.scim('/Users'));
  for(const lane of ['classic','period','workspace','bau','auth','scim','limiter']){
   await f.admin.query("select pm_cutover.resolve_inherited_hold('*',$1,'synthetic prior cohort was verified')",[lane]);
  }
  // Pin the synthetic clock evidence inside the limiter's guard window, then roll that window forward.
  await f.admin.query("update pm_cutover.cutoff set closed_at=clock_timestamp()+interval '1 minute' where epoch=0");
  await open('auth-current');
  await held(await current.scim('/Users'));
  await f.admin.query("update pm_cutover.cutoff set closed_at=clock_timestamp()-interval '1 minute' where epoch=0");

  console.log('fixture-checkpoint native-rate-limit');
  const bucket=loginBucket(secret,'fixture','bounded',1);
  const useBucket=async(id:string)=>current.store.loginLimiter.consume([bucket],
   await reserveInternalWrite(current.control,secret,'limiter','fixture-count',id));
  if(Number((await f.admin.query("select extract(second from statement_timestamp()) as seconds")).rows[0].seconds)>55){
   await f.admin.query('select pg_sleep(5)');
  }
  await useBucket(randomUUID());
  const limitedId=randomUUID();await assert.rejects(useBucket(limitedId),{code:'RATE_LIMIT'});
  assert.equal((await admissions(limitedId))[0]?.status,'committed');
  await assert.rejects(currentWriter.pool.query('select * from pm_cutover.limiter_buckets'),{code:'42501'});
  await assert.rejects(currentWriter.pool.query("select * from pm_cutover.consume_limiter('foreign-scope',$1::jsonb)",[JSON.stringify([bucket])]),{code:'55000'});
  await assert.rejects(currentWriter.pool.query("insert into pm_workspace.login_buckets values ($1,0,1)",[bucket.key]),{code:'55000'});

  console.log('fixture-checkpoint google-binding-and-signup');
  const google=await current.google('alice');assert.equal(google.status,200);
  assert.ok(google.headers.getSetCookie().some(value=>value.startsWith('pm_session=')));
  assert.deepEqual((await admissions(google.headers.get('x-request-id')!)).map(row=>[row.lane,row.status]),
   [['auth','committed'],['limiter','committed'],['limiter','committed']]);
  assert.equal((await current.google('signup-fixture','signup')).status,202);
  const scopeState=await readPmState(f.admin,scope);
  assert.equal(scopeState.members.find(row=>row.id==='alice')?.googleSub,'sub-alice');
  assert.equal(scopeState.members.find(row=>row.email==='signup-fixture@gmail.com')?.active,false);

  console.log('fixture-checkpoint scim-users-and-groups');
  const alice=await current.scim('/Users','POST',user('scim-first'));
  const bob=await current.scim('/Users','POST',user('scim-second'));
  assert.equal(alice.status,201);assert.equal(bob.status,201);
  const firstId=(await alice.json()).id,secondId=(await bob.json()).id;
  const enteredBoth=gate(),groupWrites=gate();let pendingGroups=0;
  current.control.onReservation=async intent=>{
   if(intent.requestId.endsWith('.patch_group')){if(++pendingGroups===2)enteredBoth.open();await groupWrites.waiting;}
  };
  const groupA=current.scim('/Groups/map-team-a','PATCH',patch('add','members',[{value:firstId}]));
  const groupB=current.scim('/Groups/map-team-a','PATCH',patch('add','members',[{value:secondId}]));
  try{await reached(enteredBoth.waiting,Promise.race([groupA,groupB]));}finally{groupWrites.open();}
  assert.equal((await groupA).status,200);assert.equal((await groupB).status,200);
  current.control.onReservation=undefined;
  assert.deepEqual((await (await current.scim('/Groups/map-team-a')).json()).members.map((row:{value:string})=>row.value).sort(),[firstId,secondId].sort());
  console.log('fixture-checkpoint blocked-deprovision');
  const blocked=await current.scim('/Users/'+blockedId,'PATCH',patch('replace','active',false));
  assert.equal(blocked.status,409);assert.match(blocked.headers.get('content-type')??'',/^application\/scim\+json/);
  assert.deepEqual((await admissions(blocked.headers.get('x-request-id')!)).map(row=>[row.lane,row.status]),[['limiter','committed'],['scim','committed']]);
  const blockedState=await readPmState(f.admin,scope);
  assert.equal(blockedState.members.find(row=>row.id===blockedId)?.active,true);
  assert.equal(blockedState.provisioning?.deprovisions.at(-1)?.status,'BLOCKED');

  console.log('fixture-checkpoint token-revocation');
  const rotationEntered=gate(),rotation=gate();
  current.control.onReservation=async intent=>{
   if(intent.requestId.endsWith('.post_user')){rotationEntered.open();await rotation.waiting;}
  };
  const staleBearer=current.scim('/Users','POST',user('revoked-scim'));
  try{
   await reached(rotationEntered.waiting,staleBearer);
   const session=issueSession(state.members[0],secret);
   const response=await current.request('/api/commands','POST',{Cookie:'pm_session='+session.token,Origin:current.origin,
    'Content-Type':'application/json','X-CSRF-Token':session.claims.csrf,'x-scim-token-secret':rotatedToken},
    envelope({type:'ROTATE_SCIM_TOKEN',version:1,tokenIntentId:'native-token-rotation'},'native-token-rotation'));
   assert.equal(response.status,200);
  }finally{rotation.open();}
  const rejected=await staleBearer;assert.equal(rejected.status,401);
  assert.equal((await admissions(rejected.headers.get('x-request-id')!)).find(row=>row.lane==='scim')?.status,'rejected');
  assert.equal((await readPmState(f.admin,scope)).members.some(row=>row.email==='revoked-scim@example.com'),false);

  console.log('fixture-checkpoint cutoff-and-fallback');
  const suspendedGoogle=current.google('retained-fixture','signup',true);
  await reached(verifyEntered.waiting,suspendedGoogle);
  // Leave a SCIM intent unresolved after the HTTP limiter already committed its sibling phase.
  let unknownId='';
  current.control.onReservation=async intent=>{
   if(intent.requestId.endsWith('.post_user')){unknownId=intent.requestId.split('.')[0];scimEntered.open();await scimContinue.waiting;}
  };
  const suspendedScim=current.scim('/Users','POST',user('held-scim'),rotatedToken);
  await reached(scimEntered.waiting,suspendedScim);
  assert.deepEqual((await admissions(unknownId)).map(row=>[row.lane,row.status]),[['limiter','committed'],['scim','reserved']]);
  await close();
  await held(await current.google('alice'));
  await held(await current.scim('/Users','GET',undefined,rotatedToken));
  await open('auth-fallback');
  verification.open();
  scimContinue.open();
  const retired=await suspendedGoogle;await held(retired);
  assert.deepEqual((await admissions(retired.headers.get('x-request-id')!)).map(row=>[row.lane,row.status]),[['limiter','committed']]);
  await held(await suspendedScim);
  assert.deepEqual((await admissions(unknownId)).map(row=>[row.lane,row.status]),[['limiter','committed'],['scim','quarantined']]);
  await held(await fallback.scim('/Users','POST',user('quarantined-scim'),rotatedToken));
  const fallbackGoogle=await fallback.google('bob');assert.equal(fallbackGoogle.status,200);
  const credentials=await f.admin.query('select actor,request,digest from pm_cutover.admission where scope=$1 and lane in (\'auth\',\'scim\',\'limiter\')',[scope]);
  const ledger=JSON.stringify(credentials.rows);
  for(const raw of [token,rotatedToken,'sub-alice','alice@gmail.com','scim-first@example.com','retained-fixture'])assert.equal(ledger.includes(raw),false);
  assert.ok(credentials.rows.every(row=>/^[a-f0-9]{64}$/.test(row.actor)&&/^[a-f0-9]{64}$/.test(row.digest)));
 }finally{
  verification.open();
  scimContinue.open();
  await Promise.all(servers.map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));
  await Promise.all(pools.map(pool=>pool.end()));
  try{for(const role of roles)await f.admin.query(`drop role ${role}`);}finally{await f.close();}
 }
});
