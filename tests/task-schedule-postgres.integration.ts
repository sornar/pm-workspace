import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {writePmState,readPmState} from '../server/postgres-state.ts';
import {fixture,envelope} from './fixtures.ts';

test('task schedule migration is private and round-trips planned start plus schedule history',async()=>{
 const f=await postgresFixture();const scope='task-schedule-test';
 try{
  const rls=await f.admin.query("select relrowsecurity from pg_class where oid='pm_workspace.pm_schedule_documents'::regclass");assert.equal(rls.rows[0].relrowsecurity,true);
  const anon=await f.admin.query("select has_table_privilege('anon','pm_workspace.pm_schedule_documents','SELECT') as read,has_table_privilege('authenticated','pm_workspace.pm_schedule_documents','INSERT') as write");assert.deepEqual(anon.rows[0],{read:false,write:false});
  const login=new URL(f.runtimeUrl).username;await f.admin.query(`grant pm_workspace_writer to ${login}`);const client=await f.pool.connect();
  try{
   const baseline=materializeCurrent(fixture()),empty={...structuredClone(baseline),members:[],tasks:[],current:[]};
   await client.query('begin');await writePmState(client,scope,empty,baseline);await client.query('commit');
   let changed=applyCommand(baseline,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{plannedStartDate:'2026-09-12'}}),'2026-09-12T03:00:00Z').state;
   changed=applyCommand(changed,'alice',envelope({type:'TRANSITION_TASK',id:'task1',version:2,status:'IN_PROGRESS'}),'2026-09-12T03:00:00Z').state;
   await client.query('begin');await writePmState(client,scope,baseline,changed);await client.query('commit');
   const restored=await readPmState(client,scope);assert.equal(restored.tasks.find(row=>row.id==='task1')?.plannedStartDate,'2026-09-12');
   const schedule=restored.current?.find(row=>row.kind==='schedule'&&row.entityId==='task1')?.body.document as any;assert.equal(schedule.firstInProgressDate,'2026-09-12');
   assert.equal((await client.query('select count(*)::int as n from pm_workspace.pm_schedule_documents where scope=$1',[scope])).rows[0].n,1);
  }finally{client.release();}
 }finally{await f.close();}
});
