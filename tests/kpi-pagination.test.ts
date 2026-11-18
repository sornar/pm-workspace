import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore,type KpiRow} from '../server/kpi-store.ts';
import {kpiPage} from '../server/kpi-read.ts';

function row(id:number,team_id:string,sort_order:number):KpiRow {
 return {id,name:`KPI ${id}`,owner:'Owner',team:team_id==='MASTER_ORDER_ALLOCATION'?'MASTER&ORDER ALLOCATION':'DATA&REPORT',team_id,workstream_id:null,target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order,smart:{},rating_criteria:{}} as KpiRow;
}

test('KPI list applies Team visibility before offset pagination',async()=>{
 const store=new DemoKpiStore();
 const hidden=Array.from({length:500},(_,index)=>row(1000+index,'DATA_REPORT',index));
 const visible=row(2000,'MASTER_ORDER_ALLOCATION',500);
 await store.transaction(tx=>tx.put([...hidden,visible]));
 const teamIds=new Set(['MASTER_ORDER_ALLOCATION']);
 const first=await kpiPage(store,500,0,teamIds);
 assert.deepEqual(first.map(value=>value.id),[2000]);
 const second=await kpiPage(store,500,1,teamIds);
 assert.deepEqual(second,[]);
});
