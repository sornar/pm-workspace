import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {MemoryStore,FileStore,Repository} from '../server/store.ts';
import {encodeCell,encodeState,decodeState,planWrites} from '../server/sheets.ts';
import {applyCommand} from '../src/domain/engine.ts';import {fixture,envelope,NOW} from './fixtures.ts';

test('serialized concurrent edits: one success and one stale conflict',async()=>{
 const repo=new Repository(new MemoryStore(fixture()));
 const requests=['First','Second'].map(title=>repo.transact(s=>applyCommand(s,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title}}),NOW)));
 const settled=await Promise.allSettled(requests);
 assert.equal(settled.filter(r=>r.status==='fulfilled').length,1);assert.equal(settled.filter(r=>r.status==='rejected').length,1);
 assert.match((settled.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.message,/CONFLICT/);
 assert.equal((await repo.read()).tasks[0].version,2);
});
test('simultaneous duplicate creates persist exactly once',async()=>{
 const repo=new Repository(new MemoryStore(fixture())),e=envelope({type:'CREATE_TASK',fields:{title:'Only one',workstream:'ALLOCATION',workType:'BAU',estimatedHours:8}},'retry-key');
 const [a,b]=await Promise.all([repo.transact(s=>applyCommand(s,'alice',e,NOW)),repo.transact(s=>applyCommand(s,'alice',e,NOW))]);
 assert.deepEqual(a,b);assert.equal((await repo.read()).tasks.length,3);assert.equal((await repo.read()).activity.length,1);
});
test('failed transaction leaves no changes and does not poison queue',async()=>{
 const repo=new Repository(new MemoryStore(fixture()));
 await assert.rejects(repo.transact(s=>{s.tasks[0].title='Not saved';throw Error('abort');}),/abort/);
 assert.equal((await repo.read()).tasks[0].title,'Sample task');
 await repo.transact(s=>applyCommand(s,'alice',envelope({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:NOW.slice(0,10),workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:''} as any),NOW));
 await repo.transact(s=>applyCommand(s,'alice',envelope({type:'TRANSITION_TASK',id:'task1',version:1,status:'DONE'}),NOW));
 assert.equal((await repo.read()).tasks[0].status,'DONE');
});
test('local demo persists across repository instances',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pm-test-'));try {
  const path=join(dir,'demo.json'),repo=new Repository(new FileStore(path,fixture));
  await repo.transact(s=>applyCommand(s,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Persisted'}}),NOW));
  const restored=new Repository(new FileStore(path,fixture));assert.equal((await restored.read()).tasks[0].title,'Persisted');
  assert.equal(JSON.parse(await readFile(path,'utf8')).tasks[0].title,'Persisted');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('Sheets cells preserve untrusted formula-like text as literal string values',()=>{
 assert.deepEqual(encodeCell('=IMPORTXML("https://evil.invalid")'),{userEnteredValue:{stringValue:'=IMPORTXML("https://evil.invalid")'}});
 assert.deepEqual(encodeCell(true),{userEnteredValue:{boolValue:true}});assert.deepEqual(encodeCell(2),{userEnteredValue:{numberValue:2}});
});
test('all six Sheets tables round-trip and survive row sorting',()=>{
 const state=fixture(),tables=encodeState(state);assert.equal(Object.keys(tables).length,6);
 assert.deepEqual(decodeState(tables),state);
 tables.Tasks=[tables.Tasks[0],...tables.Tasks.slice(1).reverse()];
 assert.equal(decodeState(tables).tasks[0].id,'task2');
});
test('invalid headers, duplicate primary keys, internal blank rows fail closed',()=>{
 const tabs=encodeState(fixture());tabs.Tasks[0][0]='wrong';assert.throws(()=>decodeState(tabs),/SCHEMA/);
 const dupe=encodeState(fixture());dupe.Tasks.push(dupe.Tasks[1]);assert.throws(()=>decodeState(dupe),/SCHEMA/);
 const gap=encodeState(fixture());gap.Tasks.splice(2,0,[]);assert.throws(()=>decodeState(gap),/SCHEMA/);
});
test('mutation and audit event use one atomic batch plan with deterministic row coordinates',()=>{
 const before=fixture(),after=applyCommand(before,'alice',envelope({type:'CREATE_TASK',fields:{title:'Atomic',workstream:'ORDERING',workType:'BAU',estimatedHours:8}}),NOW).state;
 const meta=Object.fromEntries(Object.keys(encodeState(before)).map((tab,i)=>[tab,{sheetId:i,rowCount:1000}]));
 const batch=planWrites(before,after,meta) as {updateCells?:{range:{sheetId:number;startRowIndex:number}}}[];
 assert.equal(batch.filter(r=>r.updateCells).length,2);
 assert.ok(batch.some(r=>r.updateCells?.range.sheetId===meta.Tasks.sheetId));
 assert.ok(batch.some(r=>r.updateCells?.range.sheetId===meta.ActivityLog.sheetId));
 assert.deepEqual(planWrites(before,after,meta),batch);
});

// Transport doubles test persistence semantics without claiming a live Google connection.
test('uncertain Sheet write pauses later writes but still permits reading',async()=>{
 const {SheetsStore}=await import('../server/sheets.ts');let writes=0;
 const before=fixture(),after=applyCommand(before,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Changed'}}),NOW).state;
 const meta=Object.fromEntries(Object.keys(encodeState(before)).map((tab,i)=>[tab,{sheetId:i,rowCount:1000}]));
 const store=new SheetsStore({readTables:async()=>encodeState(before),metadata:async()=>meta,batchWrite:async()=>{writes++;throw Error('Response lost');}});
 await assert.rejects(store.save(before,after),/WRITE_UNCERTAIN/);
 await assert.rejects(store.save(before,after),/WRITE_UNCERTAIN/);
 assert.equal(writes,1);assert.deepEqual(await store.load(),before);
});
test('lost write response can reconcile through the durable request ledger without another write',async()=>{
 const {SheetsStore}=await import('../server/sheets.ts');let state=fixture(),writes=0;
 const cmd=envelope({type:'CREATE_TASK',fields:{title:'One durable record',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'uncertain-create');
 const expected=applyCommand(state,'alice',cmd,NOW);
 const meta=Object.fromEntries(Object.keys(encodeState(state)).map((tab,i)=>[tab,{sheetId:i,rowCount:1000}]));
 const repo=new Repository(new SheetsStore({readTables:async()=>encodeState(state),metadata:async()=>meta,batchWrite:async()=>{writes++;state=expected.state;throw Error('Reply dropped after commit');}}));
 await assert.rejects(repo.transact(s=>applyCommand(s,'alice',cmd,NOW)),/WRITE_UNCERTAIN/);
 assert.deepEqual(await repo.transact(s=>applyCommand(s,'alice',cmd,NOW)),expected.result);
 assert.equal(writes,1);assert.equal((await repo.read()).tasks.filter(t=>t.title==='One durable record').length,1);
});
