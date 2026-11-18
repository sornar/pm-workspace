import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client,type PoolClient} from 'pg';
import {ControlledStore, stateFingerprint} from '../server/control-store.ts';
import {SupabaseControl} from '../server/supabase-control.ts';
import type {Activity, State} from '../src/domain/model.ts';
import {fixture, NOW} from './fixtures.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const dummyUrl = 'postgresql://synthetic:synthetic@fixture.supabase.co:5432/fixture';

function event(id: string): Activity {
 return {id, actorId:'synthetic-actor', action:'UPDATE_TASK', entityId:'synthetic-task', detail:id, createdAt:NOW, requestId:`request-${id}`, requestHash:`hash-${id}`, result:{id:'synthetic-task', version:1}, changes:{}};
}

function scenario() {
 const before: State = {...fixture(), current:[], activity:Array.from({length:1501}, (_, i) => event(`old-${i}`))};
 const after = structuredClone(before);
 after.activity.push(event('new-0'));
 let stored = structuredClone(before);
 let saves = 0;
 const inner = {
  load: async () => structuredClone(stored),
  save: async (_before: State, value: State) => {
   saves++;
   stored = structuredClone(value);
  }
 };
 return {before, after, inner, get saves() { return saves; }, get stored() { return structuredClone(stored); }};
}

test('legacy archive ordering uses disposable PostgreSQL SQL', {concurrency:false}, async () => {
 const db = await postgresFixture();
 let runtime: PoolClient | undefined;
 const descriptors = new Map<string, PropertyDescriptor>();
 const proto = Client.prototype;
 try {
  const login = decodeURIComponent(new URL(db.runtimeUrl).username);
  assert.match(login, /^pm_test_[0-9a-f]{12}$/);
  // Fixture-only privileges for this generated login; no service role is changed.
  await db.admin.query(`grant pm_workspace_writer to ${login}`);
  runtime = await db.pool.connect();
  // Capture real methods before patching the prototype.
  const realQuery = runtime.query.bind(runtime);
  const adminQuery = db.admin.query.bind(db.admin);
  for (const name of ['connect', 'query', 'end']) {
   const descriptor = Object.getOwnPropertyDescriptor(proto, name);
   assert.ok(descriptor && typeof descriptor.value === 'function');
   descriptors.set(name, descriptor);
  }
  const routed = new WeakSet<Client>();
  const log: string[] = [];
  let phase: 'archive' | 'complete' = 'archive';
  let failArchive = false;
  let injected = false;
  const replace = (name: string, value: unknown) => Object.defineProperty(proto, name, {...descriptors.get(name)!, value});

  // Connection shim only: actual adapter SQL runs on the opened local fixture
  // connection. This does not test Supabase TLS or provider semantics.
  replace('connect', function(this: Client) {
   const params = (this as unknown as {connectionParameters: {host: string; user: string; database: string}}).connectionParameters;
   if (params.host === 'fixture.supabase.co') {
    assert.equal(params.user, 'synthetic');
    assert.equal(params.database, 'fixture');
    routed.add(this);
    return Promise.resolve();
   }
   throw Error('UNEXPECTED_TEST_CONNECTION');
  });
  replace('query', async function(this: Client, ...args: unknown[]) {
   if (!routed.has(this)) throw Error('UNEXPECTED_TEST_QUERY');
   const sql = args[0] as string;
   assert.equal(typeof sql, 'string');
   if (failArchive && !injected && sql.includes('where r.request_hash <>')) {
    injected = true;
    // A real SQL error after receipt insertion forces the transaction to abort.
    return Reflect.apply(realQuery, runtime, ['select 1 / 0']);
   }
   const result = await Reflect.apply(realQuery, runtime, args);
   if (sql.startsWith('insert into pm_workspace.pending_writes')) log.push('prepare');
   if (sql === 'commit') log.push(phase);
   if (sql === 'rollback') log.push('rollback');
   return result;
  });
  replace('end', async function(this: Client) {
   if (!routed.has(this)) throw Error('UNEXPECTED_TEST_END');
   try { await Reflect.apply(realQuery, runtime, ['select pg_advisory_unlock_all()']); }
   finally { routed.delete(this); }
  });

  const gate = await adminQuery("select to_jsonb(d) as row from pm_workspace.kpi_documents d where kind='system' and id='writes'");
  assert.equal(gate.rowCount, 1);
  const gateRow = gate.rows[0].row;
  const scope = `synthetic-${randomUUID()}`;
  const h = scenario();
  const save = () => store.withWriter(() => store.save(h.before, h.after));
  const store = new ControlledStore({
   load: h.inner.load,
   save: async (before, after) => { log.push('save'); await h.inner.save(before, after); phase = 'complete'; }
  }, new SupabaseControl(dummyUrl, scope));
  const rows = async (s: string) => {
   const events = await adminQuery('select id from pm_workspace.activity_events where scope=$1 order by id', [s]);
   const receipts = await adminQuery('select actor_id, request_id, request_hash, result from pm_workspace.request_receipts where scope=$1 order by request_id', [s]);
   const pending = await adminQuery('select id, expected_fingerprint, events from pm_workspace.pending_writes where scope=$1', [s]);
   return {events:events.rows, receipts:receipts.rows, pending:pending.rows};
  };
  const empty = async (s: string) => assert.deepEqual(await rows(s), {events:[], receipts:[], pending:[]});

  await adminQuery("update pm_workspace.kpi_documents set body=$1::jsonb where kind='system' and id='writes'", ['null']);
  await assert.rejects(save(), {code:'READ_ONLY'});
  await empty(scope);
  assert.equal(h.saves, 0);
  assert.deepEqual(log, []);

  await adminQuery("delete from pm_workspace.kpi_documents where kind='system' and id='writes'");
  await assert.rejects(save(), {code:'READ_ONLY'});
  await empty(scope);
  assert.equal(h.saves, 0);
  assert.deepEqual(log, []);

  await adminQuery('insert into pm_workspace.kpi_documents select (jsonb_populate_record(null::pm_workspace.kpi_documents, $1::jsonb)).*', [JSON.stringify(gateRow)]);
  await adminQuery("update pm_workspace.kpi_documents set body=$1::jsonb where kind='system' and id='writes'", [JSON.stringify({readOnly:false})]);
  await save();
  assert.deepEqual(log, ['prepare', 'archive', 'archive', 'archive', 'archive', 'archive', 'archive', 'save', 'complete']);
  assert.equal(h.saves, 1);
  assert.deepEqual(h.stored.activity, h.after.activity.slice(-1000));
  assert.equal(h.stored.activity.length, 1000);
  const expected = [...h.before.activity.slice(0, 502), h.after.activity.at(-1)!];
  const actual = await rows(scope);
  assert.deepEqual(actual.pending, []);
  assert.deepEqual(actual.events.map(r => r.id).sort(), expected.map(e => e.id).sort());
  assert.deepEqual(actual.receipts.map(r => ({actorId:r.actor_id, requestId:r.request_id, requestHash:r.request_hash, result:r.result})).sort((a,b) => a.requestId.localeCompare(b.requestId)), expected.map(e => ({actorId:e.actorId, requestId:e.requestId, requestHash:e.requestHash, result:e.result})).sort((a,b) => a.requestId!.localeCompare(b.requestId!)));
  assert.equal(actual.events.length, 503);
  assert.equal(actual.receipts.length, 503);

  const failureScope = `synthetic-${randomUUID()}`;
  const failed = scenario();
  const failureStore = new ControlledStore(failed.inner, new SupabaseControl(dummyUrl, failureScope));
  log.length = 0;
  phase = 'archive';
  failArchive = true;
  await assert.rejects(failureStore.withWriter(() => failureStore.save(failed.before, failed.after)), {code:'22012'});
  assert.equal(injected, true);
  assert.deepEqual(log, ['prepare', 'rollback']);
  assert.equal(failed.saves, 0);
  const afterFailure = await rows(failureScope);
  assert.deepEqual(afterFailure.events, []);
  assert.deepEqual(afterFailure.receipts, []);
  assert.equal(afterFailure.pending.length, 1);
  assert.equal(afterFailure.pending[0].expected_fingerprint, stateFingerprint({...failed.after, activity:failed.after.activity.slice(-1000)}));
  assert.deepEqual(afterFailure.pending[0].events, [failed.after.activity.at(-1)]);
  await assert.rejects(failureStore.withWriter(() => failureStore.load()), {code:'WRITE_UNCERTAIN'});
  assert.deepEqual(await rows(failureScope), afterFailure);
  assert.equal(failed.saves, 0);
 } finally {
  try {
   for (const [name, descriptor] of descriptors) Object.defineProperty(proto, name, descriptor);
  } finally {
   try { runtime?.release(); } finally { await db.close(); }
  }
 }
});
