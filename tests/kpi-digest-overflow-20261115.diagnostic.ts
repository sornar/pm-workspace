import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {digest,KpiService} from '../server/kpi-protocol.ts';

// JSON.parse can produce Infinity from a syntactically valid large exponent.
test('an overflowed JSON number must not replay a null-ID import under the same receipt',async()=>{
 const service=new KpiService(new DemoKpiStore()),actor={id:'synthetic',name:'Synthetic',role:'PM'};
 const fields={name:'Synthetic',owner:'Owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:10,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31'};
 const first={type:'previewImport',rows:[{id:JSON.parse('1e400'),fields}]};
 const second={type:'previewImport',rows:[{id:null,fields}]};
 assert.equal(digest(first),digest(second));
 assert.equal((await service.execute(actor,{requestId:'overflow-json-001',command:first})).rows[0].status,'invalid');
 assert.equal((await new KpiService(new DemoKpiStore()).execute(actor,{requestId:'overflow-json-002',command:second})).rows[0].status,'ready');
 await assert.rejects(service.execute(actor,{requestId:'overflow-json-001',command:second}),(error:unknown)=>(error as {code?:string}).code==='IDEMPOTENCY_CONFLICT');
});
