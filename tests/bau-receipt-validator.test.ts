import test from 'node:test';
import assert from 'node:assert/strict';
import {eligibleBauRejection,validateBauReceipt} from '../server/bau-receipt-validator.ts';

const old={hash:'a'.repeat(64),action:'STATE',scheduleId:'schedule-a',result:{id:'schedule-a',version:2}};
const binding={version:1,commandHash:'b'.repeat(64)};
test('BAU validates legacy, bound success and rejection without equating hash versions',()=>{
 assert.deepEqual(validateBauReceipt(old),old);
 assert.deepEqual(validateBauReceipt({...old,binding}),{...old,binding});
 const rejection={hash:old.hash,action:'CONFIRM',scheduleId:old.scheduleId,binding,rejection:{code:'CONFLICT',status:409}};
 assert.deepEqual(validateBauReceipt(rejection),rejection);
 assert.notEqual(validateBauReceipt({...old,binding}),old);
});
test('BAU rejects corrupt, unsupported or ambiguous receipt shapes',()=>{
 const rejection={hash:old.hash,action:'CONFIRM',scheduleId:old.scheduleId,binding,rejection:{code:'CONFLICT',status:409}};
 for(const value of [null,[],{}, {...old,hash:'x'.repeat(64)},{...old,action:'UNKNOWN'},
  {...old,scheduleId:'bad space'},{...old,scheduleId:'schedule-a\n'},{...old,hash:'a'.repeat(64)+'\n'},
  {...old,result:null},{...old,binding:{...binding,version:2}},
  {...old,binding:{...binding,commandHash:'A'.repeat(64)}},{...rejection,binding:undefined},
  {...rejection,rejection:{code:'TOKEN_EXPIRED',status:409}},{...rejection,rejection:{code:'CONFLICT',status:400}},
  {...rejection,result:old.result},{...old,extra:'unexpected'}])assert.throws(()=>validateBauReceipt(value),/RECEIPT_CORRUPT/);
});
test('BAU rejection eligibility excludes token, authorization and infrastructure failures',()=>{
 assert.deepEqual(eligibleBauRejection('VALIDATION',400),{code:'VALIDATION',status:400});
 assert.deepEqual(eligibleBauRejection('CONFLICT',409),{code:'CONFLICT',status:409});
 for(const [code,status] of [['TOKEN_EXPIRED',409],['TOKEN_INVALID',400],['FORBIDDEN',403],['READ_ONLY',503],['CONFLICT',400]])
  assert.equal(eligibleBauRejection(code,status),null);
});
