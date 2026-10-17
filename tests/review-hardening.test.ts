import test from 'node:test';import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';import {STATUSES,type State} from '../src/domain/model.ts';
import {canTransition} from '../src/domain/transitions.ts';import {fixture,envelope,NOW} from './fixtures.ts';
test('every task transition honors review and terminal-state policy',()=>{
 for(const from of STATUSES)for(const to of STATUSES)for(const review of [true,false])for(const role of ['PM','MEMBER'] as const){
  const expected=(!['DONE','CANCELLED'].includes(from)||['NOT_STARTED','IN_PROGRESS'].includes(to))&&!(review&&to==='DONE')&&!(!review&&to==='IN_REVIEW')&&!(review&&to==='CANCELLED'&&role==='MEMBER');
  assert.equal(canTransition(from,to,review,role),expected,`${role} ${review} ${from} -> ${to}`);
  const state=fixture();state.tasks[0].status=from;state.tasks[0].requiresReview=review;state.fte.actualEntries.push({id:'transition-actual',memberId:'alice',workDate:NOW.slice(0,10),workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:1,note:'',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
  const run=()=>applyCommand(state,role==='PM'?'pm':'alice',envelope({type:'TRANSITION_TASK',id:'task1',version:1,status:to}),NOW);
  if(expected)assert.doesNotThrow(run);else assert.throws(run);
 }
});
test('link editing does not stale peer content; opposing stale relationship edit conflicts',()=>{
 const before=fixture();const linked=applyCommand(before,'alice',envelope({type:'SET_LINKS',id:'task1',version:1,taskIds:['task2'],expectedTaskIds:[]}),NOW).state;
 assert.deepEqual(linked.tasks,before.tasks);
 assert.doesNotThrow(()=>applyCommand(linked,'bob',envelope({type:'UPDATE_TASK',id:'task2',version:1,patch:{title:'Still editable'}}),NOW));
 assert.throws(()=>applyCommand(linked,'bob',envelope({type:'SET_LINKS',id:'task2',version:1,taskIds:[],expectedTaskIds:[]}),NOW),/CONFLICT/);
});
test('final active workstream cannot be disabled',()=>{
 let state=fixture();for(const id of ['MASTER_DATA','ORDERING'])state=applyCommand(state,'pm',envelope({type:'SET_WORKSTREAM_ACTIVE',id,version:1,active:false}),NOW).state;
 assert.throws(()=>applyCommand(state,'pm',envelope({type:'SET_WORKSTREAM_ACTIVE',id:'ALLOCATION',version:1,active:false}),NOW),/LAST_WORKSTREAM/);
});
function projectState():State{const state=fixture();state.projects.push({id:'p1',title:'Project',description:'',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW});return state;}
test('suspension blocks open tasks and active projects; closed work is allowed',()=>{
 for(const status of ['NOT_STARTED','IN_PROGRESS','BLOCKED','IN_REVIEW'] as const){const state=fixture();state.tasks[0].status=status;assert.throws(()=>applyCommand(state,'pm',envelope({type:'UPDATE_MEMBER',id:'alice',version:1,active:false}),NOW),/OPEN_WORK/);}
 const state=projectState();state.tasks[0].status='DONE';assert.throws(()=>applyCommand(state,'pm',envelope({type:'UPDATE_MEMBER',id:'alice',version:1,active:false}),NOW),/OPEN_WORK/);
 state.projects[0].archived=true;assert.doesNotThrow(()=>applyCommand(state,'pm',envelope({type:'UPDATE_MEMBER',id:'alice',version:1,active:false}),NOW));
});
test('archive rejects active tasks but accepts completed or cancelled work',()=>{
 const state=projectState();state.tasks[0].projectId='p1';
 assert.throws(()=>applyCommand(state,'pm',envelope({type:'ARCHIVE_PROJECT',id:'p1',version:1,archived:true}),NOW),/OPEN_WORK/);
 state.tasks[0].status='CANCELLED';assert.equal(applyCommand(state,'pm',envelope({type:'ARCHIVE_PROJECT',id:'p1',version:1,archived:true}),NOW).state.projects[0].archived,true);
});
