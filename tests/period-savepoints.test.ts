import test from 'node:test';
import assert from 'node:assert/strict';
import {memorySavepoint,postgresSavepoint} from '../server/period-savepoints.ts';

test('memory savepoint restores all partial data before reporting a business error',async()=>{
 let state={cycles:['old'],audit:[] as string[],measurements:[] as string[]};
 const savepoint=memorySavepoint(()=>state,value=>{state=value;});
 const rejected=await savepoint(async()=>{state.cycles.push('new');state.audit.push('partial');state.measurements.push('partial');throw Error('business');});
 assert.equal(rejected.ok,false);assert.deepEqual(state,{cycles:['old'],audit:[],measurements:[]});
 const accepted=await savepoint(async()=>{state.cycles.push('committed-to-outer');return 12;});
 assert.deepEqual(accepted,{ok:true,value:12});assert.deepEqual(state.cycles,['old','committed-to-outer']);
});

test('memory clone and restore failures throw rather than report a terminal error',async()=>{
 const unavailable=memorySavepoint(()=>({notCloneable:()=>{}}),()=>{});
 await assert.rejects(unavailable(async()=>true));
 const failedRestore=memorySavepoint(()=>({value:1}),()=>{throw Error('restore-failed');});
 await assert.rejects(failedRestore(async()=>{throw Error('business');}),/restore-failed/);
});

test('postgres savepoint rolls back and releases before reporting callback error',async()=>{
 const calls:string[]=[];
 const savepoint=postgresSavepoint(async sql=>{calls.push(sql);});
 const outcome=await savepoint(async()=>{calls.push('work');throw Error('business');});
 assert.equal(outcome.ok,false);
 assert.deepEqual(calls,['savepoint period_command_work','work','rollback to savepoint period_command_work','release savepoint period_command_work']);
});

test('postgres setup, rollback and release failures propagate as unknown infrastructure outcomes',async()=>{
 for(const phase of ['setup','rollback','release'] as const){
  const signaled:unknown[]=[];
  const savepoint=postgresSavepoint(async sql=>{
   if((phase==='setup'&&sql.startsWith('savepoint '))||(phase==='rollback'&&sql.startsWith('rollback '))||(phase==='release'&&sql.startsWith('release ')))throw Error('broken-'+phase);
  },error=>{signaled.push(error);});
  await assert.rejects(savepoint(async()=>{throw Error('business');}),error=>{
   assert.ok(error instanceof Error);
   assert.equal(signaled.length,1);assert.equal(signaled[0],error);
   const causes=(error as Error & {transactionErrors?:unknown[]}).transactionErrors;
   assert.ok(causes?.some(cause=>cause instanceof Error&&cause.message==='broken-'+phase));
   if(phase!=='setup')assert.ok(causes?.some(cause=>cause instanceof Error&&cause.message==='business'));
   return true;
  });
 }
});

test('nested savepoints are rejected and the helper can be used again after completion',async()=>{
 let state={value:1};
 const savepoint=memorySavepoint(()=>state,value=>{state=value;});
 const result=await savepoint(async()=>{await assert.rejects(savepoint(async()=>1),/nest/i);return 'ok';});
 assert.deepEqual(result,{ok:true,value:'ok'});
 assert.deepEqual(await savepoint(async()=>2),{ok:true,value:2});
});
