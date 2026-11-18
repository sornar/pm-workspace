import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {parseEnvelope} from '../src/domain/validation.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {upgradeLegacyState} from '../src/domain/state-upgrade.ts';
import {outcomeLinks} from '../src/domain/outcomes.ts';
import {DEFAULT_TEAMS,type Command,type State} from '../src/domain/model.ts';
import {fixture,envelope,NOW} from './fixtures.ts';

const context={validatedKpiIds:new Set([101,102])};
const run=(state:State,actor:string,command:unknown,id=crypto.randomUUID())=>applyCommand(state,actor,envelope(command as Command,id),NOW,DEFAULT_TEAMS,context);
const link=(targetKind:'task'|'project',targetId:string,kpiId=101)=>({type:'LINK_OUTCOME',kpiId,targetKind,targetId});
function projectState(){const s=fixture();s.projects.push({id:'project1',title:'Delivery',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW});return s;}

test('PM explicitly links a KPI to a project without changing either business entity',()=>{
 const s=projectState(),before=structuredClone(s);
 const result=run(s,'pm',link('project','project1'));
 assert.equal(result.state.outcomeLinks?.length,1);
 const row=result.state.outcomeLinks![0];
 assert.deepEqual({kpiId:row.kpiId,targetKind:row.targetKind,targetId:row.targetId,version:row.version,createdBy:row.createdBy},{kpiId:101,targetKind:'project',targetId:'project1',version:1,createdBy:'pm'});
 assert.deepEqual(result.state.projects,before.projects);
 assert.deepEqual(result.state.tasks,before.tasks);
 assert.equal(result.state.activity.at(-1)?.action,'LINK_OUTCOME');
 assert.deepEqual(s,before,'command must not mutate input');
 assert.doesNotThrow(()=>validateState(result.state));
});

test('members may link only their own tasks and cannot manage project links',()=>{
 const s=projectState();
 const own=run(s,'alice',link('task','task1'));
 assert.equal(own.state.outcomeLinks?.[0].targetId,'task1');
 assert.throws(()=>run(s,'alice',link('task','task2')),/FORBIDDEN/);
 assert.throws(()=>run(s,'alice',link('project','project1')),/FORBIDDEN/);
 assert.throws(()=>run(own.state,'bob',{type:'UNLINK_OUTCOME',id:own.result.id,version:1}),/FORBIDDEN/);
});

test('creation validates target, archived projects, verified KPI context and unique relationship',()=>{
 const s=projectState();
 assert.throws(()=>run(s,'pm',link('task','missing')),/NOT_FOUND/);
 assert.throws(()=>run(s,'pm',link('project','missing')),/NOT_FOUND/);
 s.projects[0].archived=true;
 assert.throws(()=>run(s,'pm',link('project','project1')),/VALIDATION/);
 assert.throws(()=>run(s,'pm',link('task','task1',999)),/KPI_UNAVAILABLE/);
 assert.throws(()=>applyCommand(s,'pm',envelope(link('task','task1') as Command),NOW),/KPI_UNAVAILABLE/);
 const first=run(s,'pm',link('task','task1'));
 assert.throws(()=>run(first.state,'pm',link('task','task1')),/DUPLICATE/);
 assert.equal(run(first.state,'pm',link('task','task1',102)).state.outcomeLinks?.length,2);
});

test('receipt replay does not need KPI access again and rejects a changed payload',()=>{
 const cmd=link('task','task1'),s=fixture(),first=run(s,'alice',cmd,'request-outcome');
 const replay=applyCommand(first.state,'alice',envelope(cmd as Command,'request-outcome'),NOW);
 assert.deepEqual(replay.result,first.result);
 assert.equal(replay.state.outcomeLinks?.length,1);
 assert.throws(()=>run(first.state,'alice',link('task','task1',102),'request-outcome'),/IDEMPOTENCY_CONFLICT/);
});

test('unlink is versioned, owner-authorized and retains valid immutable audit history',()=>{
 const first=run(fixture(),'alice',link('task','task1'));
 assert.throws(()=>run(first.state,'alice',{type:'UNLINK_OUTCOME',id:first.result.id,version:2}),/CONFLICT/);
 const removed=run(first.state,'alice',{type:'UNLINK_OUTCOME',id:first.result.id,version:1});
 assert.equal(removed.state.outcomeLinks?.length,0);
 assert.equal(removed.result.version,2);
 assert.equal(removed.state.activity.at(-1)?.action,'UNLINK_OUTCOME');
 assert.doesNotThrow(()=>validateState(removed.state));
 assert.throws(()=>run(removed.state,'alice',{type:'UNLINK_OUTCOME',id:first.result.id,version:1}),/NOT_FOUND/);
});

test('outcome command envelope rejects unsafe KPI IDs, actor spoofing and undeclared fields',()=>{
 for(const kpiId of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'101'])assert.throws(()=>parseEnvelope({requestId:'test-request',command:{...link('task','task1'),kpiId}}),/VALIDATION/);
 for(const extra of [{actorId:'pm'},{validatedKpiIds:[101]},{weight:100}])assert.throws(()=>parseEnvelope({requestId:'test-request',command:{...link('task','task1'),...extra}}),/VALIDATION/);
 assert.equal(parseEnvelope({requestId:'test-request',command:link('task','task1')}).command.type,'LINK_OUTCOME');
});

test('legacy state gets an empty outcome collection without inferred relationships',()=>{
 const s=upgradeLegacyState(fixture());
 assert.deepEqual(outcomeLinks(s),[]);
 assert.deepEqual(s,fixture(),'empty relationships must not change legacy serialized state or recovery fingerprints');
});

test('persisted outcome links reject duplicate logical relationships and invalid fields',()=>{
 const first=run(fixture(),'pm',link('task','task1')).state;
 const duplicate=structuredClone(first);duplicate.outcomeLinks!.push({...duplicate.outcomeLinks![0],id:'different-id'});
 assert.throws(()=>validateState(duplicate),/STATE_DATA/);
 for(const patch of [{kpiId:0},{version:0},{targetKind:'other'},{createdAt:'invalid'},{createdBy:'missing'}]){
  const corrupt=structuredClone(first);Object.assign(corrupt.outcomeLinks![0],patch);assert.throws(()=>validateState(corrupt),/STATE_DATA/);
 }
});
