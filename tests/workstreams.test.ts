import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {encodeState,decodeState} from '../server/sheets.ts';
import {FileStore,Repository} from '../server/store.ts';
import {fixture,envelope} from './fixtures.ts';

test('legacy data retains all three workstreams without data migration',()=>{
 const state=fixture();const streams=getWorkstreams(state);
 assert.deepEqual(streams.map(w=>w.id),['MASTER_DATA','ORDERING','ALLOCATION']);
 assert.equal(publicData(state).workstreams.length,3);assert.equal(state.activity.length,0);
});
test('PM creates a group, assigns a task, and renames it without changing task identity or links',()=>{
 const source=fixture();const created=applyCommand(source,'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name:'Customer Service',description:'Customer support'}));
 const id=created.result.id;
 const assigned=applyCommand(created.state,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{workstream:id}})).state;
 const renamed=applyCommand(assigned,'pm',envelope({type:'UPDATE_WORKSTREAM',id,version:1,name:'Customer Experience'})).state;
 assert.deepEqual(renamed.tasks,assigned.tasks);assert.deepEqual(renamed.links,source.links);
 assert.deepEqual(getWorkstreams(renamed).at(-1),{id,teamId:'MASTER_ORDER_ALLOCATION',name:'Customer Experience',description:'Customer support',version:2});
 assert.equal(source.activity.length,0);assert.equal(source.tasks[0].workstream,'MASTER_DATA');
 assert.equal(applyCommand(renamed,'alice',envelope({type:'CREATE_TASK',fields:{title:'New group task',workstream:id,workType:'BAU',estimatedHours:8}})).state.tasks.at(-1)?.workstream,id);
});
test('only PM can create or update groups, including direct API commands',()=>{
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name:'Unauthorized'})),/FORBIDDEN/);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'UPDATE_WORKSTREAM',id:'MASTER_DATA',version:1,name:'Unauthorized'})),/FORBIDDEN/);
});
test('group names validate duplicates, blanks, lengths, and unknown IDs',()=>{
 for(const name of ['master data',' MASTER   DATA ','ＭＡＳＴＥＲ ＤＡＴＡ'])assert.throws(()=>applyCommand(fixture(),'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name})),/DUPLICATE/);
 for(const name of [' ','x'.repeat(101)])assert.throws(()=>applyCommand(fixture(),'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name})),/VALIDATION/);
 assert.throws(()=>applyCommand(fixture(),'pm',envelope({type:'UPDATE_WORKSTREAM',id:'MASTER_DATA',version:1,name:'Ordering'})),/DUPLICATE/);
 assert.throws(()=>applyCommand(fixture(),'pm',envelope({type:'UPDATE_WORKSTREAM',id:'unknown',version:1,name:'Missing'})),/NOT_FOUND/);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'CREATE_TASK',fields:{title:'Bad group',workstream:'unknown',workType:'BAU',estimatedHours:8}})),/VALIDATION/);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{workstream:'unknown'}})),/VALIDATION/);
});
test('renaming default groups preserves legacy tasks; conflicts and retries are safe',()=>{
 const request=envelope({type:'UPDATE_WORKSTREAM',id:'MASTER_DATA',version:1,name:'Data Management',description:'Master data ownership'});
 const first=applyCommand(fixture(),'pm',request);
 assert.deepEqual(first.state.tasks,fixture().tasks);
 assert.deepEqual(applyCommand(first.state,'pm',request).state,first.state);
 assert.throws(()=>applyCommand(first.state,'pm',envelope({type:'UPDATE_WORKSTREAM',id:'MASTER_DATA',version:1,name:'Stale edit'})),/CONFLICT/);
});
test('custom workstreams persist after FileStore reopen and Sheets roundtrip with reordered audit rows',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pm-workstreams-'));
 try{
  const path=join(dir,'state.json');const repo=new Repository(new FileStore(path,fixture));
  const created=await repo.transact(s=>applyCommand(s,'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name:'Logistics'})));
  await repo.transact(s=>applyCommand(s,'pm',envelope({type:'UPDATE_WORKSTREAM',id:created.id,version:1,name:'Logistics Ops',description:'Delivery'})));
  await repo.transact(s=>applyCommand(s,'alice',envelope({type:'CREATE_TASK',fields:{title:'Deliver',workstream:created.id,workType:'BAU',estimatedHours:8}})));
  const reopened=await new Repository(new FileStore(path,fixture)).read();
  assert.equal(getWorkstreams(reopened).at(-1)?.name,'Logistics Ops');
  const tables=encodeState(reopened);tables.ActivityLog=[tables.ActivityLog[0],...tables.ActivityLog.slice(1).reverse()];
  assert.deepEqual(getWorkstreams(decodeState(tables)),getWorkstreams(reopened));
  assert.deepEqual(decodeState(tables).tasks,reopened.tasks);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('deactivation preserves tasks, blocks new assignments, survives replay, and can be reversed only by PM',()=>{
 const source=fixture();const command={type:'SET_WORKSTREAM_ACTIVE',id:'MASTER_DATA',version:1,active:false} as const;
 assert.throws(()=>applyCommand(source,'alice',envelope(command)),/FORBIDDEN/);
 const request=envelope(command);const off=applyCommand(source,'pm',request).state;
 assert.deepEqual(off.tasks,source.tasks);assert.equal(getWorkstreams(off)[0].active,false);
 assert.deepEqual(applyCommand(off,'pm',request).state,off);
 assert.throws(()=>applyCommand(off,'pm',envelope(command)),/CONFLICT/);
 assert.throws(()=>applyCommand(off,'alice',envelope({type:'CREATE_TASK',fields:{title:'Blocked',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8}})),/VALIDATION/);
 const moved=applyCommand(off,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{workstream:'ORDERING'}})).state;
 assert.throws(()=>applyCommand(moved,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:2,patch:{workstream:'MASTER_DATA'}})),/VALIDATION/);
 const edited=applyCommand(off,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Existing task editable',workstream:'MASTER_DATA'}})).state;
 assert.equal(edited.tasks[0].title,'Existing task editable');
 const renamed=applyCommand(off,'pm',envelope({type:'UPDATE_WORKSTREAM',id:'MASTER_DATA',version:2,name:'Renamed inactive'})).state;
 assert.equal(getWorkstreams(renamed)[0].active,false);
 assert.deepEqual(getWorkstreams(decodeState(encodeState(renamed))),getWorkstreams(renamed));
 const on=applyCommand(renamed,'pm',envelope({type:'SET_WORKSTREAM_ACTIVE',id:'MASTER_DATA',version:3,active:true})).state;
 assert.equal(applyCommand(on,'alice',envelope({type:'CREATE_TASK',fields:{title:'Allowed',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8}})).state.tasks.at(-1)?.workstream,'MASTER_DATA');
});
