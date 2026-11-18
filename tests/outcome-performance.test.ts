import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore,type KpiRow} from '../server/kpi-store.ts';
import {httpHarness} from './http-harness.ts';
import {fixture,task,NOW} from './fixtures.ts';

// A controlled local HTTP guardrail, not a claim about production latency.
test('outcome HTTP pages stay bounded and exclude unrelated private payloads',async t=>{
 const state=fixture();state.tasks=Array.from({length:500},(_,i)=>task('task-'+i,i%2?'alice':'bob',{title:'Delivery '+i}));
 state.outcomeLinks=state.tasks.map((row,i)=>({id:'out-'+i,kpiId:1000+(i%120),targetKind:'task' as const,targetId:row.id,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}));
 const store=new DemoKpiStore();
 const rows:KpiRow[]=Array.from({length:120},(_,i)=>({id:1000+i,name:'KPI '+i,team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,owner:'Private owner text',target:100,actual:50,unit:'%',rating_grade:3,start_date:'2026-01-01',end_date:'2026-12-31',sort_order:i,smart:{specific:'private-smart-text'},rating_criteria:{},remark:'private-note-text'}));
 await store.save(rows);
 const h=await httpHarness({state,kpis:store});
 try{
  const client=h.client();await client.login('pm');await client.request('/api/outcomes?limit=30');
  const samples:number[]=[];
  for(let i=0;i<5;i++){
   const start=performance.now(),result=await client.request('/api/outcomes?limit=30');samples.push(performance.now()-start);
   assert.equal(result.status,200);assert.equal(result.data.items.length,30);assert.equal(result.data.total,120);
   const raw=JSON.stringify(result.data);
   assert.equal(raw.includes('private-note-text'),false);assert.equal(raw.includes('private-smart-text'),false);assert.equal(raw.includes('googleSub'),false);
   assert.deepEqual(Object.keys(result.data).sort(),['items','nextCursor','total']);
  }
  samples.sort((a,b)=>a-b);
  t.diagnostic(JSON.stringify({environment:'local-memory-http',tasks:500,kpis:120,limit:30,samplesMs:samples.map(value=>Number(value.toFixed(2))),medianMs:Number(samples[2].toFixed(2)),guardrailMs:300,withinLocalGuardrail:samples[2]<300}));
 }finally{await h.close();}
});
