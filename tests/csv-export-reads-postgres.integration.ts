import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import {issueSession} from '../server/auth.ts';
import {createApiHandler} from '../server/http.ts';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {emptyFteState,type State} from '../src/domain/model.ts';
import type {TaskQueryPage} from '../src/domain/task-query.ts';
import {task} from './fixtures.ts';
import {postgresFixture} from './support/postgres-fixture.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';

const scope = 'synthetic-csv-scope';
const search = 'CSV scope fixture';
const escapedText = '＝1+1 ' + search;
const firstId = 'csv-visible-1';
const hiddenId = 'csv-hidden';
const differentStatusId = 'csv-done';

type ActualRow = {taskId:string; date:string; creditedHours:number; workType:string};

test('CSV-03 export reads preserve filters, pagination and Team scope over PostgreSQL', {timeout:150_000}, async t=>{
 assert.equal(process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER,'fixture-cleanup-runner-v1');
 const fixture = await postgresFixture();
 const server = createServer();
 t.after(async()=>{
  try {
   if (server.listening) await new Promise<void>((resolve,reject)=>{
    server.close(error=>error?reject(error):resolve());
    server.closeAllConnections();
   });
  } finally { await fixture.close(); }
 });

 const runtime = new URL(fixture.runtimeUrl).username;
 assert.match(runtime,/^pm_test_[a-f0-9]{12}$/);
 await fixture.admin.query(`grant pm_workspace_writer to ${runtime}`);
 await fixture.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'CSV-03 synthetic export reads')",[scope]);
 const seed = projectReviewFixture();
 seed.members = seed.members.map(member=>({...member,email:`${member.id}@example.invalid`}));
 const demos = Array.from({length:101},(_,index)=>task(`csv-visible-${index+1}`,'alice',{
  title:index===0?escapedText:`${search} ${index+1}`,status:'IN_PROGRESS',estimatedHours:1,
 }));
 seed.tasks.push(...demos,
  task(hiddenId,'bob',{title:search+' excluded Team',workstream:'WS_B',status:'IN_PROGRESS',estimatedHours:1}),
  task(differentStatusId,'alice',{title:search+' different status',status:'DONE',estimatedHours:1}));
 const empty: State = {members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
 await fixture.admin.query('begin');
 try {
  await writePmState(fixture.admin,scope,empty,seed);
  await fixture.admin.query('commit');
 } catch(error) {
  await fixture.admin.query('rollback');
  throw error;
 }

 await new Promise<void>((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});
 });
 const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const secret = randomBytes(48).toString('base64url');
 const store = Object.assign(Object.create(PostgresStateStore.prototype),{
  scope,pool:fixture.pool,active:null,
 }) as PostgresStateStore;
 const handler = createApiHandler({mode:'google',origin,secret,googleClientId:'synthetic',workspaceId:scope},
  new Repository(store),undefined,undefined,undefined,{log:()=>{}});
 server.on('request',(request,response)=>{void handler(request,response);});
 const sessions = new Map(seed.members.filter(member=>['pm','alice'].includes(member.id))
  .map(member=>[member.id,issueSession(member,secret)]));

 async function read<T>(actor:'pm'|'alice',route:string,params:URLSearchParams):Promise<T> {
  const session = sessions.get(actor)!;
  const reply = await fetch(`${origin}${route}?${params}`,{
   headers:{Cookie:`pm_session=${session.token}`},redirect:'error',signal:AbortSignal.timeout(15_000),
  });
  assert.equal(reply.status,200);
  const body = await reply.text();
  assert.equal([session.token,session.claims.csrf,...seed.members.map(member=>member.googleSub)]
   .some(value=>body.includes(value)),false,'Export read must omit session and provider identifiers');
  return JSON.parse(body) as T;
 }

 const ledger = async()=> (await fixture.admin.query(
  'select id,title,version from pm_workspace.pm_tasks where scope=$1 order by id',[scope])).rows;
 const before = await ledger();
 for (const actor of ['pm','alice'] as const) {
  const expected = demos.map(row=>row.id);
  if (actor==='pm') expected.push(hiddenId);
  const filters = new URLSearchParams({search,status:'IN_PROGRESS',limit:'100',sort:'due'});
  const first = await read<TaskQueryPage>(actor,'/api/tasks',filters);
  assert.equal(first.items.length,100);
  assert.equal(first.total,expected.length);
  assert.ok(first.nextCursor);
  filters.set('cursor',first.nextCursor);
  const last = await read<TaskQueryPage>(actor,'/api/tasks',filters);
  assert.equal(last.total,expected.length);
  assert.equal(last.nextCursor??'','');
  const items = [...first.items,...last.items];
  assert.deepEqual(items.map(row=>row.id).sort(),expected.sort());
  assert.equal(items.find(row=>row.id===firstId)?.title,escapedText);

  const actual = await read<ActualRow[]>(actor,'/api/fte/actual-detail',
   new URLSearchParams({weekStart:'2026-09-14',workType:'PROJECT'}));
  const projection = actual.map(row=>[row.taskId,row.date,row.creditedHours,row.workType]);
  const visible = ['blocked','2026-09-15',2,'PROJECT'];
  const excluded = ['hidden-task','2026-09-15',9,'PROJECT'];
  assert.deepEqual(projection,actor==='pm'?[visible,excluded]:[visible]);
 }
 assert.deepEqual(await ledger(),before);
 console.info(JSON.stringify({outcome:'CSV-03',taskExportPagesPerRole:2,taskTotals:{admin:102,member:101},
  actualRows:{admin:2,member:1},fixture:'isolated PostgreSQL',releaseEvidence:false}));
});
