import test from 'node:test';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyFteState,type State,type Command} from '../src/domain/model.ts';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession,unseal,SESSION_SECONDS,type Identity,type SessionClaims,type ChallengeClaims} from '../server/auth.ts';
import {PostgresKpiStore} from '../server/kpi-store.ts';

// Local diagnostic only. All identities, credentials and data are synthetic.
const scope='synthetic-unapproved-http';
const save:Command={type:'SAVE_VIEW',documentVersion:0,name:'Synthetic view',surface:'tasks',params:{queue:'overdue'}};
const saveHash='16013d8d7f8923dace0685a98b2b791c152ed22543501d02360fec2992cf644c';
class CheckFailure extends Error {}
function check(value:unknown,label:string):asserts value {if(!value)throw new CheckFailure(label);}
function field(value:unknown,key:string):unknown {
 return value!==null&&typeof value==='object'&&!Array.isArray(value)?(value as Record<string,unknown>)[key]:undefined;
}
// Extract only complete, validated synthetic names; never return an error message.
function resourceNames(error:unknown):string {
 const pending:unknown[]=[error],seen=new Set<unknown>(),names=new Set<string>();
 while(pending.length&&seen.size<32&&names.size<8){
  const item=pending.shift();
  if(!(item instanceof Error)||seen.has(item))continue;
  seen.add(item);
  const text=item.message.slice(0,4096);
  for(const match of text.matchAll(/(?<![A-Za-z0-9_])(?:pm_workspace_test|pm_test)_[0-9a-f]{12}(?![A-Za-z0-9_])/g)){
   names.add(match[0]);if(names.size===8)break;
  }
  if(item instanceof AggregateError)pending.push(...item.errors.slice(0,32));
  if(item.cause!==undefined)pending.push(item.cause);
 }
 return names.size?' [synthetic resources: '+[...names].sort().join(', ')+']':'';
}

interface Session {token:string;claims:SessionClaims}
interface Reply {status:number;body:unknown;cookies:string[];headers:Headers}

test('pending and rejected original sessions: HTTP and PostgreSQL diagnostic',{timeout:180000},async()=>{
 let db:Awaited<ReturnType<typeof postgresFixture>>|undefined;
 let server:ReturnType<typeof createServer>|undefined;
 let listening=false;
 let failure='';
 const secondaryFailures:string[]=[];
 try{
  // This explicit assertion is not proof that the cluster is isolated.
  check(process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER==='fixture-cleanup-runner-v1','owned disposable cluster marker required');
  db=await postgresFixture();
  const role=new URL(db.runtimeUrl).username;
  check(/^pm_test_[a-f0-9]{12}$/.test(role),'fixture role');
  await db.admin.query(`grant pm_workspace_writer to ${role}`);
  await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic-unapproved-http')",[scope]);
  const state=materializeCurrent(fixture());
  state.members.forEach(m=>{m.name=m.id+' [SIMULATED]';m.email=m.id+'@example.invalid';m.googleSub='synthetic-sub-'+m.id;});
  state.tasks=[];state.links=[];state.updates=[];
  state.access={workspaceRoles:[{id:'admin-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
   teamMemberships:[
    {id:'alice-team',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
    {id:'pm-team',memberId:'pm',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}
   ],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
  const empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
  await db.admin.query('begin');
  try{await writePmState(db.admin,scope,empty,state);await db.admin.query('commit');}
  catch(e){
   try{await db.admin.query('rollback');}catch(rollbackError){secondaryFailures.push('setup rollback failed'+resourceNames(rollbackError));}
   throw e;
  }
  await db.admin.query('insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::json,$14,$15,$16::json)',
   [101,'Synthetic visible KPI','alice','MASTER&ORDER ALLOCATION','MASTER_ORDER_ALLOCATION','',10,7,'%', '2026-01-01','2026-12-31','','{}',1,3,'{}']);
  const repository=new Repository(Object.assign(Object.create(PostgresStateStore.prototype),{scope,pool:db.pool,active:null}) as PostgresStateStore);
  const cfg={mode:'google' as const,origin:'http://127.0.0.1',secret:'synthetic-unapproved-http-secret-longer-than-32-bytes',googleClientId:'synthetic',workspaceId:scope};
  const kpis=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres',scope,db.pool);
  const identities=new Map<string,Identity>();
  let verifierCalls=0;
  const handler=createApiHandler(cfg,repository,async credential=>{
   verifierCalls++;
   const identity=identities.get(credential);
   check(identity,'unexpected verifier credential');
   return identity;
  },kpis,undefined,{log:()=>{}});
  server=createServer((req,res)=>{void handler(req,res);});
  await new Promise<void>((resolve,reject)=>{server!.once('error',reject);server!.listen(0,'127.0.0.1',()=>{listening=true;resolve();});});
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;

  const request=async(path:string,options:{session?:Session;body?:unknown;challenge?:string;nonce?:string}={}):Promise<Reply>=>{
   const headers:Record<string,string>={Origin:cfg.origin};
   if(options.session)headers.Cookie='pm_session='+options.session.token;
   if(options.challenge)headers.Cookie='pm_challenge='+options.challenge;
   if(options.nonce)headers['X-Login-Nonce']=options.nonce;
   if(options.body!==undefined){headers['Content-Type']='application/json';if(options.session)headers['X-CSRF-Token']=options.session.claims.csrf;}
   const response=await fetch(cfg.origin+path,{method:options.body===undefined?'GET':'POST',headers,redirect:'error',signal:AbortSignal.timeout(10000),...(options.body===undefined?{}:{body:JSON.stringify(options.body)})});
   const reader=response.body?.getReader();check(reader,'missing response body');
   const chunks:Uint8Array[]=[];let size=0;
   try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;check(size<=1_000_000,'response too large');chunks.push(part.value);}}
   finally{reader.releaseLock();}
   const bytes=Buffer.concat(chunks.map(c=>Buffer.from(c)));
   let parsed:unknown;try{parsed=JSON.parse(bytes.toString('utf8'));}catch{throw new CheckFailure('non-JSON response');}
   check(bytes.equals(Buffer.from(JSON.stringify(parsed),'utf8')),'noncanonical response');
   return {status:response.status,body:parsed,cookies:response.headers.getSetCookie(),headers:response.headers};
  };
  const cookieValue=(reply:Reply,name:string)=>{
   const matches=reply.cookies.map(c=>c.split(';',1)[0]).filter(c=>c.startsWith(name+'='));
   check(matches.length===1,'expected cookie missing or duplicated');
   const value=matches[0].slice(name.length+1);check(value.length>0,'empty cookie');return value;
  };
  const noCookies=(reply:Reply)=>check(reply.cookies.length===0,'unexpected Set-Cookie');
  const safeHeaders=(reply:Reply,validatedCookies=false)=>{
   const allowed:Record<string,RegExp>={
    'x-request-id':/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
    'x-content-type-options':/^nosniff$/,'x-frame-options':/^DENY$/,
    'referrer-policy':/^strict-origin-when-cross-origin$/,'content-type':/^application\/json; charset=utf-8$/,
    'cache-control':/^no-store$/,'date':/^[A-Za-z0-9,: ]+ GMT$/,
    'connection':/^(keep-alive|close)$/,'keep-alive':/^timeout=\d+$/,
    'content-length':/^\d+$/,'transfer-encoding':/^chunked$/
   };
   for(const [name,value] of reply.headers)check(name==='set-cookie'?validatedCookies:Boolean(allowed[name]?.test(value)),'unexpected response header');
   for(const name of ['x-request-id','x-content-type-options','x-frame-options','referrer-policy','content-type','cache-control']){
    const value=reply.headers.get(name);
    check(value!==null&&allowed[name].test(value),'missing or invalid required response header');
   }
  };
  const alice=state.members.find(m=>m.id==='alice'),pm=state.members.find(m=>m.id==='pm');
  check(alice?.active&&alice.role==='MEMBER'&&alice.version===1,'active member fixture');
  check(pm?.active&&pm.role==='PM','active admin fixture');
  const memberSession=issueSession(alice,cfg.secret),adminSession=issueSession(pm,cfg.secret);

  // Confirm the authorized Member can read the configured KPI and workspace.
  const data=await request('/api/data',{session:memberSession});
  check(data.status===200&&field(field(field(data.body,'session'),'actor'),'id')==='alice','member workspace read');noCookies(data);safeHeaders(data);
  const bootstrap=await request('/api/bootstrap',{session:memberSession});
  check(bootstrap.status===200&&field(field(field(bootstrap.body,'session'),'actor'),'id')==='alice'&&field(field(bootstrap.body,'actorScope'),'memberId')==='alice'&&field(field(bootstrap.body,'features'),'workspaceBootstrap')===true,'member bootstrap read');noCookies(bootstrap);safeHeaders(bootstrap);
  const kpi=await request('/api/kpi/records',{session:memberSession});
  check(kpi.status===200&&Array.isArray(kpi.body)&&kpi.body.length===1&&field(kpi.body[0],'id')===101&&field(kpi.body[0],'name')==='Synthetic visible KPI'&&field(kpi.body[0],'team_id')==='MASTER_ORDER_ALLOCATION'&&field(kpi.body[0],'actual')===7,'member KPI read');noCookies(kpi);safeHeaders(kpi);
  const write=await request('/api/commands',{session:memberSession,body:{requestId:'synthetic-member-save-001',command:save}});
  check(write.status===200&&JSON.stringify(write.body)===JSON.stringify({result:{id:'alice',version:1}}),'member write');noCookies(write);safeHeaders(write);
  const pref=await db.admin.query('select document from pm_workspace.pm_user_preferences where scope=$1 and id=$2',[scope,'alice']);
  const doc=pref.rows[0]?.document;
  check(pref.rowCount===1&&doc?.version===1&&Array.isArray(doc.savedViews)&&doc.savedViews.length===1&&/^view_[a-f0-9-]+$/.test(doc.savedViews[0].id)&&doc.savedViews[0].name==='Synthetic view'&&doc.savedViews[0].surface==='tasks'&&JSON.stringify(doc.savedViews[0].params)===JSON.stringify({queue:'overdue'}),'member preference effect');
  const receipt=await db.admin.query('select actor_id,request_id,request_hash,result from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,'alice','synthetic-member-save-001']);
  check(receipt.rowCount===1&&receipt.rows[0].actor_id==='alice'&&receipt.rows[0].request_id==='synthetic-member-save-001'&&receipt.rows[0].request_hash===saveHash&&JSON.stringify(receipt.rows[0].result)===JSON.stringify(field(write.body,'result')),'member receipt');
  const audit=await db.admin.query('select a.actor_id,a.action,a.entity_id,r.request_id,r.request_hash,r.result from pm_workspace.pm_event_requests r join pm_workspace.activity_events a on a.scope=r.scope and a.id=r.event_id where r.scope=$1 and r.request_id=$2',[scope,'synthetic-member-save-001']);
  check(audit.rowCount===1&&audit.rows[0].actor_id==='alice'&&audit.rows[0].action==='SAVE_VIEW'&&audit.rows[0].entity_id==='alice'&&audit.rows[0].request_hash===saveHash&&JSON.stringify(audit.rows[0].result)===JSON.stringify(field(write.body,'result')),'member audit');

  const signup=async(label:'pending'|'rejected'):Promise<Session>=>{
   const config=await request('/api/auth/config');
   const nonce=field(config.body,'nonce');
   check(config.status===200&&typeof nonce==='string'&&nonce.length>0&&JSON.stringify(config.body)===JSON.stringify({mode:'google',clientId:'synthetic',nonce}),'auth config');
   const challenge=cookieValue(config,'pm_challenge');
   check(config.cookies.length===1&&config.cookies[0]===`pm_challenge=${challenge}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=600`,'auth config cookie');
   check(unseal<ChallengeClaims>(challenge,cfg.secret,'challenge').nonce===nonce,'auth config challenge');
   safeHeaders(config,true);
   const credential='synthetic-credential-'+label;
   identities.set(credential,{sub:'synthetic-applicant-'+label,email:label+'@example.invalid',email_verified:true,hd:'example.invalid',name:'Synthetic '+label,nonce});
   const login=await request('/api/auth/google',{challenge,nonce,body:{credential,intent:'signup'}});
   check(login.status===202&&JSON.stringify(login.body)===JSON.stringify({status:'pending'}),'signup response');
   const token=cookieValue(login,'pm_session');
   check(login.cookies.length===2&&login.cookies.includes(`pm_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}`)&&login.cookies.includes('pm_challenge=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0'),'signup cookies');
   safeHeaders(login,true);
   const claims=unseal<SessionClaims>(token,cfg.secret,'session');
   check(typeof claims.uid==='string'&&claims.sub==='synthetic-applicant-'+label&&typeof claims.csrf==='string'&&claims.csrf.length>0&&Number.isSafeInteger(claims.exp),'signup session claims');
   return {token,claims};
  };
  const pending=await signup('pending'),rejected=await signup('rejected');
  check(verifierCalls===2&&pending.claims.uid!==rejected.claims.uid&&pending.token!==rejected.token,'distinct applicant sessions');
  const review=await request('/api/commands',{session:adminSession,body:{requestId:'synthetic-reject-001',command:{type:'REVIEW_SIGNUP',id:rejected.claims.uid,version:1,approved:false}}});
  check(review.status===200&&JSON.stringify(review.body)===JSON.stringify({result:{id:rejected.claims.uid,version:2}}),'admin rejection');noCookies(review);
  const applicants=await db.admin.query('select m.id,m.active,m.version,m."googleSub",m.email,m.role,r.status from pm_workspace.pm_members m join pm_workspace.pm_registrations r on r.scope=m.scope and r.id=m.id where m.scope=$1 and m.id=any($2::text[])',[scope,[pending.claims.uid,rejected.claims.uid]]);
  check(applicants.rowCount===2,'applicant rows');
  for(const [session,label,version] of [[pending,'pending',1],[rejected,'rejected',2]] as const){
   const row=applicants.rows.find(r=>r.id===session.claims.uid);
   check(row&&row.active===false&&row.version===version&&row.googleSub==='synthetic-applicant-'+label&&row.email===label+'@example.invalid'&&row.role==='MEMBER'&&row.status===label,'persisted applicant state');
  }

  // The database is dedicated and synthetic: observe all rows, not only this scope.
  const snapshot=async():Promise<string>=>{
   await db!.admin.query('begin isolation level repeatable read read only');
   try{
    const catalog=await db!.admin.query("select c.relname as name from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname='pm_workspace' and c.relkind in ('r','p') order by c.relname collate \"C\"");
    const names:string[]=catalog.rows.map(r=>{
     const name:unknown=r.name;
     check(typeof name==='string'&&/^[a-z_][a-z0-9_]{0,62}$/.test(name),'unsafe catalog table name');
     return name;
    });
    check(['pm_members','pm_registrations','pm_user_preferences','pm_tasks','pm_workstreams','request_receipts','activity_events','pm_event_requests'].every(name=>names.includes(name)),'required workspace tables missing');
    const rows:Record<string,unknown[]>={};
    for(const name of names){
     const result=await db!.admin.query(`select to_jsonb(r) as row from pm_workspace."${name}" r order by to_jsonb(r)::text`);
     rows[name]=result.rows.map(r=>r.row);
    }
    const publicRows:Record<string,unknown[]>={};
    for(const name of ['kpis','teams'] as const){
     const result=await db!.admin.query(`select to_jsonb(r) as row from public."${name}" r order by to_jsonb(r)::text`);
     publicRows[name]=result.rows.map(r=>r.row);
    }
    await db!.admin.query('commit');return JSON.stringify({names,rows,publicRows});
   }catch(e){
    try{await db!.admin.query('rollback');}catch(rollbackError){secondaryFailures.push('snapshot rollback failed'+resourceNames(rollbackError));}
    throw e;
   }
  };
  const trace:string[]=[];
  for(const [label,session] of [['pending',pending],['rejected',rejected]] as const){
   const beforeStatus=await snapshot();
   const status=await request('/api/auth/status',{session});
   check(status.status===200&&JSON.stringify(status.body)===JSON.stringify({status:label,csrf:session.claims.csrf,expiresAt:session.claims.exp}),'applicant status');
   noCookies(status);safeHeaders(status);check(await snapshot()===beforeStatus,'status mutated observed tables');trace.push(label+':status');
   for(const path of ['/api/data','/api/bootstrap','/api/kpi/records','/api/commands'] as const){
    const before=await snapshot();
    const reply=await request(path,{session,...(path==='/api/commands'?{body:{requestId:'synthetic-denied-'+label+'-001',command:save}}:{})});
    const message=path==='/api/bootstrap'?'บัญชีนี้ถูกปิดใช้งาน':'บัญชีไม่มีสิทธิ์ใช้งาน';
    check(reply.status===403&&JSON.stringify(reply.body)===JSON.stringify({error:{code:'FORBIDDEN',message}}),'applicant '+label+' '+path+' denial');
    noCookies(reply);safeHeaders(reply);check(await snapshot()===before,'denial mutated observed tables');trace.push(label+':'+path);
   }
  }
  check(JSON.stringify(trace)===JSON.stringify(['pending:status','pending:/api/data','pending:/api/bootstrap','pending:/api/kpi/records','pending:/api/commands','rejected:status','rejected:/api/data','rejected:/api/bootstrap','rejected:/api/kpi/records','rejected:/api/commands']),'incomplete path trace');
 }catch(error){
  // CheckFailure labels are fixed test literals; all other details are suppressed.
  failure=(error instanceof CheckFailure?'Diagnostic check failed: '+error.message:'Diagnostic setup or request failed')+resourceNames(error);
 }
 try{
  if(server&&listening){
   server.closeAllConnections();
   await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Server cleanup timed out')),10000);
    server!.close(error=>{clearTimeout(timer);if(error)reject(new Error('Server cleanup failed'));else resolve();});
   });
  }
 }catch(error){secondaryFailures.push('server cleanup failed'+resourceNames(error));}
 if(db){
  try{await db.close();}catch(error){secondaryFailures.push('fixture cleanup failed'+resourceNames(error));}
 }
 if(failure||secondaryFailures.length){
  throw new Error([failure,...secondaryFailures].filter(Boolean).join('; ').slice(0,2048));
 }
});
