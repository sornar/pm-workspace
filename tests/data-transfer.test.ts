import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCsv,csvText,prepareImport} from '../src/domain/data-transfer.ts';
import {publicData} from '../src/domain/engine.ts';
import {fixture,member} from './fixtures.ts';
const session={actor:member('pm','PM'),csrf:'',mode:'demo' as const};
test('CSV preserves Thai, quotes, commas, newlines and rejects malformed columns',()=>{
 const input=[{title:'งาน, "ใหม่"\nสองบรรทัด',description:'รายละเอียด'}];assert.deepEqual(parseCsv(csvText(['title','description'],input)),input);
 for(const csv of ['a,a\n1,2','a,b\n1','a\n"unfinished','a\n"ok"trailing'])assert.throws(()=>parseCsv(csv));
 assert.match(csvText(['title'],[{title:'=SUM(A1:A2)'}]),/"'=SUM/);
});
test('imports validate each row independently, reject unknown fields and enforce versions',()=>{
 const data=publicData(fixture());const rows=prepareImport('tasks',[{title:'New',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8},{title:'Bad',workstream:'missing',workType:'BAU',estimatedHours:8},{id:'task1',version:0,title:'Stale'},{id:'unknown',title:'Unknown'},{title:'Extra',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8,injected:'no'}],data,session);
 assert.deepEqual(rows.map(r=>r.state),['ready','invalid','invalid','invalid','invalid']);assert.equal(rows[0].command?.type,'CREATE_TASK');
});
test('members can import only their own tasks, preserving review restrictions',()=>{
 const data=publicData(fixture()),alice={...session,actor:member('alice')};
 const rows=prepareImport('tasks',[{id:'task1',version:1,title:'Edited',ownerId:'alice',requiresReview:false},{id:'task2',version:1,title:'Other'},{title:'New',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8,requiresReview:true}],data,alice);
 assert.equal(rows[0].command?.type,'UPDATE_TASK');if(rows[0].command?.type==='UPDATE_TASK')assert.deepEqual(rows[0].command.patch,{title:'Edited'});
 assert.equal(rows[1].state,'invalid');assert.equal(rows[2].state,'invalid');assert.equal(prepareImport('members',[{name:'New',email:'new@example.com'}],data,alice)[0].state,'invalid');
});
test('ENFORCED Team PM import preview follows assigned Team capabilities without gaining workspace admin imports',()=>{
 const data=publicData(fixture()),alice={...session,actor:member('alice')};
 data.access={mode:'ENFORCED',version:2,workspaceAdmin:false,manageableTeamIds:['MASTER_ORDER_ALLOCATION'],memberships:[],projectTeams:[]};
 const taskRow=prepareImport('tasks',[{title:'Scoped',ownerId:'bob',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8,requiresReview:true}],data,alice)[0];
 assert.equal(taskRow.state,'ready');assert.equal(taskRow.command?.type,'CREATE_TASK');
 const workstreamRow=prepareImport('workstreams',[{teamId:'MASTER_ORDER_ALLOCATION',name:'Scoped Ops',description:'Team managed'}],data,alice)[0];
 assert.equal(workstreamRow.state,'ready');assert.equal(workstreamRow.command?.type,'CREATE_WORKSTREAM');
 assert.equal(prepareImport('members',[{name:'Nope',email:'nope@example.com'}],data,alice)[0].state,'invalid');
});
test('unchanged exports do not withdraw reviews; imports cannot approve work',()=>{
 const state=fixture();state.tasks[0].status='IN_REVIEW';const data=publicData(state),t=data.tasks[0];
 const unchanged=prepareImport('tasks',[{id:t.id,version:t.version,title:t.title,workstream:t.workstream,ownerId:t.ownerId,requiresReview:t.requiresReview,status:t.status}],data,session)[0];assert.equal(unchanged.state,'skipped');assert.equal(unchanged.command,undefined);
 assert.equal(prepareImport('tasks',[{id:t.id,version:1,status:'DONE'}],data,session)[0].state,'invalid');
 assert.equal(prepareImport('updates',[{id:t.id,kind:'REVIEW',message:'Approve'}],data,session)[0].state,'invalid');
});
test('subtasks use existing parent ID and version, and invalid relationships fail preview',()=>{
 const data=publicData(fixture());const rows=prepareImport('tasks',[{title:'Child',parentTaskId:'task1',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:4},{title:'Missing parent',parentTaskId:'missing',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:4}],data,session);
 assert.equal(rows[0].command?.type,'CREATE_SUBTASK');if(rows[0].command?.type==='CREATE_SUBTASK')assert.equal(rows[0].command.parentVersion,1);assert.equal(rows[1].state,'invalid');
});
test('duplicate IDs and invalid booleans are visible row errors',()=>{
 const data=publicData(fixture());const rows=prepareImport('tasks',[{id:'task1',version:1,title:'One'},{id:'task1',version:1,title:'Two'},{title:'Bool',workstream:'MASTER_DATA',requiresReview:'yes'}],data,session);assert.equal(rows[0].state,'ready');assert.equal(rows[1].state,'invalid');assert.equal(rows[2].state,'invalid');
});
