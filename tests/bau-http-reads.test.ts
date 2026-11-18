import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
import {fixture} from './fixtures.ts';

const root='/api/recurring-bau',teamId='MASTER_ORDER_ALLOCATION';
const definition=(id='read-schedule')=>({id,teamId,ownerId:'alice',task:{title:'Read-only preview',description:'Synthetic test',
 workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
 rule:{kind:'DAILY',anchor:'2026-01-01',interval:1},dueRule:{kind:'CALENDAR_DAYS',offset:4}});
async function setup(){
 const state=fixture(),store=new MemoryBauStore(state,'http-read-fixture');
 const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'http-read-fixture-secret-at-least-32bytes',googleClientId:''};
 const service=new BauService(store,cfg.secret),repository=new Repository(new MemoryStore(state));
 const handler=createApiHandler(cfg,repository,undefined,undefined,undefined,{log:()=>{}},{recurringBau:service});
 const server=createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const sessions=Object.fromEntries(state.members.map(actor=>[actor.id,issueSession(actor,cfg.secret)]));
 const request=(path:string,actor='pm',payload?:unknown,csrf=true)=>fetch(cfg.origin+path,{
  method:payload===undefined?'GET':'POST',headers:{Origin:cfg.origin,'Content-Type':'application/json',
   Cookie:'pm_session='+sessions[actor].token,...(csrf?{'X-CSRF-Token':sessions[actor].claims.csrf}:{})},
  ...(payload===undefined?{}:{body:JSON.stringify(payload)})});
 return {request,service,store,close:()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}

test('BA1 HTTP editor context, list filters and paged occurrence preview expose scoped reference DTOs',async()=>{
 const h=await setup();try{
  const context=await h.request(root+'/context?teamId='+teamId);
  assert.equal(context.status,200,await context.clone().text());
  assert.equal((await context.json()).capabilities.manage,true);
  assert.equal(context.headers.get('cache-control'),'no-store');
  await h.service.saveSchedule('pm','read-create-001',definition());
  await h.service.setStatus('pm','read-active-001','read-schedule',1,'ACTIVE');
  await h.service.saveSchedule('pm','read-create-002',definition('other-schedule'));
  const list=await h.request(root+'?status=ACTIVE&teamId='+teamId+'&ownerId=alice&workstream=MASTER_DATA&limit=1&offset=0');
  assert.equal(list.status,200,await list.clone().text());const body=await list.json();
  assert.equal(body.total,1);assert.equal(body.items[0].title,'Read-only preview');
  const detail=await h.request(root+'/read-schedule');
  assert.equal(detail.status,200);assert.equal((await detail.json()).definition.id,'read-schedule');
  const history=await h.request(root+'/read-schedule/history?limit=1&offset=0');
  assert.equal(history.status,200);const versions=await history.json();
  assert.equal(versions.total,2);assert.deepEqual(versions.items.map((row:{version:number})=>row.version),[2]);
  assert.equal((await h.request(root+'/read-schedule/history?ownerId=alice')).status,400);
  const window='?start=2026-01-01&endExclusive=2027-01-01';
  const first=await h.request(root+'/read-schedule/preview'+window);
  assert.equal(first.status,200);const page=await first.json();
  assert.equal(page.items.length,12);assert.equal(page.nextCursor,'2026-01-12');
  const second=await h.request(root+'/read-schedule/preview'+window+'&limit=12&after='+page.nextCursor);
  assert.equal(second.status,200);assert.equal((await second.json()).items[0].originalRecurrenceId,'2026-01-13');
  for(const query of ['limit=101','limit=1.5','offset=-1','status=UNKNOWN','limit=1&limit=2'])
   assert.equal((await h.request(root+'?'+query)).status,400,query);
  assert.equal((await h.request(root+'/read-schedule/preview'+window+'&limit=0')).status,400);
  const bootstrap=await (await h.request('/api/bootstrap')).json();
  assert.equal(bootstrap.features.recurringBau,true);
 }finally{await h.close();}
});

test('BA1 HTTP draft and Future previews require CSRF and never create records or Tasks',async()=>{
 const h=await setup();try{
  const payload={definition:definition(),window:{start:'2026-10-01',endExclusive:'2026-11-01'}};
  const before=await h.store.read(draft=>draft);
  assert.equal((await h.request(root+'/definition-preview','pm',payload,false)).status,403);
  assert.equal((await h.request(root+'/definition-preview','alice',payload)).status,403);
  const preview=await h.request(root+'/definition-preview','pm',payload);
  assert.equal(preview.status,200,await preview.clone().text());const body=await preview.json();
  assert.equal(body.sourceState,'DRAFT_PREVIEW');assert.equal(body.items.length,12);
  assert.equal(body.token,undefined);assert.ok(body.items.every((row:{canConfirm:boolean})=>!row.canConfirm));
  assert.deepEqual(await h.store.read(draft=>draft),before);
  assert.equal((await h.request(root+'/definition-preview','pm',{...payload,extra:true})).status,400);
  assert.equal((await h.request(root+'/definition-preview','pm',{...payload,window:{...payload.window,extra:true}})).status,400);
  await h.service.saveSchedule('pm','future-http-create',definition());
  await h.service.setStatus('pm','future-http-active','read-schedule',1,'ACTIVE');
  const current=await h.store.read(draft=>draft);
  const future={version:2,effectiveFrom:'2026-10-01',changes:{dueRule:{kind:'CALENDAR_DAYS',offset:2}},window:payload.window};
  assert.equal((await h.request(root+'/read-schedule/future-preview','pm',future,false)).status,403);
  const result=await h.request(root+'/read-schedule/future-preview','pm',future);
  assert.equal(result.status,200,await result.clone().text());assert.equal((await result.json()).version,2);
  assert.deepEqual(await h.store.read(draft=>draft),current);
  h.store.mutateState(state=>{state.members.find(member=>member.id==='pm')!.googleSub='rebound';});
  assert.equal((await h.request(root+'/context?teamId='+teamId)).status,403);
  assert.equal((await h.request(root+'/read-schedule')).status,403);
  assert.equal((await h.request(root+'/definition-preview','pm',payload)).status,403);
 }finally{await h.close();}
});

test('BA1 empty occurrence window still reports blocked current references',async()=>{
 const h=await setup();try{
  const bounded={...definition(),rule:{kind:'DAILY',anchor:'2026-01-01',interval:1,count:1}};
  await h.service.saveSchedule('pm','empty-read-create',bounded);
  h.store.mutateState(state=>{state.members.find(member=>member.id==='alice')!.active=false;});
  const page=await h.service.preview('pm','read-schedule',{start:'2026-10-01',endExclusive:'2026-11-01'});
  assert.equal(page.items.length,0);assert.equal(page.sourceState,'BLOCKED');
 }finally{await h.close();}
});
