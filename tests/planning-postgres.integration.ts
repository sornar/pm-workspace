import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {writePmState,readPmState} from '../server/postgres-state.ts';
import {fixture,envelope} from './fixtures.ts';
import {getCalendar} from '../src/domain/work-calendar.ts';

test('planning migration enforces private runtime access and round-trips documents atomically',async()=>{
 const f=await postgresFixture();
 const scope='planning-test';
 try {
  const privileges=await f.admin.query("select relrowsecurity from pg_class where oid='pm_workspace.pm_planning_documents'::regclass");
  assert.equal(privileges.rows[0].relrowsecurity,true);
  const anon=await f.admin.query("select has_table_privilege('anon','pm_workspace.pm_planning_documents','SELECT') as read,has_table_privilege('authenticated','pm_workspace.pm_planning_documents','INSERT') as write");
  assert.deepEqual(anon.rows[0],{read:false,write:false});
  await assert.rejects(()=>f.pool.query('select * from pm_workspace.pm_planning_documents'),/permission denied/);
  // This test login starts with KPI privileges; explicitly add the actual PM runtime role.
  const login=new URL(f.runtimeUrl).username;
  assert.match(login,/^pm_test_[a-f0-9]+$/);
  await f.admin.query(`grant pm_workspace_writer to ${login}`);
  const client=await f.pool.connect();
  try {
   const baseline=materializeCurrent(fixture());
   const empty={...structuredClone(baseline),members:[],tasks:[],current:[]};
   await client.query('begin');
   await writePmState(client,scope,empty,baseline);
   await client.query('commit');
   const changed=applyCommand(baseline,'pm',envelope({type:'SAVE_WORK_CALENDAR',version:0,exceptions:[{date:'2026-10-01',name:'Company holiday',working:false}]}),'2026-09-17T00:00:00Z').state;
   await client.query('begin');
   await writePmState(client,scope,baseline,changed);
   assert.equal(getCalendar(await readPmState(client,scope)).version,1);
   await client.query('rollback');
   assert.equal(getCalendar(await readPmState(client,scope)).version,0);
   await client.query('begin');
   await writePmState(client,scope,baseline,changed);
   await client.query('commit');
   assert.deepEqual(getCalendar(await readPmState(client,scope)),getCalendar(changed));
   const replay=applyCommand(changed,'pm',envelope({type:'PROPOSE_DEFAULT_TEMPLATES'},'default-proposals'),'2026-09-17T00:00:00Z').state;
   await client.query('begin');
   await writePmState(client,scope,changed,replay);
   await client.query('commit');
   const restored=await readPmState(client,scope);
   assert.equal(restored.current!.filter(row=>row.kind==='planning').length,replay.current!.filter(row=>row.kind==='planning').length);
   assert.equal((await client.query('select count(*)::int as n from pm_workspace.pm_planning_documents where scope=$1',[scope])).rows[0].n,replay.current!.filter(row=>row.kind==='planning').length);
  }finally{client.release();}
 }finally{await f.close();}
});
