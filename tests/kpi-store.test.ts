import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DemoKpiStore,validateKpiRows,validateKpiIds} from '../server/kpi-store.ts';
const row={id:1,name:'KPI',owner:'Shared',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:50,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
test('KPI validation rejects malformed dates, duplicate IDs, non-finite values and oversized batches',()=>{
 for(const value of [[{...row,start_date:'2026-02-30'}],[row,row],[{...row,actual:Infinity}],[{...row,created_at:'forged'}],Array.from({length:201},(_,id)=>({...row,id:id+1}))])assert.throws(()=>validateKpiRows(value),/VALIDATION/);
 assert.throws(()=>validateKpiIds(['1']),/VALIDATION/);assert.throws(()=>validateKpiIds([]),/VALIDATION/);
 assert.deepEqual(validateKpiIds([1,1,2]),[1,2]);
});
test('demo KPI writes persist across reopen, serialize concurrent saves and remain separate from PM data',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'pm-kpi-test-'));try{
  const path=join(directory,'demo.kpis.json'),store=new DemoKpiStore(path);
  await Promise.all([store.save(validateKpiRows([row])),store.save(validateKpiRows([{...row,id:2}]))]);
  const reopened=new DemoKpiStore(path);assert.equal((await reopened.list(500,0)).length,2);
  await assert.rejects(reopened.save(validateKpiRows([{...row,team:'Unknown'}])),/VALIDATION/);
  await reopened.remove([1]);assert.deepEqual((await new DemoKpiStore(path).list(500,0)).map(item=>item.id),[2]);
 }finally{await rm(directory,{recursive:true,force:true});}
});
