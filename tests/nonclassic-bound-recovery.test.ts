import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '../src/lib/kpi-period-recovery.ts';
import {createBauRecovery,bauRecoveryKey} from '../src/lib/recurring-bau-recovery.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';
import type {KpiPeriodEnvelope} from '../src/domain/kpi-period-view.ts';
import type {BauEnvelope} from '../src/domain/bau-envelope.ts';

function storage(){
 const values=new Map<string,string>();
 return {values,getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
}
const lock=async<T>(_key:string,work:()=>Promise<T>)=>work();
const period:KpiPeriodEnvelope={requestId:'period-unknown-001',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:2}};
const bau:BauEnvelope={requestId:'bau-unknown-001',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'schedule-a',version:2,status:'PAUSED'}};

test('Period retains the exact request after an unbound first denial',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');
 const recovery=createKpiPeriodRecovery({storage:data,key,owner:{workspaceId:'workspace',actorId:'alice'},lock,owns:()=>true,
  send:async()=>{throw new ApiError(403,'FORBIDDEN','Denied');},outcome:async input=>({status:'unfinished',requestId:input.requestId,workspaceId:'workspace',actorId:'alice'})});
 await assert.rejects(recovery.write(period,'csrf'));
 assert.deepEqual(recovery.pending(),period);
 await assert.rejects(recovery.write({...period,requestId:'replacement-001'},'csrf'));
});

test('BAU retains the exact request after an unbound first denial',async()=>{
 const data=storage(),key=bauRecoveryKey('workspace','alice');
 const recovery=createBauRecovery({storage:data,key,owner:{workspaceId:'workspace',actorId:'alice'},lock,owns:()=>true,
  send:async()=>{throw new ApiError(403,'FORBIDDEN','Denied');},outcome:async input=>({status:'unfinished',requestId:input.requestId,workspaceId:'workspace',actorId:'alice'})});
 await assert.rejects(recovery.write(bau,'csrf'));
 assert.deepEqual(recovery.pending(),bau);
 await assert.rejects(recovery.write({...bau,requestId:'replacement-001'},'csrf'));
});

test('Period quarantines an old marker without its envelope',async()=>{
 const data=storage(),key=kpiPeriodRecoveryKey('workspace','alice');let sent=0;
 data.setItem(recoverySidecarKey(key),JSON.stringify({version:2,state:'first-rejected',requestId:'lost-period-001'}));
 const recovery=createKpiPeriodRecovery({storage:data,key,owner:{workspaceId:'workspace',actorId:'alice'},lock,owns:()=>true,
  send:async()=>{sent++;return {id:'cycle-a',version:3};},outcome:async input=>({status:'unfinished',requestId:input.requestId,workspaceId:'workspace',actorId:'alice'})});
 await assert.rejects(recovery.write(period,'csrf'));
 assert.equal(sent,0);
});

test('BAU quarantines an old marker without its envelope',async()=>{
 const data=storage(),key=bauRecoveryKey('workspace','alice');let sent=0;
 data.setItem(recoverySidecarKey(key),JSON.stringify({version:2,state:'shape-acknowledged',requestId:'lost-bau-001'}));
 const recovery=createBauRecovery({storage:data,key,owner:{workspaceId:'workspace',actorId:'alice'},lock,owns:()=>true,
  send:async()=>{sent++;return {id:'schedule-a',version:3};},outcome:async input=>({status:'unfinished',requestId:input.requestId,workspaceId:'workspace',actorId:'alice'})});
 await assert.rejects(recovery.write(bau,'csrf'));
 assert.equal(sent,0);
});
