import test from 'node:test';
import assert from 'node:assert/strict';
import {parseEnvelope,text} from '../src/domain/validation.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {fixture,envelope,NOW} from './fixtures.ts';
import type {Command} from '../src/domain/model.ts';

test('text accepts embedded tab, LF and CR and rejects other C0 controls',()=>{
 for(let code=0;code<32;code++){
  const input='ก'+String.fromCharCode(code)+'ข';
  if([9,10,13].includes(code))assert.equal(text(input,'description'),input);
  else assert.throws(()=>text(input,'description'),{code:'VALIDATION'},'control '+code);
 }
 assert.equal(text('  ก ข😀  ','description'),'ก ข😀');
});

for(const length of [4000,4001,6000]){
 test(`task and project command descriptions enforce the 4000 limit (${length})`,()=>{
  const description='ก'.repeat(length);
  const commands:Command[]=[
   {type:'CREATE_TASK',fields:{title:'Boundary',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8,description}},
   {type:'CREATE_SUBTASK',parentId:'task1',parentVersion:1,fields:{title:'Boundary',workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8,description}},
   {type:'UPDATE_TASK',id:'task1',version:1,patch:{description}},
   {type:'CREATE_PROJECT',fields:{title:'Boundary',ownerId:'pm',description}},
   {type:'UPDATE_PROJECT',id:'project1',version:1,patch:{description}}
  ];
  for(const command of commands){if(length===4000)assert.doesNotThrow(()=>parseEnvelope(envelope(command)));else assert.throws(()=>parseEnvelope(envelope(command)),{code:'VALIDATION'});}
 });
 test(`persisted descriptions agree with command limit (${length})`,()=>{
  for(const entity of ['task','project']){
   const state=fixture();
   if(entity==='task')state.tasks[0].description='ก'.repeat(length);
   else state.projects.push({id:'project1',title:'Boundary',description:'ก'.repeat(length),ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW});
   if(length===4000)assert.doesNotThrow(()=>validateState(state));else assert.throws(()=>validateState(state),{code:'STATE_DATA'});
  }
 });
}
