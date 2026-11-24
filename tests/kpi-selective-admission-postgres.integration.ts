import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {postgresFixture} from './support/postgres-fixture.ts';

test('KPI hold drains an admitted writer and closes stale and fresh transactions', {timeout:120000}, async()=>{
 const db=await postgresFixture();
 const writer=await db.pool.connect();
 const reader=await db.pool.connect();
 const gate="where kind='system' and id='kpi-writes'";
 const insert="insert into pm_workspace.kpi_audit(id,body) values ($1,'{}')";
 const first='00000000-0000-4000-a000-000000000001';
 const next='00000000-0000-4000-a000-000000000002';
 try{
  const closerPid=(await db.admin.query('select pg_backend_pid() as pid')).rows[0].pid;
  const writerPid=(await writer.query('select pg_backend_pid() as pid')).rows[0].pid;
  await reader.query('begin isolation level repeatable read');
  await reader.query('select body from pm_workspace.kpi_documents '+gate);
  await writer.query('begin');
  await writer.query(insert,[first]);
  // This update also represents a controller with no shared application lock.
  const close=db.admin.query("update pm_workspace.kpi_documents set body='{\"readOnly\":true}' "+gate);
  try{
   const deadline=Date.now()+10000;
   while(true){
    const {rows}=await reader.query('select $1::int=any(pg_blocking_pids($2)) as waiting',[writerPid,closerPid]);
    if(rows[0].waiting)break;
    assert.ok(Date.now()<deadline,'close never waited for the admitted transaction');
    await delay(20);
   }
   await writer.query('commit');
  }finally{
   await writer.query('rollback');
   await close;
  }
  await assert.rejects(reader.query(insert,[next]),{code:'40001'});
  await reader.query('rollback');
  await assert.rejects(writer.query(insert,[next]),{code:'55000'});
  const stored=await reader.query('select id from pm_workspace.kpi_audit where id=any($1::uuid[])',[[first,next]]);
  assert.deepEqual(stored.rows,[{id:first}]);
  await db.admin.query('delete from pm_workspace.kpi_documents '+gate);
  await assert.rejects(writer.query(insert,[next]),{code:'55000'});
 }finally{
  await reader.query('rollback').finally(()=>reader.release());
  await writer.query('rollback').finally(()=>writer.release());
  await db.close();
 }
});
