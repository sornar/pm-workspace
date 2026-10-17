import test from 'node:test';
import assert from 'node:assert/strict';
import {searchWorkspace} from '../src/domain/search.ts';
import type {KpiRow} from '../server/kpi-store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {fixture,task} from './fixtures.ts';
import {httpHarness} from './http-harness.ts';
const kpi=(id:number,name:string):KpiRow=>({id,name,team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:10,unit:'%',owner:'Operational owner',rating_grade:3,start_date:'2026-01-01',end_date:'2026-12-31',sort_order:0,smart:{},rating_criteria:{},remark:'hidden-comment-secret'});

test('global KPI and PM matches share exact, prefix and substring ranking before the final limit',()=>{
 const s=fixture();s.tasks=[task('task-alpha','alice',{title:'Alpha delivery'}),task('task-contains','alice',{title:'Review Alpha'})];
 const rows=searchWorkspace(s,s.members[0],'alpha',2,[kpi(101,'Alpha')]);
 assert.deepEqual(rows.map(row=>[row.kind,row.title]),[['kpi','Alpha'],['task','Alpha delivery']]);
 assert.equal(rows[0].href,'/outcomes?kpi=101');
 assert.equal(rows[0].id,'101');
 assert.equal(searchWorkspace(s,s.members[0],'hidden-comment-secret',20,[kpi(101,'Alpha')]).length,0);
});

test('numeric KPI ID is searchable without conflating an identically named task result',()=>{
 const s=fixture();s.tasks=[task('101','alice',{title:'101'})];
 const rows=searchWorkspace(s,s.members[0],'101',20,[kpi(101,'Outcome')]);
 assert.deepEqual(new Set(rows.map(row=>row.kind)),new Set(['task','kpi']));
});

test('authenticated search includes current KPI results without widening its public payload',async()=>{
 const kpis=new DemoKpiStore();await kpis.save([kpi(101,'Searchable Delivery KPI')]);
 const h=await httpHarness({kpis});try{
  const alice=h.client();await alice.login('alice');
  const result=await alice.request('/api/search?q=Searchable');
  assert.equal(result.status,200);
  assert.equal(result.data.items[0].kind,'kpi');
  assert.equal(result.data.items[0].href,'/outcomes?kpi=101');
  assert.deepEqual(Object.keys(result.data.items[0]).sort(),['href','id','kind','subtitle','title']);
  assert.equal(JSON.stringify(result.data).includes('hidden-comment-secret'),false);
 }finally{await h.close();}
});
