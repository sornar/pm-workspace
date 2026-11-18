import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {PoolClient} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture,member} from './fixtures.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {PostgresKpiStore} from '../server/kpi-store.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';

const scope='test-scope',at='2026-10-09T03:00:00Z',A='MASTER_ORDER_ALLOCATION',B='DEMAND_SUPPLY';
const create=(id:string,team=A,kpiId=101,owner='alice')=>({requestId:'sql-create-'+id,command:{
 type:'CREATE_KPI_CYCLE',id,teamId:team,periodSchemeId:id,month:'2026-10',manifest:[{
  kpiId,definitionVersion:1,title:kpiId===101?'Quality':'Hidden quality',unit:'%',aggregation:'RATIO_OF_SUMS',
  direction:'HIGHER_IS_BETTER',target:'99.5',weightBps:10000,editorIds:[owner],
  slots:[{inputKey:'monthly',required:true,sourceContract:'certified-monthly'}],
 }]}});

test('KP1 HTTP/PostgreSQL: current authority, bounded scoped reads and durable recovery',async t=>{
 const db=await postgresFixture();
 const queries:string[]=[];
 db.pool.on('connect',client=>{
  const execute=client.query;
  client.query=function(this:PoolClient,...args:unknown[]){
   if(typeof args[0]==='string')queries.push(args[0]);
   return Reflect.apply(execute,this,args);
  } as PoolClient['query'];
 });
 let server:ReturnType<typeof createServer>|undefined;
 try{
  for(const [position,id,role] of [[0,'pm','PM'],[1,'alice','MEMBER'],[2,'bob','MEMBER']] as const){
   await db.admin.query('insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$3,$4,$5,$6,true,1,$7)',
    [scope,position,id,id+'@example.invalid','sub-'+id,role,at]);
  }
  for(const [id,team,role] of [['pm',A,'TEAM_PM'],['alice',A,'TEAM_MEMBER'],['bob',B,'TEAM_PM']] as const){
   await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',[scope,'tm-'+id,id,team,role,at,'MANUAL']);
  }
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)',[scope,'ENFORCED',at,'pm']);
  for(const [id,title,team,name] of [[101,'Quality',A,'MASTER&ORDER ALLOCATION'],[202,'Hidden quality',B,'DEMAND&SUPPLY']] as const){
   await db.admin.query('insert into public.kpis(id,name,owner,team,team_id,target,actual,unit,start_date,end_date,smart,sort_order,rating_grade,rating_criteria) values($1,$2,$3,$4,$5,99.5,0,$6,$7,$8,$9,1,3,$9)',[id,title,'Fixture owner',name,team,'%','2026-01-01','2026-12-31','{}']);
  }
  const legacy=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres',scope,db.pool);
  const service=()=>new KpiPeriodService(legacy.periodStore());
  await service().execute('pm',create('visible-a'),at);await service().execute('pm',create('visible-b'),at);
  await service().execute('bob',create('aaa-hidden',B,202,'bob'),at);
  const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'sql-http-test-signing-secret-thirty-two-bytes',googleClientId:''};
  const repo=new Repository(new MemoryStore(fixture()));
  let handler=createApiHandler(cfg,repo,undefined,legacy,undefined,{log:()=>{}},{kpiPeriods:service()});
  server=createServer((req,res)=>{void handler(req,res);});
  await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
  cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const signed=issueSession(member('alice'),cfg.secret);
  const request=(path:string,data?:unknown)=>fetch(cfg.origin+path,{method:data===undefined?'GET':'POST',
   headers:{Cookie:'pm_session='+signed.token,Origin:cfg.origin,'Content-Type':'application/json','X-CSRF-Token':signed.claims.csrf},
   ...(data===undefined?{}:{body:JSON.stringify(data)})});
  await t.test('authorized Team predicates and pagination execute in PostgreSQL, including an empty offset page',async()=>{
   queries.length=0;
   const response=await request('/api/kpi-periods?limit=1&offset=1');assert.equal(response.status,200);
   const page=await response.json();assert.equal(page.total,2);assert.equal(page.items[0].id,'visible-b');
   const empty=await (await request('/api/kpi-periods?limit=1&offset=10')).json();
   assert.equal(empty.total,2);assert.deepEqual(empty.items,[]);
   const selects=queries.filter(sql=>/select.*from pm_workspace\.kpi_period_cycles/i.test(sql));
   assert.ok(selects.some(sql=>/limit/i.test(sql)&&/offset/i.test(sql)&&/team_id/i.test(sql)),
    'SQL must filter authorized Teams and bound the row page, not load every private cycle into the service');
  });
  await t.test('binary ID ordering matches the memory adapter for equal-month pages',async()=>{
   for(const id of ['a-score','Z-score']){const input=create(id);input.command.month='2026-09';await service().execute('pm',input,at);}
   const page=await (await request('/api/kpi-periods?month=2026-09&limit=1&offset=0')).json();
   assert.equal(page.total,2);assert.equal(page.items[0].id,'Z-score');
  });
  const envelope={requestId:'sql-http-save-001',cycleId:'visible-a',command:{type:'SAVE_KPI_MEASUREMENT',version:1,kpiId:101,
   observation:{inputKey:'monthly',sourceKey:'PRIVATE_SQL_SOURCE',numerator:'0',denominator:'100'},
   evidence:{reference:'https://private.invalid/?credential=SQL_SECRET',contentHash:'b'.repeat(64)},attested:true,reason:''}};
  await t.test('real HTTP records zero once and summaries omit private evidence',async()=>{
   const result=await request('/api/kpi-periods/commands',envelope);assert.equal(result.status,200);
   assert.deepEqual(await result.json(),{id:'visible-a',version:2});
   const response=await request('/api/kpi-periods/visible-a');assert.equal(response.headers.get('cache-control'),'no-store');
   const detail=await response.json();assert.equal(detail.rows[0].aggregate.actual,0);assert.equal(detail.rows[0].aggregate.state,'RECORDED');
   assert.doesNotMatch(JSON.stringify(detail),/PRIVATE_SQL_SOURCE|SQL_SECRET|googleSub/);
   handler=createApiHandler(cfg,repo,undefined,legacy,undefined,{log:()=>{}},{kpiPeriods:service()});
   assert.equal((await request('/api/kpi-periods/commands',envelope)).status,200);
   assert.equal((await db.admin.query('select count(*)::int as n from pm_workspace.kpi_period_measurements where scope=$1',[scope])).rows[0].n,1);
  });
  await t.test('private editor and bounded manager catalog traverse the protected HTTP and SQL path',async()=>{
   const editorResponse=await request('/api/kpi-periods/visible-a/editor');assert.equal(editorResponse.status,200);
   assert.equal(editorResponse.headers.get('cache-control'),'no-store');
   const editor=await editorResponse.json();assert.equal(editor.rows[0].slots[0].measurement.observation.numerator,'0');
   assert.doesNotMatch(JSON.stringify(editor),/googleSub|sub-alice|Hidden quality/);
   assert.equal((await request('/api/kpi-periods/catalog?teamId='+A)).status,403);
   const manager=issueSession(member('pm'),cfg.secret);queries.length=0;
   const catalogResponse=await fetch(cfg.origin+'/api/kpi-periods/catalog?teamId='+A+'&limit=1&offset=0',
    {headers:{Cookie:'pm_session='+manager.token}});
   assert.equal(catalogResponse.status,200);assert.equal(catalogResponse.headers.get('cache-control'),'no-store');
   const catalog=await catalogResponse.json();assert.equal(catalog.total,1);assert.deepEqual(catalog.items.map((row:{id:number})=>row.id),[101]);
   assert.deepEqual(catalog.members.map((row:{id:string})=>row.id),['alice','pm']);
   assert.doesNotMatch(JSON.stringify(catalog),/googleSub|sub-pm|example.invalid|Hidden quality/);
   const reads=queries.filter(sql=>/from public\.kpis/i.test(sql));
   assert.ok(reads.some(sql=>/where team_id=\$1.*limit \$2 offset \$3/i.test(sql)));
   assert.ok(reads.every(sql=>!/^select \*/i.test(sql)),'Creation context must select permitted source columns, never legacy raw notes.');
  });
  await t.test('signed subject is compared with current PostgreSQL authority for every endpoint',async()=>{
   await db.admin.query('update pm_workspace.pm_members set "googleSub"=$3 where scope=$1 and id=$2',[scope,'alice','new-subject']);
   for(const path of ['/api/kpi-periods','/api/kpi-periods/visible-a','/api/kpi-periods/visible-a/history','/api/kpi-periods/visible-a/editor','/api/kpi-periods/outcome/sql-http-save-001'])assert.equal((await request(path)).status,403,path);
   assert.equal((await request('/api/kpi-periods/commands',envelope)).status,403);
   await db.admin.query('update pm_workspace.pm_members set "googleSub"=$3 where scope=$1 and id=$2',[scope,'alice','sub-alice']);
  });
  await t.test('maintenance keeps committed recovery, then revocation denies historical outcomes',async()=>{
   await db.admin.query('update pm_workspace.kpi_documents set body=$1 where kind=$2 and id=$3',[JSON.stringify({readOnly:true}),'system','writes']);
   assert.deepEqual(await (await request('/api/kpi-periods/outcome/sql-http-save-001')).json(),{status:'completed',result:{id:'visible-a',version:2}});
   assert.equal((await request('/api/kpi-periods/commands',envelope)).status,200);
   assert.equal((await request('/api/kpi-periods/commands',{requestId:'sql-http-submit',cycleId:'visible-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}})).status,503);
   await db.admin.query('update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id=$2',[scope,'alice']);
   assert.equal((await request('/api/kpi-periods/outcome/sql-http-save-001')).status,403);
   assert.equal((await request('/api/kpi-periods/commands',envelope)).status,403);
  });
 }finally{
  if(server)await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));
  await db.close();
 }
});
