import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:http';import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';import {MemoryStore,Repository} from '../server/store.ts';import {fixture,envelope} from './fixtures.ts';import type {Identity} from '../server/auth.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {DemoKpiStore,type KpiStore} from '../server/kpi-store.ts';
import type {KpiTransaction} from '../server/kpi-protocol.ts';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
async function harness(mode:'demo'|'google'='demo',closedWork=false,kpiStore?:KpiStore,withBau=false){
 const initial=fixture();if(closedWork)initial.tasks.forEach(t=>t.status='DONE');const repo=new Repository(new MemoryStore(initial));let verifyIdentity:Identity={sub:'',email:'',email_verified:false};
 const cfg={mode,origin:'http://127.0.0.1',secret:'a-secure-test-secret-longer-than-32-characters',googleClientId:'google-client'};
 const handler=createApiHandler(cfg,repo,async()=>verifyIdentity,kpiStore,undefined,{},withBau?{recurringBau:new BauService(new MemoryBauStore(initial,'http-test'),cfg.secret)}:{});
 const server=createServer((req,res)=>{void handler(req,res);});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const client=()=>{
  const cookies=new Map<string,string>();let csrf='';let nonce='';
  const request=async(path:string,method='GET',body?:unknown,extra:Record<string,string>={})=>{
   const headers:Record<string,string>={Origin:cfg.origin,Cookie:[...cookies].map(([k,v])=>`${k}=${v}`).join('; '),...extra};
   if(method==='POST'){headers['Content-Type']='application/json';headers['X-CSRF-Token']=extra['X-CSRF-Token']??csrf;headers['X-Login-Nonce']=nonce;}
   const r=await fetch(cfg.origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
   for(const c of r.headers.getSetCookie()){const [pair]=c.split(';');const index=pair.indexOf('=');cookies.set(pair.slice(0,index),pair.slice(index+1));}
   const data=r.headers.get('content-type')?.includes('application/json')?await r.json():await r.text();if(data.nonce)nonce=data.nonce;if(data.session?.csrf)csrf=data.session.csrf;return {status:r.status,data,headers:r.headers};
  };
  return {request,login:async(id:string)=>{await request('/api/auth/config');const login=await request('/api/auth/demo','POST',{memberId:id});assert.equal(login.status,200);return request('/api/data');}};
 };
 return {repo,cfg,client,setIdentity:(i:Identity)=>{verifyIdentity=i;},close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}
test('API denies unauthenticated reads and never exposes private account bindings',async()=>{
 const h=await harness();try{
  const c=h.client();assert.equal((await c.request('/api/data')).status,401);
  const r=await c.login('alice');assert.equal(r.status,200);assert.equal(r.data.session.actor.role,'MEMBER');assert.equal('googleSub' in r.data.data.members[0],false);assert.equal(r.headers.get('cache-control'),'no-store');
 }finally{await h.close();}
});
test('approved PM members share KPI CRUD; anonymous, CSRF and revoked access fail',async()=>{
 const h=await harness('demo',true);try{
  const anonymous=h.client(),member=h.client(),pm=h.client();
  assert.equal((await anonymous.request('/api/kpi/records')).status,401);
  await member.login('alice');await pm.login('pm');
  const row={id:100,name:'Shared KPI',owner:'Anyone',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,unit:'%',target:100,actual:50,start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
  assert.equal((await member.request('/api/kpi/records','POST',[row],{'X-CSRF-Token':''})).status,403);
  assert.equal((await member.request('/api/kpi/records','POST',[row],{Origin:'https://evil.invalid'})).status,403);
  const created=await member.request('/api/kpi/commands','POST',{requestId:'create-kpi-1',command:{type:'save',rows:[row],expected:{100:null}}});assert.equal(created.status,200);
  assert.equal((await pm.request('/api/kpi/records')).data[0].name,'Shared KPI');
  const edited=await pm.request('/api/kpi/commands','POST',{requestId:'update-kpi-1',command:{type:'save',rows:[{...row,owner:'PM',actual:90}],expected:{100:created.data[0].revision}}});assert.equal(edited.status,200);
  assert.equal((await member.request('/api/kpi/records')).data[0].actual,90);
  assert.equal((await member.request('/api/kpi/commands','POST',{requestId:'delete-kpi-1',command:{type:'delete',ids:[100],expected:{100:edited.data[0].revision}}})).status,200);
  assert.deepEqual((await pm.request('/api/kpi/records')).data,[]);
  assert.equal((await member.request('/api/kpi/records','POST',[{...row,role:'PM'}])).status,400);
  assert.equal((await member.request('/api/kpi/records?limit=999999')).status,400);
  await pm.request('/api/commands','POST',envelope({type:'UPDATE_MEMBER',id:'alice',version:1,active:false}));
  assert.equal((await member.request('/api/kpi/records')).status,403);
  assert.equal((await member.request('/api/kpi/records','POST',[row])).status,403);
  assert.equal((await member.request('/api/kpi/session')).status,403);
 }finally{await h.close();}
});
test('real HTTP permission and PM review lifecycle, including role bypass rejection',async()=>{
 const h=await harness();try{
  const alice=h.client(),pm=h.client();await alice.login('alice');await pm.login('pm');
  assert.equal((await alice.request('/api/commands','POST',envelope({type:'UPDATE_TASK',id:'task2',version:1,patch:{title:'Forbidden'}}))).status,403);
  assert.equal((await pm.request('/api/commands','POST',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{requiresReview:true}}))).status,200);
  assert.equal((await alice.request('/api/commands','POST',envelope({type:'TRANSITION_TASK',id:'task1',version:2,status:'DONE'}))).status,409);
  const workDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  assert.equal((await alice.request('/api/commands','POST',envelope({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate,workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:''} as any))).status,200);
  assert.equal((await alice.request('/api/commands','POST',envelope({type:'TRANSITION_TASK',id:'task1',version:2,status:'IN_REVIEW'}))).status,200);
  assert.equal((await pm.request('/api/commands','POST',envelope({type:'APPROVE_TASK',id:'task1',version:3}))).status,200);
  assert.equal((await alice.request('/api/data')).data.data.tasks[0].status,'DONE');
 }finally{await h.close();}
});
test('HTTP derives ActorScope server-side so Team PM review authority is limited to the assigned Team',async()=>{
 const h=await harness();try{
  await h.repo.transact(current=>{const state=structuredClone(current);state.current=[
   {id:'cur_ws_a',kind:'workstream',entityId:'WS_A',body:{id:'WS_A',teamId:'TEAM_A',name:'A',description:'',version:1}},
   {id:'cur_ws_b',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:'TEAM_B',name:'B',description:'',version:1}}
  ];
  state.tasks[0]={...state.tasks[0],workstream:'WS_A',requiresReview:true,status:'IN_REVIEW'};
  state.tasks[1]={...state.tasks[1],workstream:'WS_B',requiresReview:true,status:'IN_REVIEW'};
  state.access={workspaceRoles:[{id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:'2026-09-12T03:00:00.000Z',updatedAt:'2026-09-12T03:00:00.000Z'}],teamMemberships:[{id:'tm_alice_a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_PM',active:true,version:1,createdAt:'2026-09-12T03:00:00.000Z',updatedAt:'2026-09-12T03:00:00.000Z',source:'MANUAL'}],projectTeams:[],cutover:{mode:'ENFORCED',version:2,updatedAt:'2026-09-12T03:00:00.000Z',updatedBy:'pm'}};
  return {state,result:null};});
  const alice=h.client();await alice.login('alice');
  assert.equal((await alice.request('/api/commands','POST',envelope({type:'APPROVE_TASK',id:'task1',version:1}))).status,200);
  assert.equal((await alice.request('/api/commands','POST',envelope({type:'APPROVE_TASK',id:'task2',version:1}))).status,403);
 }finally{await h.close();}
});

test('enforced KPI routes filter Team reads and reject non-admin mutation',async()=>{
 const h=await harness('demo',true);try{
  await h.repo.transact(current=>{const state=structuredClone(current);state.access={workspaceRoles:[{id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:'2026-09-12T03:00:00.000Z',updatedAt:'2026-09-12T03:00:00.000Z'}],teamMemberships:[{id:'tm_alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:'2026-09-12T03:00:00.000Z',updatedAt:'2026-09-12T03:00:00.000Z',source:'MANUAL'}],projectTeams:[],cutover:{mode:'ENFORCED',version:2,updatedAt:'2026-09-12T03:00:00.000Z',updatedBy:'pm'}};return {state,result:null};});
  const pm=h.client(),alice=h.client();await pm.login('pm');await alice.login('alice');
  const base={owner:'Owner',workstream_id:null,unit:'%',target:100,actual:50,start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
  const visible={...base,id:201,name:'Visible KPI',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION'};
  const hidden={...base,id:202,name:'Hidden KPI',team:'DATA&REPORT',team_id:'DATA_REPORT'};
  const created=await pm.request('/api/kpi/commands','POST',{requestId:'enforced-kpi-create',command:{type:'save',rows:[visible,hidden],expected:{201:null,202:null}}});assert.equal(created.status,200);
  const rows=await alice.request('/api/kpi/records');assert.equal(rows.status,200);assert.deepEqual(rows.data.map((row:{id:number})=>row.id),[201]);
  const teams=await alice.request('/api/kpi/teams');assert.deepEqual(teams.data.map((team:{team_id:string})=>team.team_id),['MASTER_ORDER_ALLOCATION']);
  const denied=await alice.request('/api/kpi/commands','POST',{requestId:'enforced-kpi-denied',command:{type:'save',rows:[{...visible,actual:75}],expected:{201:created.data[0].revision}}});assert.equal(denied.status,403);
  assert.equal((await alice.request('/api/kpi/audit')).status,403);
 }finally{await h.close();}
});
test('enforced KPI outcome denies a demoted actor without looking up either receipt',async()=>{
 class CountingKpiStore extends DemoKpiStore{
  transactions=0;
  transaction<T>(work:(tx:KpiTransaction)=>Promise<T>):Promise<T>{this.transactions++;return super.transaction(work);}
 }
 const kpis=new CountingKpiStore(),h=await harness('demo',true,kpis);try{
  await h.repo.transact(current=>{const state=structuredClone(current),time='2026-09-12T03:00:00.000Z';state.access={
   workspaceRoles:['alice','pm'].map(memberId=>({id:`wr_${memberId}`,memberId,role:'WORKSPACE_ADMIN' as const,version:1,createdAt:time,updatedAt:time})),
   teamMemberships:[{id:'tm_alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:time,updatedAt:time,source:'MANUAL'}],
   projectTeams:[],cutover:{mode:'ENFORCED',version:2,updatedAt:time,updatedBy:'pm'}
  };return {state,result:null};});
  const alice=h.client(),pm=h.client(),anonymous=h.client();await alice.login('alice');await pm.login('pm');
  const common={owner:'Synthetic',workstream_id:null,unit:'%',target:100,actual:10,start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
  const visible={...common,id:39000,name:'Synthetic visible team marker',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION'};
  const hidden={...common,id:39001,name:'Synthetic hidden team marker',team:'DATA&REPORT',team_id:'DATA_REPORT'};
  const payload={requestId:'scope-kpi-0001',command:{type:'save',rows:[visible,hidden],expected:{39000:null,39001:null}}};
  assert.equal((await alice.request('/api/kpi/commands','POST',payload)).status,200);
  const own=await alice.request('/api/kpi/outcome?requestId=scope-kpi-0001');
  assert.equal(own.status,200);assert.equal(own.data.status,'completed');assert.equal(own.data.result.find((row:{id:number})=>row.id===hidden.id).name,hidden.name);
  const pmRow={...visible,id:39002,name:'PM own receipt'};
  assert.equal((await pm.request('/api/kpi/commands','POST',{requestId:'scope-pm-0001',command:{type:'save',rows:[pmRow],expected:{39002:null}}})).status,200);
  const pmOwn=await pm.request('/api/kpi/outcome?requestId=scope-pm-0001');assert.equal(pmOwn.status,200);assert.equal(pmOwn.data.status,'completed');
  const pmOther=await pm.request('/api/kpi/outcome?requestId=scope-kpi-0001');assert.equal(pmOther.status,200);assert.equal(pmOther.data.status,'unfinished');assert.equal(JSON.stringify(pmOther.data).includes(hidden.name),false);
  await h.repo.transact(current=>{const state=structuredClone(current),access=state.access;assert.ok(access);access.workspaceRoles=access.workspaceRoles.filter(role=>role.memberId!=='alice');return {state,result:null};});
  const state=await h.repo.read(),access=state.access;assert.ok(access?.cutover);assert.equal(access.cutover.mode,'ENFORCED');assert.equal(state.members.find(member=>member.id==='alice')?.active,true);
  assert.ok(access.teamMemberships.some(membership=>membership.memberId==='alice'&&membership.teamId==='MASTER_ORDER_ALLOCATION'&&membership.active));
  const rows=await alice.request('/api/kpi/records');assert.equal(rows.status,200);assert.ok(rows.data.some((row:{id:number})=>row.id===visible.id));assert.equal(rows.data.some((row:{id:number})=>row.id===hidden.id),false);
  assert.equal((await alice.request('/api/kpi/commands','POST',payload)).status,403);
  kpis.transactions=0;
  const known=await alice.request('/api/kpi/outcome?requestId=scope-kpi-0001'),unknown=await alice.request('/api/kpi/outcome?requestId=scope-unknown-0001');
  assert.equal(known.status,403);assert.equal(unknown.status,403);assert.deepEqual(known.data,unknown.data);
  assert.equal(known.headers.get('cache-control'),'no-store');assert.equal(unknown.headers.get('cache-control'),'no-store');
  assert.equal(JSON.stringify(known.data).includes(hidden.name),false);assert.equal(kpis.transactions,0);
  const unauthenticated=await anonymous.request('/api/kpi/outcome?requestId=scope-kpi-0001');assert.equal(unauthenticated.status,401);assert.equal(JSON.stringify(unauthenticated.data).includes(hidden.name),false);
  await h.repo.transact(current=>{const state=structuredClone(current),member=state.members.find(item=>item.id==='alice');assert.ok(member);member.active=false;return {state,result:null};});
  const inactive=await alice.request('/api/kpi/outcome?requestId=scope-kpi-0001');assert.equal(inactive.status,403);assert.equal(JSON.stringify(inactive.data).includes(hidden.name),false);
 }finally{await h.close();}
});

test('compatibility KPI outcome remains available only to its active owner',async()=>{
 const h=await harness('demo',true,new DemoKpiStore());try{
  await h.repo.transact(current=>{const state=structuredClone(current);state.access={workspaceRoles:[],teamMemberships:[],projectTeams:[],cutover:{mode:'COMPATIBILITY',version:1,updatedAt:'2026-09-12T03:00:00.000Z',updatedBy:'pm'}};return {state,result:null};});
  const alice=h.client(),pm=h.client();await alice.login('alice');await pm.login('pm');
  const state=await h.repo.read();assert.equal(state.access?.cutover?.mode,'COMPATIBILITY');
  const row={id:39003,name:'Compatibility owner marker',owner:'Synthetic',team:'DATA&REPORT',team_id:'DATA_REPORT',workstream_id:null,unit:'%',target:100,actual:10,start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
  assert.equal((await alice.request('/api/kpi/commands','POST',{requestId:'compat-kpi-0001',command:{type:'save',rows:[row],expected:{39003:null}}})).status,200);
  const own=await alice.request('/api/kpi/outcome?requestId=compat-kpi-0001');assert.equal(own.status,200);assert.equal(own.data.status,'completed');assert.equal(own.data.result[0].name,row.name);
  const other=await pm.request('/api/kpi/outcome?requestId=compat-kpi-0001');assert.equal(other.status,200);assert.equal(other.data.status,'unfinished');assert.equal(JSON.stringify(other.data).includes(row.name),false);
 }finally{await h.close();}
});

test('enforced KPI pagination applies Team visibility before offset and limit',async()=>{
 const kpis=new DemoKpiStore(),h=await harness('demo',true,kpis);try{
  await h.repo.transact(current=>{const state=structuredClone(current);state.access={workspaceRoles:[{id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:'2026-09-12T03:00:00.000Z',updatedAt:'2026-09-12T03:00:00.000Z'}],teamMemberships:[{id:'tm_alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:'2026-09-12T03:00:00.000Z',updatedAt:'2026-09-12T03:00:00.000Z',source:'MANUAL'}],projectTeams:[],cutover:{mode:'ENFORCED',version:2,updatedAt:'2026-09-12T03:00:00.000Z',updatedBy:'pm'}};return {state,result:null};});
  const base={owner:'Owner',workstream_id:null,unit:'%',target:100,actual:0,start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,smart:{},rating_criteria:{}};
  const hidden=Array.from({length:500},(_,index)=>({...base,id:1000+index,name:`Hidden KPI ${index}`,team:'DATA&REPORT',team_id:'DATA_REPORT',sort_order:index}));
  const visible={...base,id:2000,name:'Visible KPI',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',sort_order:500};
  await kpis.transaction(tx=>tx.put([...hidden,visible] as any));
  const alice=h.client();await alice.login('alice');
  const first=await alice.request('/api/kpi/records?limit=500&offset=0');assert.equal(first.status,200);assert.deepEqual(first.data.map((row:{id:number})=>row.id),[2000]);
  const second=await alice.request('/api/kpi/records?limit=500&offset=1');assert.equal(second.status,200);assert.deepEqual(second.data,[]);
 }finally{await h.close();}
});
test('cross-origin and missing CSRF writes are rejected',async()=>{
 const h=await harness();try{const c=h.client();await c.login('alice');const e=envelope({type:'TRANSITION_TASK',id:'task1',version:1,status:'DONE'});
  assert.equal((await c.request('/api/commands','POST',e,{'X-CSRF-Token':''})).status,403);
  assert.equal((await c.request('/api/commands','POST',e,{Origin:'https://evil.invalid'})).status,403);
 }finally{await h.close();}
});
test('deactivation revokes existing sessions and logout clears the cookie',async()=>{
 const h=await harness('demo',true);try{
  const c=h.client(),pm=h.client();await c.login('alice');await pm.login('pm');
  assert.equal((await pm.request('/api/commands','POST',envelope({type:'UPDATE_MEMBER',id:'alice',version:1,active:false}))).status,200);
  assert.equal((await c.request('/api/data')).status,403);
  assert.equal((await pm.request('/api/auth/logout','POST',{})).status,200);assert.equal((await pm.request('/api/data')).status,401);
 }finally{await h.close();}
});
test('HTTP body limits and unknown fields reject without mutation',async()=>{
 const h=await harness();try{
  const c=h.client();await c.login('alice');
  const before=structuredClone(await h.repo.read());
  const bad={requestId:'bad-fields',command:{type:'UPDATE_TASK',id:'task1',version:1,patch:{status:'DONE'}}};assert.equal((await c.request('/api/commands','POST',bad)).status,400);
  assert.equal((await c.request('/api/commands','POST',{large:'x'.repeat(70_000)})).status,413);
  assert.deepEqual(await h.repo.read(),before);
 }finally{await h.close();}
});
test('Google mode disables demo and verifies nonce before creating a session',async()=>{
 const h=await harness('google');try{
  const c=h.client();const cfg=await c.request('/api/auth/config');
  assert.equal(cfg.data.accounts,undefined);assert.equal((await c.request('/api/auth/demo','POST',{memberId:'pm'})).status,404);
  h.setIdentity({sub:'sub-alice',email:'alice@gmail.com',email_verified:true,nonce:'wrong'});
  assert.equal((await c.request('/api/auth/google','POST',{credential:'signed-token'})).status,401);
  h.setIdentity({sub:'sub-alice',email:'alice@gmail.com',email_verified:true,nonce:cfg.data.nonce});
  assert.equal((await c.request('/api/auth/google','POST',{credential:'signed-token'})).status,200);
  assert.equal((await c.request('/api/data')).data.session.actor.id,'alice');
 }finally{await h.close();}
});

test('Google signup retains a 72-hour waiting session with no workspace access until PM approval',async()=>{
 const h=await harness('google');try{
  const applicant=h.client();const challenge=await applicant.request('/api/auth/config');
  const identity={sub:'new-sub',email:'applicant@gmail.com',email_verified:true,name:'Applicant'};
  h.setIdentity({...identity,nonce:'wrong'});
  assert.equal((await applicant.request('/api/auth/google','POST',{credential:'test-token',intent:'signup'})).status,401);
  assert.equal((await h.repo.read()).members.length,3);
  h.setIdentity({...identity,nonce:challenge.data.nonce});
  const submitted=await applicant.request('/api/auth/google','POST',{credential:'test-token',intent:'signup'});
  assert.equal(submitted.status,202);assert.equal(submitted.data.status,'pending');
  assert.ok(submitted.headers.getSetCookie().some(c=>c.startsWith('pm_session=')&&c.includes('Max-Age=259200')));
  const waiting=await applicant.request('/api/auth/status');assert.equal(waiting.data.status,'pending');
  assert.equal((await applicant.request('/api/data')).status,403);
  assert.equal((await applicant.request('/api/kpi/records')).status,403);
  assert.equal((await applicant.request('/api/commands','POST',envelope({type:'CREATE_TASK',fields:{title:'Blocked',workstream:'ORDERING',workType:'BAU',estimatedHours:8}}),{'X-CSRF-Token':waiting.data.csrf})).status,403);
  const pm=h.client();const pmChallenge=await pm.request('/api/auth/config');
  h.setIdentity({sub:'sub-pm',email:'pm@gmail.com',email_verified:true,nonce:pmChallenge.data.nonce});
  assert.equal((await pm.request('/api/auth/google','POST',{credential:'test-token'})).status,200);
  const data=await pm.request('/api/data');const pending=data.data.data.members.find((m:{signupStatus?:string})=>m.signupStatus==='pending');
  assert.ok(pending);assert.equal('googleSub' in pending,false);
  assert.equal((await pm.request('/api/commands','POST',envelope({type:'REVIEW_SIGNUP',id:pending.id,version:pending.version,approved:true}))).status,200);
  assert.equal((await applicant.request('/api/auth/status')).data.status,'authenticated');
  const approved=await h.repo.read();const logins=approved.activity.filter(event=>event.action==='LOGIN_SUCCESS'&&event.actorId===pending.id);
  assert.equal(logins.length,1);assert.ok(Number.isFinite(Date.parse(logins[0].createdAt)));
  assert.equal((await applicant.request('/api/auth/status')).data.status,'authenticated');
  const repeated=await h.repo.read();assert.equal(repeated.activity.filter(event=>event.action==='LOGIN_SUCCESS'&&event.actorId===pending.id).length,1);
  const workspace=await applicant.request('/api/data');assert.equal(workspace.data.session.actor.role,'MEMBER');
  assert.equal(workspace.data.data.members.find((m:{id:string})=>m.id===pending.id).lastLoginAt,logins[0].createdAt);
 }finally{await h.close();}
});

test('KPI assets require a current PM session and are restricted to the client allowlist',async()=>{
 const h=await harness('demo',true);try{const c=h.client();assert.equal((await c.request('/api/kpi-app/index.html')).status,401);await c.login('alice');
 const asset=await c.request('/api/kpi-app/index.html');assert.equal(asset.status,200);assert.equal(asset.headers.get('x-frame-options'),'SAMEORIGIN');assert.match(asset.data,/Loading PM Workspace access/);
 const config=await c.request('/api/kpi-app/config.js');assert.equal(config.status,404);assert.equal((await c.request('/api/kpi-app/auth-client.js')).status,404);assert.equal((await c.request('/api/kpi-app/.env.local')).status,404);
 const pm=h.client();await pm.login('pm');await pm.request('/api/commands','POST',envelope({type:'UPDATE_MEMBER',id:'alice',version:1,active:false}));assert.equal((await c.request('/api/kpi-app/script.js')).status,403);
 }finally{await h.close();}
});

test('activity endpoint validates pagination and keeps internal receipt fields private',async()=>{
 const h=await harness();try{
  const anonymous=h.client();assert.equal((await anonymous.request('/api/activity')).status,401);
  const pm=h.client();await pm.login('pm');
  const save=await pm.request('/api/commands','POST',envelope({type:'SAVE_VIEW',documentVersion:0,name:'PM overdue',surface:'tasks',params:{queue:'overdue'}},'pm-view-request'));assert.equal(save.status,200);
  const rawAfterSave=await h.repo.read();assert.equal(rawAfterSave.activity.some(event=>event.action==='SAVE_VIEW'),true);
  await h.repo.transact(s=>{const state=structuredClone(s);for(let i=0;i<151;i++)state.activity.push({id:'history-'+i,actorId:'pm',action:'UPDATE_TASK',entityId:'task1',detail:'Historical '+i,createdAt:'2026-09-12T03:00:00.000Z',requestId:'history-request-'+i,requestHash:'private',result:{id:'task1',version:1},changes:{private:true}});return {state,result:null};});
  const first=await pm.request('/api/activity?limit=50'),second=await pm.request('/api/activity?limit=50&offset=50');assert.equal(first.status,200);assert.equal(first.data.total,151);assert.equal(first.data.items.length,50);assert.equal(new Set([...first.data.items,...second.data.items].map(e=>e.id)).size,100);assert.equal(first.data.actions.includes('SAVE_VIEW'),false);
  assert.equal('requestHash' in first.data.items[0],false);assert.equal('changes' in first.data.items[0],false);
  assert.equal((await pm.request('/api/activity?limit=101')).status,400);assert.equal((await pm.request('/api/activity?offset=-1')).status,400);assert.equal((await pm.request('/api/activity?q=Historical%20150')).data.total,1);
 }finally{await h.close();}
});

test('preferences endpoint is authenticated and returns only the current member document',async()=>{
 const h=await harness();try{
  assert.equal((await h.client().request('/api/preferences')).status,401);
  const alice=h.client();await alice.login('alice');
  const first=await alice.request('/api/preferences');
  assert.equal(first.status,200);assert.equal(first.data.kind,'user_preferences');assert.equal(first.data.version,0);assert.deepEqual(first.data.savedViews,[]);
  assert.equal((await alice.request('/api/preferences?memberId=bob')).status,400);
 }finally{await h.close();}
});

test('enterprise provisioning API is Workspace Admin-only and never returns bearer hashes or raw source secrets',async()=>{
 const h=await harness();try{
  const pm=h.client(),alice=h.client();await pm.login('pm');await alice.login('alice');
  assert.equal((await alice.request('/api/provisioning')).status,403);
  let view=await pm.request('/api/provisioning');assert.equal(view.status,200);assert.equal(view.data.mode,'MANUAL');assert.equal('scimTokenHashes' in view.data,false);
  const mapping=await pm.request('/api/commands','POST',envelope({type:'UPSERT_PROVISIONING_GROUP_MAPPING',expectedVersion:null,source:'SCIM',externalId:'scim-team-a',displayName:'SCIM Team A',role:'TEAM_PM',teamId:'MASTER_ORDER_ALLOCATION'} as any));assert.equal(mapping.status,200);
  view=await pm.request('/api/provisioning');const raw='scim-test-secret-0123456789abcdef';
  const rotated=await pm.request('/api/commands','POST',envelope({type:'ROTATE_SCIM_TOKEN',version:view.data.version,tokenIntentId:'intent_http'} as any),{'X-SCIM-Token-Secret':raw});assert.equal(rotated.status,200);
  view=await pm.request('/api/provisioning');assert.equal(view.data.scimTokenConfigured,true);assert.equal(JSON.stringify(view.data).includes(raw),false);assert.equal('scimTokenHashes' in view.data,false);
  const switched=await pm.request('/api/commands','POST',envelope({type:'SET_PROVISIONING_MODE',version:view.data.version,expectedMode:'MANUAL',mode:'SCIM',confirmed:true} as any));assert.equal(switched.status,200);
  assert.equal((await pm.request('/api/provisioning')).data.mode,'SCIM');
 }finally{await h.close();}
});

test('FTE GET APIs enforce authentication, member privacy, Task-owner visibility, and PM visibility',async()=>{
 const h=await harness();try{
  await h.repo.transact(s=>{const state=structuredClone(s),now='2026-09-16T03:00:00.000Z';
   state.members.find(m=>m.id==='alice')!.defaultWeeklyCapacityHours=40;
   state.members.find(m=>m.id==='bob')!.defaultWeeklyCapacityHours=40;
   state.fte.supporters.push({taskId:'task1',memberId:'bob',active:true,version:1,createdBy:'alice',createdAt:now,updatedAt:now});
   state.fte.planAllocations.push({id:'plan-alice',memberId:'alice',weekStart:'2026-09-14',workType:'BAU',taskId:'task1',plannedHours:5,version:1,createdBy:'alice',createdAt:now,updatedAt:now},{id:'plan-bob',memberId:'bob',weekStart:'2026-09-14',workType:'BAU',taskId:'task1',plannedHours:3,version:1,createdBy:'alice',createdAt:now,updatedAt:now});
   state.fte.actualEntries.push({id:'actual-alice',memberId:'alice',workDate:'2026-09-16',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:4,note:'Alice private note',version:1,createdBy:'alice',createdAt:now,updatedAt:now},{id:'actual-bob',memberId:'bob',workDate:'2026-09-16',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:2,note:'Bob private note',version:1,createdBy:'bob',createdAt:now,updatedAt:now});
   return {state,result:null};});
  const anonymous=h.client(),alice=h.client(),bob=h.client(),pm=h.client();
  assert.equal((await anonymous.request('/api/fte/summary?weekStart=2026-09-14')).status,401);
  await alice.login('alice');await bob.login('bob');await pm.login('pm');
  assert.equal((await alice.request('/api/fte/member?memberId=alice&weekStart=2026-09-14')).status,200);
  assert.equal((await alice.request('/api/fte/member?memberId=bob&weekStart=2026-09-14')).status,403);
  assert.equal((await pm.request('/api/fte/member?memberId=bob&weekStart=2026-09-14')).status,200);
  const ownerTask=await alice.request('/api/fte/task?taskId=task1');assert.equal(ownerTask.status,200);assert.deepEqual(ownerTask.data.actualEntries.map((row:{memberId:string})=>row.memberId).sort(),['alice','bob']);
  const supporterTask=await bob.request('/api/fte/task?taskId=task1');assert.equal(supporterTask.status,200);assert.deepEqual(supporterTask.data.actualEntries.map((row:{memberId:string})=>row.memberId),['bob']);assert.equal(supporterTask.data.summary.actual,6);
  const pmTask=await pm.request('/api/fte/task?taskId=task1');assert.equal(pmTask.status,200);assert.equal(pmTask.data.actualEntries.length,2);
  assert.equal((await alice.request('/api/fte/summary?weekStart=2026-09-14&unknown=private')).status,400);
  assert.equal((await alice.request('/api/fte/summary?weekStart=2026-09-14&workType=INVALID')).status,400);
  assert.equal((await alice.request('/api/fte/summary?weekStart=2026-09-14&weekStart=2026-09-21')).status,400);
 }finally{await h.close();}
});

test('action and search endpoints are authenticated, bounded and actor-scoped',async()=>{
 const h=await harness();try{
  assert.equal((await h.client().request('/api/actions')).status,401);
  const alice=h.client();await alice.login('alice');
  assert.equal((await alice.request('/api/search?q=a')).status,400);
  assert.equal((await alice.request('/api/search?q=task&limit=51')).status,400);
  assert.equal((await alice.request('/api/actions?limit=101')).status,400);
  assert.equal((await alice.request('/api/actions?category=secret')).status,400);
  assert.equal((await alice.request('/api/actions?actorId=bob')).status,400);
  const search=await alice.request('/api/search?q=Sample');assert.equal(search.status,200);assert.ok(search.data.items.some((row:{id:string})=>row.id==='task1'));
  const actions=await alice.request('/api/actions?limit=10');assert.equal(actions.status,200);assert.ok(Array.isArray(actions.data.items));
 }finally{await h.close();}
});

test('task query endpoint is authenticated, paginated and actor-scoped',async()=>{
 const h=await harness();try{
  assert.equal((await h.client().request('/api/tasks')).status,401);
  const alice=h.client();await alice.login('alice');
  const mine=await alice.request('/api/tasks?mine=true&limit=1');
  assert.equal(mine.status,200);assert.ok(mine.data.items.every((task:{ownerId:string})=>task.ownerId==='alice'));assert.equal(typeof mine.data.total,'number');
  assert.equal((await alice.request('/api/tasks?limit=101')).status,400);
  assert.equal((await alice.request('/api/tasks?unknown=private')).status,400);
  assert.equal((await alice.request('/api/tasks?mine=true&mine=false')).status,400);
 }finally{await h.close();}
});

test('task query endpoint delegates the authorized page to the repository read model',async()=>{
 const h=await harness();try{
  const alice=h.client();await alice.login('alice');let called=false;
  h.repo.taskPage=async(scope,query)=>{called=true;assert.equal(scope.memberId,'alice');assert.equal(query.limit,1);return {items:[],total:77,nextCursor:null};};
  const result=await alice.request('/api/tasks?limit=1');assert.equal(result.status,200);assert.equal(called,true);assert.deepEqual(result.data,{items:[],total:77,nextCursor:null});
 }finally{await h.close();}
});

test('operational read endpoints delegate authorized projections to repository contracts',async()=>{
 const h=await harness();try{
  const alice=h.client();await alice.login('alice');const calls:string[]=[];
  h.repo.actionPage=async(scope,query)=>{calls.push('actions');assert.equal(scope.memberId,'alice');assert.equal(query.limit,1);return {items:[],nextCursor:null,counts:{all:9,task:9,fte:0,governance:0,access:0}};};
  h.repo.searchPage=async(scope,query)=>{calls.push('search');assert.equal(scope.memberId,'alice');assert.equal(query.q,'needle');return {items:[{id:'x',kind:'task',title:'X',subtitle:'',href:'/tasks?task=x'}]};};
  h.repo.outcomePage=async(scope,query)=>{calls.push('outcomes');assert.equal(scope.memberId,'alice');assert.equal(query.limit,1);return {items:[],total:8,nextCursor:null};};
  (h.repo as any).portfolioPage=async(scope:{memberId:string},query:{team?:string})=>{calls.push('portfolio');assert.equal(scope.memberId,'alice');assert.equal(query.team,'MASTER_ORDER_ALLOCATION');return {items:[]};};
  assert.deepEqual((await alice.request('/api/actions?limit=1')).data,{items:[],nextCursor:null,counts:{all:9,task:9,fte:0,governance:0,access:0}});
  assert.deepEqual((await alice.request('/api/search?q=needle&limit=1')).data,{items:[{id:'x',kind:'task',title:'X',subtitle:'',href:'/tasks?task=x'}]});
  assert.deepEqual((await alice.request('/api/outcomes?limit=1')).data,{items:[],total:8,nextCursor:null});
  assert.deepEqual((await alice.request('/api/portfolio?team=MASTER_ORDER_ALLOCATION')).data,{items:[]});
  assert.deepEqual(calls,['actions','search','outcomes','portfolio']);
 }finally{await h.close();}
});

test('notification reads are recipient-private, hide dangling entities, paginate, and mark read through the normal command path',async()=>{
 const h=await harness();try{
  await h.repo.transact(current=>{const state=structuredClone(current);state.automation=emptyAutomationState();
   state.automation.notifications.push(
    {id:'note_a',recipientId:'alice',ruleId:'rule',occurrenceId:'occ',subjectKey:'task:task1',title:'A',summary:'Visible unread',href:'/tasks?task=task1',severity:'REMINDER',createdAt:'2026-09-19T03:00:00.000Z',readAt:null,version:1},
    {id:'note_b',recipientId:'alice',ruleId:'rule',occurrenceId:'occ',subjectKey:'task:task2',title:'B',summary:'Visible read',href:'/tasks?task=task2',severity:'ESCALATION',createdAt:'2026-09-19T02:00:00.000Z',readAt:'2026-09-19T02:30:00.000Z',version:2},
    {id:'note_other',recipientId:'bob',ruleId:'rule',occurrenceId:'occ',subjectKey:'task:task2',title:'Private',summary:'Other recipient',href:'/tasks?task=task2',severity:'REMINDER',createdAt:'2026-09-19T04:00:00.000Z',readAt:null,version:1},
    {id:'note_missing',recipientId:'alice',ruleId:'rule',occurrenceId:'occ',subjectKey:'task:missing',title:'Missing',summary:'Dangling',href:'/tasks?task=missing',severity:'REMINDER',createdAt:'2026-09-19T05:00:00.000Z',readAt:null,version:1}
   );return {state,result:null};});
  const alice=h.client();await alice.login('alice');
  const first=await alice.request('/api/notifications?limit=1');assert.equal(first.status,200);assert.equal(first.data.items.length,1);assert.equal(first.data.items[0].id,'note_a');assert.equal(first.data.unreadCount,1);assert.equal(first.data.nextCursor,'note_a');
  const second=await alice.request('/api/notifications?limit=10&cursor=note_a');assert.deepEqual(second.data.items.map((row:{id:string})=>row.id),['note_b']);
  const unread=await alice.request('/api/notifications?unread=true&limit=10');assert.deepEqual(unread.data.items.map((row:{id:string})=>row.id),['note_a']);
  assert.equal((await alice.request('/api/notifications?recipientId=bob')).status,400);
  const marked=await alice.request('/api/commands','POST',envelope({type:'MARK_NOTIFICATION_READ',id:'note_a',version:1} as any));assert.equal(marked.status,200);
  assert.equal((await alice.request('/api/notifications?unread=true&limit=10')).data.unreadCount,0);
 }finally{await h.close();}
});

test('internal Google Group reconciliation requires cron authority and runs only when Google Groups are authoritative',async()=>{
 const state=fixture();state.provisioning={mode:'GOOGLE_GROUP',version:1,updatedAt:'2026-09-19T03:00:00.000Z',updatedBy:'pm',scimTokenHashes:[],assignments:[],deprovisions:[],users:[],groupMappings:[]};const repo=new Repository(new MemoryStore(state)),cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'provisioning-http-secret-longer-than-32-characters',googleClientId:'test',workspaceId:'workspace-test',cronSecret:'cron-test-secret'};
 let syncs=0;const handler=createApiHandler(cfg,repo,undefined,undefined,undefined,{}, {googleGroups:{sync:async()=>{syncs++;return {groups:1,members:2,assignments:2};}} as any});
 const server=createServer((req,res)=>{void handler(req,res);});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const call=(headers:Record<string,string>={})=>fetch(cfg.origin+'/api/internal/provisioning/google-groups/sync',{headers});
 try{
  assert.equal((await call()).status,401);assert.equal(syncs,0);
  assert.equal((await call({Origin:'https://evil.invalid',Authorization:'Bearer cron-test-secret'})).status,403);assert.equal(syncs,0);
  const run=await call({Authorization:'Bearer cron-test-secret'});assert.equal(run.status,200);assert.deepEqual((await run.json()).run,{groups:1,members:2,assignments:2});assert.equal(syncs,1);
  await repo.transact(current=>{const next=structuredClone(current);next.provisioning!.mode='MANUAL';return {state:next,result:null};});const skipped=await call({Authorization:'Bearer cron-test-secret'});assert.equal(skipped.status,200);assert.equal((await skipped.json()).skipped,true);assert.equal(syncs,1);
 }finally{await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});}
});

test('internal automation tick requires server cron authority and accepts Vercel GET plus specified POST transport',async()=>{
 const repo=new Repository(new MemoryStore(fixture())),cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'automation-http-secret-longer-than-32-characters',googleClientId:'test',workspaceId:'workspace-test',cronSecret:'cron-test-secret'};
 let ticks=0;const runtime={tick:async()=>{ticks++;return {id:'run_'+ticks,startedAt:'2026-09-19T03:00:00.000Z',finishedAt:'2026-09-19T03:00:00.000Z',rulesEvaluated:0,subjectsMatched:0,occurrencesCreated:0,notificationsCreated:0,outboxCreated:0,resolved:0,status:'COMPLETED' as const,errorCode:null};}};
 const handler=createApiHandler(cfg,repo,undefined,undefined,undefined,{}, {automationRuntime:runtime});
 const server=createServer((req,res)=>{void handler(req,res);});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const call=(method:'GET'|'POST',headers:Record<string,string>={})=>fetch(cfg.origin+'/api/internal/automation/tick',{method,headers});
 try{
  assert.equal((await call('POST')).status,401);
  assert.equal((await call('POST',{Origin:'https://evil.invalid',Authorization:'Bearer cron-test-secret'})).status,403);
  const post=await call('POST',{Authorization:'Bearer cron-test-secret'});assert.equal(post.status,200);assert.equal((await post.json()).run.status,'COMPLETED');
  const get=await call('GET',{Authorization:'Bearer cron-test-secret'});assert.equal(get.status,200);assert.equal((await get.json()).run.status,'COMPLETED');
  assert.equal(ticks,2);
 }finally{await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});}
});
