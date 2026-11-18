import test from 'node:test';import assert from 'node:assert/strict';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {taskParents,projectTaskGroups} from '../src/domain/task-hierarchy.ts';
import {encodeState,decodeState} from '../server/sheets.ts';
import {fixture,envelope} from './fixtures.ts';
const sub=(parentId='task1',parentVersion=1)=>envelope({type:'CREATE_SUBTASK',parentId,parentVersion,fields:{title:'Child',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:4}});
test('subtasks inherit project, preserve parent, replay safely, and survive Sheets roundtrip',()=>{
 let state=fixture();const project=applyCommand(state,'pm',envelope({type:'CREATE_PROJECT',fields:{title:'Project A',ownerId:'pm'}}));
 state=applyCommand(project.state,'pm',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{projectId:project.result.id}})).state;
 const request=sub('task1',2),result=applyCommand(state,'alice',request);const child=result.state.tasks.at(-1)!;
 assert.equal(child.projectId,project.result.id);assert.deepEqual(result.state.tasks[0],state.tasks[0]);
 assert.equal(publicData(result.state).tasks.at(-1)?.parentTaskId,'task1');assert.deepEqual(applyCommand(result.state,'alice',request).state,result.state);
 const nested=applyCommand(result.state,'alice',sub(child.id));assert.equal(taskParents(nested.state).get(nested.result.id),child.id);
 const tables=encodeState(nested.state);tables.ActivityLog=[tables.ActivityLog[0],...tables.ActivityLog.slice(1).reverse()];
 assert.deepEqual(publicData(decodeState(tables)).tasks,publicData(nested.state).tasks);
 const withActual=applyCommand(result.state,'alice',envelope({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:'2026-09-12',workType:'BAU',taskId:child.id,entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:''} as any),'2026-09-12T03:00:00.000Z').state;
 const closed=applyCommand(withActual,'alice',envelope({type:'TRANSITION_TASK',id:child.id,version:1,status:'DONE'}));
 assert.equal(closed.state.tasks[0].status,state.tasks[0].status);
});
test('subtask permissions, stale parents, closed parents and project consistency are enforced',()=>{
 assert.throws(()=>applyCommand(fixture(),'bob',sub()),/FORBIDDEN/);assert.throws(()=>applyCommand(fixture(),'alice',sub('missing')),/NOT_FOUND/);
 assert.throws(()=>applyCommand(fixture(),'alice',sub('task1',99)),/CONFLICT/);
 const closed=fixture();closed.tasks[0].status='DONE';assert.throws(()=>applyCommand(closed,'alice',sub()),/VALIDATION/);
 const command=sub();if(command.command.type==='CREATE_SUBTASK')command.command.fields.projectId='wrong';assert.throws(()=>applyCommand(fixture(),'alice',command),/VALIDATION/);
 const created=applyCommand(fixture(),'alice',sub());
 for(const id of ['task1',created.result.id])assert.throws(()=>applyCommand(created.state,'pm',envelope({type:'UPDATE_TASK',id,version:1,patch:{projectId:'other'}})),/VALIDATION/);
 const invalid=structuredClone(created.state);invalid.activity.at(-1)!.changes.parentId=created.result.id;assert.throws(()=>taskParents(invalid),/TASK_HIERARCHY/);
});
test('grouping orders parents before children and never adds tasks excluded by filters',()=>{
 const state=applyCommand(fixture(),'alice',sub()).state,data=publicData(state),child=data.tasks.at(-1)!;
 const grouped=projectTaskGroups([child,data.tasks[0]],data);assert.deepEqual(grouped[0].tasks.map(t=>t.id),['task1',child.id]);
 assert.deepEqual(projectTaskGroups([child],data)[0].tasks.map(t=>t.id),[child.id]);
});
