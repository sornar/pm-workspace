import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePlanningCommand} from '../src/domain/planning-validation.ts';

const fields={title:'Replan',startDate:'2026-10-12',dueDate:'2026-10-12',ownerId:'alice',roleMembers:{},tasks:[],allocations:[],overloadReason:'Temporary approved peak'};

test('CP1 HTTP planning parser preserves a saved overload reason',()=>{
 const command=parsePlanningCommand({type:'SAVE_PROJECT_PLAN',id:'plan1',version:1,fields});
 assert.equal(command?.type,'SAVE_PROJECT_PLAN');
 if(command?.type!=='SAVE_PROJECT_PLAN')throw new Error('Expected SAVE_PROJECT_PLAN');
 assert.equal(command.fields.overloadReason,'Temporary approved peak');
});

test('CP1 HTTP planning parser rejects malformed overload reasons',()=>{
 assert.throws(()=>parsePlanningCommand({type:'SAVE_PROJECT_PLAN',id:'plan1',version:1,fields:{...fields,overloadReason:42}}),/Overload reason|text/i);
});
