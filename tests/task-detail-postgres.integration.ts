import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {postgresFixture} from './support/postgres-fixture.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';
import {readPmState,writePmState} from '../server/postgres-state.ts';
import {actorScope} from '../src/domain/access.ts';
import {emptyFteState,type State} from '../src/domain/model.ts';
import {MemoryTaskDetailReadRepository} from '../server/read-models/memory-task-detail.ts';
import {PostgresTaskDetailReadRepository} from '../server/read-models/postgres-task-detail.ts';

const workspace='task-detail-read',now=new Date('2026-10-05T03:00:00.000Z');
test('scoped Task Detail SQL matches reference while excluding unrelated data',async t=>{
 const f=await postgresFixture();
 try{
  await f.admin.query(`grant pm_workspace_writer to ${new URL(f.runtimeUrl).username}`);
  await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'fixture')",[workspace]);
  const before:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
  const source=projectReviewFixture();
  source.links=[{id:'link-visible',sourceId:'blocked',targetId:'review',active:true,createdAt:now.toISOString()},{id:'link-hidden',sourceId:'blocked',targetId:'hidden-task',active:true,createdAt:now.toISOString()}];
  source.updates=[{id:'visible-update',taskId:'blocked',authorId:'alice',kind:'BLOCKER',message:'Recorded visible blocker',createdAt:now.toISOString()}];
  source.current!.push({id:'hierarchy:undated',kind:'hierarchy',entityId:'undated',body:{parentId:'blocked'}});
  await f.admin.query('begin');try{await writePmState(f.admin,workspace,before,source);await f.admin.query('commit');}catch(error){await f.admin.query('rollback');throw error;}
  let state=await readPmState(f.pool,workspace);
  const scope=(id:string)=>actorScope(state.access,state.members.find(row=>row.id===id)!);
  const sql=new PostgresTaskDetailReadRepository(f.pool,workspace,now);
  await t.test('Admin, Team PM, owner and member match Task, schedule, relationships and catalog',async()=>{
   for(const id of ['pm','charlie','alice','frank'])for(const task of ['blocked','review','undated','returned']){
    assert.deepEqual(await sql.queryTaskDetail(scope(id),task),await new MemoryTaskDetailReadRepository(state,now).queryTaskDetail(scope(id),task),id+' '+task);
   }
  });
  await t.test('missing and forbidden tasks, revoked memberships and demoted admins are denied',async()=>{
   await assert.rejects(()=>sql.queryTaskDetail(scope('alice'),'hidden-task'),(error:any)=>error.status===404);
   await assert.rejects(()=>sql.queryTaskDetail(scope('alice'),'absent'),(error:any)=>error.status===404);
   const stale=scope('pm');await f.admin.query("update pm_workspace.pm_workspace_roles set role='USER' where scope=$1 and member_id='pm'",[workspace]);
   try{await assert.rejects(()=>sql.queryTaskDetail(stale,'blocked'),(error:any)=>error.status===404);}finally{await f.admin.query("update pm_workspace.pm_workspace_roles set role='WORKSPACE_ADMIN' where scope=$1 and member_id='pm'",[workspace]);}
   const old=scope('alice');await f.admin.query("update pm_workspace.pm_team_memberships set active=false where scope=$1 and member_id='alice'",[workspace]);
   try{await assert.rejects(()=>sql.queryTaskDetail(old,'blocked'),(error:any)=>error.status===404);}finally{await f.admin.query("update pm_workspace.pm_team_memberships set active=true where scope=$1 and member_id='alice'",[workspace]);}
  });
  await t.test('same IDs in another workspace never enter the selected detail',async()=>{
   const other=projectReviewFixture();other.tasks.forEach(task=>task.title='OTHER SCOPE TASK');
   await f.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values('task-detail-other','fixture')");
   await f.admin.query('begin');try{await writePmState(f.admin,'task-detail-other',before,other);await f.admin.query('commit');}catch(error){await f.admin.query('rollback');throw error;}
   const actual=await sql.queryTaskDetail(scope('alice'),'blocked');
   assert.deepEqual(actual,await new MemoryTaskDetailReadRepository(state,now).queryTaskDetail(scope('alice'),'blocked'));
   assert.ok(!JSON.stringify(actual).includes('OTHER SCOPE'));
  });
  await t.test('compatibility mode remains equivalent to the reference',async()=>{
   await f.admin.query("update pm_workspace.pm_access_cutover set mode='COMPATIBILITY' where scope=$1",[workspace]);
   try{state=await readPmState(f.pool,workspace);for(const id of ['pm','alice'])assert.deepEqual(await sql.queryTaskDetail(scope(id),'blocked'),await new MemoryTaskDetailReadRepository(state,now).queryTaskDetail(scope(id),'blocked'));}
   finally{await f.admin.query("update pm_workspace.pm_access_cutover set mode='ENFORCED' where scope=$1",[workspace]);state=await readPmState(f.pool,workspace);}
  });
  await t.test('SQL transport omits private ledger notes, credentials and unrelated narratives',async()=>{
   let queries=0,bytes=0,queryMs=0;const db={query:async(text:string,params?:unknown[])=>{queries++;const started=performance.now();const result=await f.pool.query(text,params);queryMs+=performance.now()-started;const raw=JSON.stringify(result.rows);bytes+=Buffer.byteLength(raw);for(const forbidden of ['PRIVATE actual note','PRIVATE project narrative','googleSub','@gmail.com','HIDDEN'])assert.ok(!raw.includes(forbidden),forbidden);return result;}};
   const reader=new PostgresTaskDetailReadRepository(db,workspace,now),initial=await reader.queryTaskDetail(scope('alice'),'blocked'),baselineBytes=bytes,baselineQueries=queries,baselineMs=queryMs;
   await f.admin.query(`insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt")
    select $1,100+g,'unrelated-'||g,'Unrelated','PRIVATE unrelated','MASTER_DATA','unrelated','alice','NORMAL',null,date '2026-01-01','IN_PROGRESS',false,'BAU',null,1,'alice',$2::timestamptz,$2::timestamptz from generate_series(1,10000) g`,[workspace,now.toISOString()]);
   queries=0;bytes=0;queryMs=0;assert.deepEqual(await reader.queryTaskDetail(scope('alice'),'blocked'),initial);
   assert.equal(bytes,baselineBytes);assert.equal(queries,baselineQueries);assert.ok(queries<=2);
   console.info(JSON.stringify({taskDetailTransport:{unrelatedTasks:10000,baselineQueries,queries,baselineBytes,bytes,baselineMs:Number(baselineMs.toFixed(2)),queryMs:Number(queryMs.toFixed(2))}}));
  });
 }finally{await f.close();}
});
