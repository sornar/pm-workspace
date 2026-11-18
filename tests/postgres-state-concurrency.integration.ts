import test from 'node:test';
import assert from 'node:assert/strict';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {postgresFixture} from './support/postgres-fixture.ts';
import type {ActorScope} from '../src/domain/access.ts';
import type {TaskQuery} from '../src/domain/task-query.ts';

const NOW=new Date('2026-09-20T00:00:00.000Z');
const query:TaskQuery={queue:'',search:'',team:'',workstream:'',owner:'',status:'',priority:'',project:'',workType:'',from:'',to:'',mine:false,limit:10,sort:'due'};
const actor:ActorScope={memberId:'alice',workspaceRole:'WORKSPACE_ADMIN',teamRoles:new Map(),visibleTeamIds:new Set(),capabilities:new Set()};

test('specialized reads never observe another request uncommitted writer transaction',async()=>{
 const f=await postgresFixture(),scope='state-concurrency';
 try{
  const login=new URL(f.runtimeUrl).username;await f.admin.query(`grant pm_workspace_writer to ${login}`);
  await f.admin.query(`
   insert into pm_workspace.pm_storage(scope,source_fingerprint) values('${scope}','fixture');
   insert into pm_workspace.pm_members(scope,position,id,name,email,"googleSub",role,active,version,"createdAt","defaultWeeklyCapacityHours")
    values('${scope}',0,'alice','Alice','alice@example.invalid','sub-alice','MEMBER',true,1,'2026-09-01T00:00:00Z',null);
   insert into pm_workspace.pm_workstreams(scope,position,id,"teamId",name,description,version,active)
    values('${scope}',0,'WS_A','MASTER_ORDER_ALLOCATION','A','',1,true);
   insert into pm_workspace.pm_tasks(scope,position,id,title,description,workstream,"projectId","ownerId",priority,"plannedStartDate","dueDate",status,"requiresReview","workType","estimatedHours",version,"createdBy","createdAt","updatedAt")
    values('${scope}',0,'task-a','Committed title','','WS_A',null,'alice','NORMAL',null,'2026-09-30','IN_PROGRESS',false,'BAU',1,1,'alice','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z');
  `);
  const store:any=Object.create(PostgresStateStore.prototype);store.pool=f.pool;store.scope=scope;store.active=null;
  let release!:()=>void,ready!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve}),writerReady=new Promise<void>(resolve=>{ready=resolve});
  const writer=store.withWriter(async()=>{await store.active.query('update pm_workspace.pm_tasks set title=$3 where scope=$1 and id=$2',[scope,'task-a','Uncommitted title']);ready();await gate;return null;});
  await writerReady;
  try{
   const during=await store.taskPage(actor,query,NOW);assert.equal(during.items[0]?.title,'Committed title');
  }finally{release();await writer;}
  const after=await store.taskPage(actor,query,NOW);assert.equal(after.items[0]?.title,'Uncommitted title');
 }finally{await f.close();}
});
