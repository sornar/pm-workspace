import test from 'node:test';import assert from 'node:assert/strict';
import {applyCommand,publicData} from '../src/domain/engine.ts';import {getGovernance,type GovernanceFields} from '../src/domain/governance.ts';import {encodeState,decodeState} from '../server/sheets.ts';import {fixture,envelope,NOW} from './fixtures.ts';
function setup(){return applyCommand(fixture(),'pm',envelope({type:'CREATE_PROJECT',fields:{title:'Delivery',ownerId:'pm'}}),NOW);}
const fields=(projectId:string,kind:'RISK'|'DECISION'='RISK'):GovernanceFields=>({kind,projectId,title:'Supplier delay',ownerId:'alice',description:'Delivery may slip. Consider backup supplier.',mitigation:'Confirm backup supplier',likelihood:4,impact:5,dueDate:'2026-09-20',status:'OPEN'});
test('risk lifecycle preserves history and six-sheet persistence regardless of row order',()=>{
 const initial=setup(),f=fields(initial.result.id),created=applyCommand(initial.state,'alice',envelope({type:'CREATE_GOVERNANCE',fields:f}));
 const updated=applyCommand(created.state,'alice',envelope({type:'UPDATE_GOVERNANCE',id:created.result.id,version:1,fields:{...f,status:'CLOSED',mitigation:'Backup supplier confirmed'}}));
 assert.equal(getGovernance(created.state)[0].status,'OPEN');
 updated.state.activity.reverse();const roundtrip=decodeState(encodeState(updated.state));assert.equal(getGovernance(roundtrip)[0].status,'CLOSED');assert.equal(publicData(roundtrip).governance.length,1);
 assert.deepEqual(roundtrip.tasks,initial.state.tasks);
});
test('permissions, validation, concurrency and idempotency protect governance writes',()=>{
 const initial=setup(),f=fields(initial.result.id),request=envelope({type:'CREATE_GOVERNANCE',fields:f});
 assert.throws(()=>applyCommand(initial.state,'bob',request),/FORBIDDEN/);
 const created=applyCommand(initial.state,'alice',request);
 assert.deepEqual(applyCommand(created.state,'alice',request).state,created.state);
 assert.throws(()=>applyCommand(created.state,'bob',envelope({type:'UPDATE_GOVERNANCE',id:created.result.id,version:1,fields:{...f,ownerId:'bob'}})),/FORBIDDEN/);
 assert.throws(()=>applyCommand(created.state,'alice',envelope({type:'UPDATE_GOVERNANCE',id:created.result.id,version:0,fields:f})),/CONFLICT/);
 for(const invalid of [{likelihood:6},{impact:1.5},{mitigation:''},{dueDate:'2026-02-30'},{projectId:'missing'},{ownerId:'missing'}])assert.throws(()=>applyCommand(initial.state,'pm',envelope({type:'CREATE_GOVERNANCE',fields:{...f,...invalid}})),/VALIDATION/);
});
test('only PM decides with rationale; final decisions cannot be rewritten, including by PM',()=>{
 const initial=setup(),f=fields(initial.result.id,'DECISION'),created=applyCommand(initial.state,'alice',envelope({type:'CREATE_GOVERNANCE',fields:f}));
 const command={type:'DECIDE_GOVERNANCE' as const,id:created.result.id,version:1,outcome:'APPROVED' as const,rationale:'Backup supplier meets lead time and quality requirements'};
 assert.throws(()=>applyCommand(created.state,'alice',envelope(command)),/FORBIDDEN/);
 assert.throws(()=>applyCommand(created.state,'pm',envelope({...command,rationale:''})),/VALIDATION/);
 const decided=applyCommand(created.state,'pm',envelope(command),NOW),record=getGovernance(decided.state)[0];
 assert.equal(record.decidedBy,'pm');assert.equal(record.decidedAt,NOW);assert.equal(record.rationale,command.rationale);
 assert.throws(()=>applyCommand(decided.state,'pm',envelope({...command,version:2})),/INVALID_STATE/);
 assert.throws(()=>applyCommand(decided.state,'pm',envelope({type:'UPDATE_GOVERNANCE',id:record.id,version:2,fields:f})),/INVALID_STATE/);
});
test('archived projects remain visible but reject governance changes',()=>{
 const initial=setup(),f=fields(initial.result.id),created=applyCommand(initial.state,'alice',envelope({type:'CREATE_GOVERNANCE',fields:f}));
 const archived=applyCommand(created.state,'pm',envelope({type:'ARCHIVE_PROJECT',id:initial.result.id,version:1,archived:true}));
 assert.equal(publicData(archived.state).governance.length,1);
 assert.throws(()=>applyCommand(archived.state,'pm',envelope({type:'UPDATE_GOVERNANCE',id:created.result.id,version:1,fields:f})),/VALIDATION/);
});
