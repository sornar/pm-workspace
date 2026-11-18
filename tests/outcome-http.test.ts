import test from 'node:test';
import assert from 'node:assert/strict';
import {httpHarness} from './http-harness.ts';
import {DemoKpiStore,type KpiRow} from '../server/kpi-store.ts';
import {fixture,NOW} from './fixtures.ts';

const kpi:KpiRow={id:101,name:'Delivery outcome',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:70,unit:'%',rating_grade:3,start_date:'2026-01-01',end_date:'2026-12-31',sort_order:0,smart:{},rating_criteria:{}};
class ObservedKpis extends DemoKpiStore {
 failReads=false;gets=0;
 async get(ids:number[]){this.gets++;if(this.failReads)throw Error('dependency secret');return super.get(ids);}
 async list(limit:number,offset:number){if(this.failReads)throw Error('dependency secret');return super.list(limit,offset);}
 async teams(){if(this.failReads)throw Error('dependency secret');return super.teams();}
}
async function harness(){const kpis=new ObservedKpis();await kpis.save([kpi]);const state=fixture();state.projects.push({id:'project1',title:'Project',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW});return {...await httpHarness({state,kpis}),observed:kpis};}
const command=(requestId:string,targetId='task1',targetKind='task',kpiId=101)=>({requestId,command:{type:'LINK_OUTCOME',kpiId,targetKind,targetId}});

test('outcome API authenticates, validates filters and returns narrow KPI data',async()=>{
 const h=await harness();try{
  const alice=h.client();assert.equal((await alice.request('/api/outcomes')).status,401);
  await alice.login('alice');
  const result=await alice.request('/api/outcomes');assert.equal(result.status,200);
  assert.equal(result.data.items[0].kpi.name,kpi.name);assert.equal(result.data.items[0].kpi.owner,undefined);
  for(const query of ['actorId=pm','limit=101','team=a&team=b','kpi=bad'])assert.equal((await alice.request('/api/outcomes?'+query)).status,400,query);
  await alice.request('/api/outcomes?search=private-query-token');
  assert.ok(h.logs.some(entry=>entry.route==='/api/outcomes'));
  assert.equal(JSON.stringify(h.logs).includes('private-query-token'),false);
 }finally{await h.close();}
});

test('outcome writes use ordinary CSRF, ownership and one serialized logical relationship',async()=>{
 const h=await harness();try{
  const alice=h.client(),pm=h.client();await alice.login('alice');await pm.login('pm');
  assert.equal((await alice.request('/api/commands','POST',command('csrf-test'),{'X-CSRF-Token':''})).status,403);
  assert.equal((await alice.request('/api/commands','POST',command('other-task','task2'))).status,403);
  assert.equal((await alice.request('/api/commands','POST',command('other-project','project1','project'))).status,403);
  const raced=await Promise.all([alice.request('/api/commands','POST',command('first-link')),alice.request('/api/commands','POST',command('second-link'))]);
  assert.deepEqual(raced.map(row=>row.status).sort(),[200,409]);
  assert.equal((await h.repo.read()).outcomeLinks?.length,1);
  assert.equal((await pm.request('/api/commands','POST',command('project-link','project1','project'))).status,200);
  const links=(await alice.request('/api/outcomes?task=task1')).data.items[0].links;
  assert.ok(links.some((row:{target:{id:string}})=>row.target?.id==='task1'));
 }finally{await h.close();}
});

test('a committed outcome request replays after KPI deletion or outage without duplicate creation',async()=>{
 const h=await harness();try{
  const alice=h.client();await alice.login('alice');
  const envelope=command('durable-outcome'),first=await alice.request('/api/commands','POST',envelope);assert.equal(first.status,200);
  await h.observed.remove([101]);h.observed.failReads=true;const calls=h.observed.gets;
  const replay=await alice.request('/api/commands','POST',envelope);
  assert.equal(replay.status,200);assert.deepEqual(replay.data,first.data);assert.equal(h.observed.gets,calls);
  assert.equal((await alice.request('/api/commands','POST',command('durable-outcome','task1','task',102))).status,409);
  assert.equal((await h.repo.read()).outcomeLinks?.length,1);
  h.observed.failReads=false;
  const page=await alice.request('/api/outcomes?task=task1');
  assert.equal(page.data.items[0].kpi,null);assert.equal(page.data.items[0].availability,'UNAVAILABLE');
  assert.equal((await alice.request('/api/commands','POST',{requestId:'unlink-orphan',command:{type:'UNLINK_OUTCOME',id:first.data.result.id,version:1}})).status,200);
 }finally{await h.close();}
});

test('KPI read outages reject new links without PM mutation but do not block unrelated commands',async()=>{
 const h=await harness();try{
  const alice=h.client();await alice.login('alice');h.observed.failReads=true;
  const before=await h.repo.read();
  const link=await alice.request('/api/commands','POST',command('new-during-outage'));
  assert.equal(link.status,503);assert.equal(link.data.error.code,'DEPENDENCY_UNAVAILABLE');
  assert.deepEqual(await h.repo.read(),before);
  assert.equal((await alice.request('/api/outcomes')).status,503);
  const update=await alice.request('/api/commands','POST',{requestId:'unrelated-note',command:{type:'ADD_UPDATE',id:'task1',kind:'PROGRESS',message:'Unrelated PM operation'}});
  assert.equal(update.status,200);
  assert.equal(JSON.stringify(h.logs).includes('dependency secret'),false);
 }finally{await h.close();}
});

test('bounded KPI ID lookup is available without locking a write transaction',async()=>{
 const store=new DemoKpiStore();await store.save([kpi]);
 const rows=await store.get([101,999]);assert.deepEqual(rows.map(row=>row.id),[101]);
 rows[0].name='changed outside';assert.equal((await store.get([101]))[0].name,kpi.name);
 await assert.rejects(()=>store.get([0]),/VALIDATION/);
});
