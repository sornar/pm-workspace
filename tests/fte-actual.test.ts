import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {actualEditDeadline} from '../src/domain/fte-calculations.ts';
import {fixture,envelope} from './fixtures.ts';

const CURRENT='2026-09-16T03:00:00.000Z';
const save=(overrides:Record<string,unknown>={})=>({type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'alice',workDate:'2026-09-16',workType:'BAU',taskId:'task1',entryMode:'DURATION',startTime:'',endTime:'',actualHours:2,note:'',...overrides} as any);

test('member owns Actual edits; PM may edit any member; another member cannot',()=>{
 const created=applyCommand(fixture(),'alice',envelope(save()),CURRENT);
 assert.equal(created.state.fte.actualEntries[0].actualHours,2);
 assert.throws(()=>applyCommand(created.state,'bob',envelope(save({id:created.result.id,expectedVersion:1,actualHours:3})),CURRENT),/FORBIDDEN/);
 const changed=applyCommand(created.state,'pm',envelope(save({id:created.result.id,expectedVersion:1,actualHours:3})),CURRENT);
 assert.equal(changed.state.fte.actualEntries[0].actualHours,3);
});

test('Actual traceability enforces BAU PROJECT and unallocated ADHOC rules',()=>{
 assert.throws(()=>applyCommand(fixture(),'alice',envelope(save({workType:'BAU',taskId:''})),CURRENT),/VALIDATION/);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope(save({workType:'PROJECT',taskId:''})),CURRENT),/VALIDATION/);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope(save({workType:'ADHOC',taskId:'',note:''})),CURRENT),/VALIDATION/);
 const adhoc=applyCommand(fixture(),'alice',envelope(save({workType:'ADHOC',taskId:'',note:'Urgent coordination'})),CURRENT);
 assert.equal(adhoc.state.fte.actualEntries[0].workType,'ADHOC');
});

test('Clock Actual calculates elapsed server-side and daily credited effort cannot exceed 24h',()=>{
 const first=applyCommand(fixture(),'alice',envelope(save({entryMode:'CLOCK',startTime:'09:00',endTime:'11:00',actualHours:1.5})),CURRENT);
 assert.equal(first.state.fte.actualEntries[0].elapsedHours,2);
 assert.throws(()=>applyCommand(fixture(),'alice',envelope(save({entryMode:'CLOCK',startTime:'09:00',endTime:'11:00',actualHours:2.5})),CURRENT),/VALIDATION/);
 const almost=applyCommand(fixture(),'alice',envelope(save({actualHours:23})),CURRENT);
 assert.throws(()=>applyCommand(almost.state,'alice',envelope(save({workType:'ADHOC',taskId:'',note:'Extra',actualHours:1.1})),CURRENT),/VALIDATION/);
});

test('overlapping Clock entries may be saved with explicit credit split before weekly submit validation',()=>{
 let s=applyCommand(fixture(),'alice',envelope(save({entryMode:'CLOCK',startTime:'09:00',endTime:'11:00',actualHours:1.5})),CURRENT).state;
 s=applyCommand(s,'alice',envelope(save({workType:'ADHOC',taskId:'',note:'Parallel incident',entryMode:'CLOCK',startTime:'10:00',endTime:'11:00',actualHours:0.5})),CURRENT).state;
 assert.equal(s.fte.actualEntries.reduce((sum,row)=>sum+row.actualHours,0),2);
});

test('Actual has seven-day grace after Sunday, then requires PM Exceptional Backfill',()=>{
 assert.equal(actualEditDeadline('2026-09-07'),'2026-09-20');
 const old=save({workDate:'2026-09-10'});
 assert.doesNotThrow(()=>applyCommand(fixture(),'alice',envelope(old),'2026-09-20T10:00:00.000Z'));
 assert.throws(()=>applyCommand(fixture(),'alice',envelope(old),'2026-09-20T17:01:00.000Z'),/LOCKED/);
 const reopened=applyCommand(fixture(),'pm',envelope({type:'OPEN_FTE_BACKFILL',memberId:'alice',weekStart:'2026-09-07',reasonCategory:'CONNECTIVITY',reasonDetail:'Network outage',expiresAt:'2026-09-22T00:00:00.000Z'} as any),'2026-09-20T17:01:00.000Z');
 const saved=applyCommand(reopened.state,'alice',envelope(old),'2026-09-20T18:00:00.000Z');
 assert.equal(saved.state.fte.weekSheets[0].status,'REOPENED');
 assert.equal(saved.state.fte.actualEntries[0].workDate,'2026-09-10');
});

test('Actual delete obeys the same ownership and edit window policy',()=>{
 const created=applyCommand(fixture(),'alice',envelope(save()),CURRENT);
 assert.throws(()=>applyCommand(created.state,'bob',envelope({type:'DELETE_FTE_ACTUAL',id:created.result.id,version:1} as any),CURRENT),/FORBIDDEN/);
 const deleted=applyCommand(created.state,'alice',envelope({type:'DELETE_FTE_ACTUAL',id:created.result.id,version:1} as any),CURRENT);
 assert.equal(deleted.state.fte.actualEntries.length,0);
});
