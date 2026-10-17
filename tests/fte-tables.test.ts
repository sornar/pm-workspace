import test from 'node:test';
import assert from 'node:assert/strict';
import {readFteState,writeFteState,type FteConnection} from '../server/fte-tables.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {NOW} from './fixtures.ts';

class RecordingConnection implements FteConnection {
 queries:{sql:string;values:unknown[]}[]=[];
 rows=new Map<string,Record<string,unknown>[]>();
 async query(sql:string,values:unknown[]=[]){
  this.queries.push({sql,values});
  const table=[...this.rows.keys()].find(name=>sql.includes(name));
  return {rows:table?this.rows.get(table)!:[],rowCount:0};
 }
}

test('FTE relational reads normalize nullable and numeric database fields deterministically',async()=>{
 const db=new RecordingConnection();
 db.rows.set('pm_fte_actual_entries',[{id:'actual1',member_id:'alice',work_date:'2026-09-14',work_type:'ADHOC',task_id:null,entry_mode:'CLOCK',start_time:'09:00:00',end_time:'10:30:00',elapsed_hours:'1.5',actual_hours:'1.25',note:'Support',version:1,created_by:'alice',created_at:new Date(NOW),updated_at:new Date(NOW)}]);
 const state=await readFteState(db,'scope');
 assert.deepEqual(state.actualEntries[0],{id:'actual1',memberId:'alice',workDate:'2026-09-14',workType:'ADHOC',taskId:'',entryMode:'CLOCK',startTime:'09:00',endTime:'10:30',elapsedHours:1.5,actualHours:1.25,note:'Support',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 assert.ok(db.queries.every(entry=>/order by/.test(entry.sql)));
});

test('FTE calendar dates retain their day instead of shifting through UTC',async()=>{
 const db=new RecordingConnection();
 db.rows.set('pm_fte_plan_allocations',[{id:'p',week_start:new Date(2026,8,14),planned_hours:'8'}]);
 const state=await readFteState(db,'scope');
 assert.equal(state.planAllocations[0].weekStart,'2026-09-14');
 assert.ok(db.queries.some(q=>q.sql.includes('"week_start"::text as "week_start"')));
 assert.ok(db.queries.some(q=>q.sql.includes('"work_date"::text as "work_date"')));
});

test('FTE relational writes allow ledger deletion but reject workflow record deletion',async()=>{
 const db=new RecordingConnection(),before=emptyFteState(),after=emptyFteState();
 after.actualEntries.push({id:'actual1',memberId:'alice',workDate:'2026-09-14',workType:'ADHOC',taskId:'',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:2,note:'Incident',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 await writeFteState(db,'scope',before,after);
 assert.ok(db.queries.some(entry=>entry.sql.startsWith('insert into pm_workspace.pm_fte_actual_entries')));
 db.queries=[];await writeFteState(db,'scope',after,before);
 assert.ok(db.queries.some(entry=>entry.sql.startsWith('delete from pm_workspace.pm_fte_actual_entries')));
 const withRequest=emptyFteState();withRequest.capacityRequests.push({id:'request1',memberId:'alice',weekStart:'2026-09-14',currentCapacityHours:40,requestedCapacityHours:32,reasonCategory:'TRAINING',reasonDetail:'Training',status:'REQUESTED',requestedBy:'alice',requestedAt:NOW,decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 await assert.rejects(writeFteState(db,'scope',withRequest,emptyFteState()),/Permanent FTE record deletion/);
});
