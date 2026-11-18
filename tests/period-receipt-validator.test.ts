import test from 'node:test';
import assert from 'node:assert/strict';
import {eligiblePeriodRejection,validatePeriodReceipt} from '../server/period-receipt-validator.ts';

const old={hash:'a'.repeat(64),action:'SAVE_KPI_MEASUREMENT',cycleId:'cycle-a',result:{id:'cycle-a',version:2}};
const binding={version:1,commandHash:'b'.repeat(64)};

test('valid legacy and bound receipts remain distinct and are cloned',()=>{
 const legacy=validatePeriodReceipt(old),success=validatePeriodReceipt({...old,binding});
 const rejection=validatePeriodReceipt({hash:old.hash,action:old.action,cycleId:old.cycleId,binding,rejection:{code:'CONFLICT',status:409}});
 assert.deepEqual(legacy,old);assert.deepEqual(success,{...old,binding});
 assert.equal('binding' in legacy,false);assert.equal('rejection' in rejection,true);
 assert.notEqual(legacy,old);assert.notEqual(success.binding,binding);
});

test('corrupt or ambiguous receipts never become terminal evidence',()=>{
 const rejected={hash:old.hash,action:old.action,cycleId:old.cycleId,binding,rejection:{code:'CONFLICT',status:409}};
 for(const receipt of [null,[],{}, {...old,hash:'x'.repeat(64)},{...old,action:'SYNTHETIC'},
  {...old,cycleId:'wrong space'}, {...old,result:{id:'other',version:2}},{...old,result:{id:'cycle-a',version:0}},
  {...old,result:{id:'cycle-a',version:2,extra:true}},{...old,binding:{...binding,version:2}},
  {...old,binding:{...binding,commandHash:'A'.repeat(64)}},{...rejected,binding:undefined},
  {...rejected,rejection:{code:'FORBIDDEN',status:403}},{...rejected,rejection:{code:'CONFLICT',status:400}},
  {...rejected,rejection:{code:'CONFLICT',status:409,snapshot:'private'}}, {...rejected,result:old.result}, {...old,extra:true}]){
  assert.throws(()=>validatePeriodReceipt(receipt),/RECEIPT_CORRUPT/);
 }
});

test('only whitelisted exact business code and status pairs are eligible',()=>{
 assert.deepEqual(eligiblePeriodRejection('VALIDATION',400),{code:'VALIDATION',status:400});
 assert.deepEqual(eligiblePeriodRejection('CONFLICT',409),{code:'CONFLICT',status:409});
 assert.deepEqual(eligiblePeriodRejection('INVALID_STATE',409),{code:'INVALID_STATE',status:409});
 for(const [code,status] of [['FORBIDDEN',403],['CONFLICT',400],['READ_ONLY',503],['VALIDATION','400']]){
  assert.equal(eligiblePeriodRejection(code,status),null);
 }
});
