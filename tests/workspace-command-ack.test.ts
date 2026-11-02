import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError,sendCommand} from '../src/lib/client.ts';
import {envelope} from './fixtures.ts';

const request=envelope({type:'CREATE_TASK',fields:{title:'Recovery',workstream:'ORDERING',workType:'BAU',estimatedHours:8}},'ack-test-request');
const originalFetch=globalThis.fetch;
function reply(payload:unknown,status=200){
 globalThis.fetch=async()=>({ok:status>=200&&status<300,status,json:async()=>payload} as Response);
}

test('workspace rejects malformed successful acknowledgements as unknown',async()=>{
 try{
  for(const payload of [null,{},[],{result:null},{result:[]},{result:{}},{result:{id:'',version:1}},{result:{id:3,version:1}},{result:{id:'x',version:'1'}},{result:{id:'x',version:NaN}},{result:{id:'x',version:Infinity}}]){
   reply(payload);
   await assert.rejects(sendCommand(request,'csrf'),(error:unknown)=>error instanceof ApiError&&error.code==='INVALID_RESPONSE'&&error.outcome==='unknown');
  }
 }finally{globalThis.fetch=originalFetch;}
});

test('workspace accepts finite result versions including zero and preserves API error outcomes',async()=>{
 try{
  for(const version of [0,1,-1]){
   reply({result:{id:'task-id',version}});
   assert.deepEqual(await sendCommand(request,'csrf'),{result:{id:'task-id',version}});
  }
  reply({error:{code:'CONFLICT',message:'conflict',outcome:'not_committed'}},409);
  await assert.rejects(sendCommand(request,'csrf'),(error:unknown)=>error instanceof ApiError&&error.status===409&&error.code==='CONFLICT'&&error.outcome==='not_committed');
  reply({error:{code:'TEST',message:'unknown',outcome:'unknown'}},409);
  await assert.rejects(sendCommand(request,'csrf'),(error:unknown)=>error instanceof ApiError&&error.outcome==='unknown');
 }finally{globalThis.fetch=originalFetch;}
});
