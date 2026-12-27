import test from 'node:test';
import assert from 'node:assert/strict';
import {writerWindow} from '../scripts/writer-window.ts';

const start=Date.parse('2026-12-26T13:45:00.000Z');
const until=(seconds:number)=>start+seconds*1000;
const session={now:start,leaseEnd:until(2400),availableUntil:until(2300),operatorReady:true};
test('planning keeps time for both packets, route, reconciliation, restoration and one retry',()=>{
 const ready=writerWindow(session);
 assert.equal(ready.advice,'PREPARE');assert.equal(ready.sharedSeconds,2300);
 for(const key of ['availableUntil','leaseEnd'] as const){
  assert.equal(writerWindow({...session,[key]:until(ready.reserveSeconds-1)}).advice,'DEFER');
  assert.equal(writerWindow({...session,[key]:until(ready.reserveSeconds)}).advice,'PREPARE');
  assert.equal(writerWindow({...session,[key]:NaN}).advice,'DEFER');
 }
 assert.equal(writerWindow({...session,operatorReady:false}).advice,'DEFER');
 assert.equal(writerWindow({...session,now:until(2510)}).advice,'DEFER');
});

test('late replies cannot extend a packet and an uncertain operation always requires host reconciliation',()=>{
 const packet={...session,packet:{issuedAt:start,expiresAt:until(300),attempt:1 as const,state:'PENDING' as const}};
 assert.equal(writerWindow(packet).advice,'REQUEST_CONFIRMATION');
 assert.equal(writerWindow({...packet,now:until(245)}).advice,'TOO_LATE');
 assert.equal(writerWindow({...packet,now:until(300)}).advice,'RECONCILE');
 assert.equal(writerWindow({...packet,now:until(301)}).advice,'RECONCILE');
 assert.equal(writerWindow({...packet,now:until(1),leaseEnd:until(50)}).advice,'RECONCILE');
 for(const change of [{expiresAt:until(301)},{issuedAt:until(1)},{expiresAt:NaN},{state:'UNKNOWN' as const}]){
  assert.equal(writerWindow({...packet,packet:{...packet.packet,...change}}).advice,'RECONCILE');
 }
 assert.equal(writerWindow({...packet,operatorReady:false}).advice,'TOO_LATE');
 const unapplied={...packet,now:until(302),packet:{...packet.packet,state:'NOT_APPLIED' as const}};
 assert.equal(writerWindow(unapplied).advice,'REVIEW_RETRY');
 assert.equal(writerWindow({...unapplied,now:until(1)}).advice,'RECONCILE');
 assert.equal(writerWindow({...unapplied,leaseEnd:until(302)}).advice,'ESCALATE');
 assert.equal(writerWindow({...unapplied,packet:{...unapplied.packet,attempt:2}}).advice,'ESCALATE');
 assert.equal(writerWindow({...unapplied,packet:{...unapplied.packet,state:'APPLIED'}}).advice,'VERIFY_WITNESS');
});
