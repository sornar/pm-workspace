import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore, type KpiRow} from '../server/kpi-store.ts';

const url = 'postgresql://unused:unused@fixture.supabase.co/postgres';
const row = {id: 1, name: 'Synthetic', owner: 'Owner', team: 'Team', team_id: 'T', workstream_id: null, target: 1, actual: 0} as KpiRow;

function deferred() {
 let resolve!: () => void;
 const promise = new Promise<void>(r => { resolve = r; });
 return {promise, resolve};
}
function observe<T>(promise: Promise<T>, onSettled: () => void = () => {}) {
 return promise.then(
  value => { onSettled(); return {ok: true as const, value}; },
  error => { onSettled(); return {ok: false as const, error}; }
 );
}
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  return await Promise.race([promise, new Promise<never>((_, reject) => {
   timer = setTimeout(() => reject(new Error(`Fixture deadline: ${label}`)), 2000);
  })]);
 } finally { if (timer !== undefined) clearTimeout(timer); }
}
function turn() { return new Promise<void>(resolve => setImmediate(resolve)); }
function contains(root: unknown, target: unknown): boolean {
 const seen = new Set<unknown>();
 function visit(value: unknown): boolean {
  if (value === target) return true;
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key => {
   const descriptor = Object.getOwnPropertyDescriptor(value, key);
   return !!descriptor && 'value' in descriptor && visit(descriptor.value);
  });
 }
 return visit(root);
}

class Client extends EventEmitter {
 readonly events: string[] = [];
 readonly afterRelease: string[] = [];
 readonly releaseArgs: unknown[] = [];
 readonly entered = deferred();
 readonly gate = deferred();
 holdTeam = false;
 held = false;
 heldQuerySettled = false;
 released = false;
 stagedReceipts: string[] = [];
 committedReceipts: string[] = [];

 query(sql: string, params: unknown[] = []): Promise<{command: string; rows: unknown[]}> {
  this.events.push(`sql:${sql}`);
  if (this.released) this.afterRelease.push(sql);
  const hold = this.holdTeam && !this.held && sql.startsWith('select team_id,team_name,is_active from public.teams');
  if (hold) { this.held = true; this.entered.resolve(); }
  const operation = (async () => {
   if (hold) await this.gate.promise;
   if (sql === 'begin') this.stagedReceipts = [...this.committedReceipts];
   else if (sql === "set local lock_timeout='5s'" || sql.startsWith('select pg_advisory_xact_lock(')) { /* setup */ }
   else if (sql.startsWith('savepoint ') || sql.startsWith('rollback to savepoint ') || sql.startsWith('release savepoint ')) { /* synthetic savepoint */ }
   else if (sql.startsWith('select team_id,team_name,is_active from public.teams'))
    return {command: 'SELECT', rows: [{team_id: 'T', team_name: 'Team', is_active: true}]};
   else if (sql.startsWith('select id,"teamId" as team_id,coalesce(active,true) as is_active from pm_workspace.pm_workstreams'))
    return {command: 'SELECT', rows: []};
   else if (sql.startsWith('insert into public.kpis')) return {command: 'INSERT', rows: [row]};
   else if (sql.startsWith('insert into pm_workspace.kpi_receipts')) this.stagedReceipts.push(String(params[0]));
   else if (sql === 'commit') this.committedReceipts = [...this.stagedReceipts];
   else if (sql === 'rollback') this.stagedReceipts = [...this.committedReceipts];
   else throw new Error(`Unexpected synthetic SQL: ${sql}`);
   return {command: sql.split(/\s+/)[0].toUpperCase(), rows: []};
  })();
  if (!hold) return operation;
  return operation.then(
   result => { this.heldQuerySettled = true; this.events.push('held-query-settled'); return result; },
   error => { this.heldQuerySettled = true; this.events.push('held-query-settled'); throw error; }
  );
 }
 release(error?: unknown) {
  this.events.push('release');
  this.released = true;
  this.releaseArgs.push(error);
 }
}
function fixture() {
 const client = new Client();
 const pool = {on() { return this; }, async connect() { return client; }} as unknown as Pool;
 return {client, store: new PostgresKpiStore(url, 'synthetic', pool)};
}

for (const scope of ['root', 'child'] as const) for (const mode of ['return', 'throw'] as const) {
 test(`${scope} ${mode} drains an abandoned put before transaction cleanup`, {timeout: 15000}, async () => {
  const {client, store} = fixture();
  client.holdTeam = true;
  const callbackExited = deferred();
  const businessError = new Error('synthetic business error');
  let pending: ReturnType<typeof observe<KpiRow[]>> | undefined;
  let putSettled = false;
  let outerSettled = false;
  const outer = observe(store.transaction(async tx => {
   const body = async () => {
    try {
     pending = observe(tx.put([row]), () => { putSettled = true; client.events.push('put-settled'); });
     await client.entered.promise;
     if (mode === 'throw') throw businessError;
     return 1;
    } finally {
     client.events.push('callback-exit');
     callbackExited.resolve();
    }
   };
   return scope === 'child' ? tx.withSavepoint(body) : body();
  }), () => { outerSettled = true; client.events.push('outer-settled'); });

  let failure: unknown;
  let failed = false;
  const cleanupErrors: unknown[] = [];
  try {
   await bounded(callbackExited.promise, 'callback exit');
   await bounded(turn(), 'event-loop turn after callback exit');
   assert.ok(client.events.includes('sql:savepoint kpi_put'));
   assert.ok(client.held);
   assert.equal(outerSettled, false, 'outer transaction settled before drain');
   assert.equal(putSettled, false, 'held put finished before its gate opened');
   assert.equal(client.heldQuerySettled, false);
   assert.equal(client.events.includes('sql:commit'), false);
   assert.equal(client.events.includes('sql:rollback'), false);
   assert.equal(client.released, false);

   client.gate.resolve();
   const result = await bounded(outer, 'outer transaction');
   assert.equal(result.ok, false, 'abandoned operation must fail the transaction');
   if (!result.ok) {
    assert.equal((result.error as {outcome?: unknown})?.outcome, 'uncertain');
    if (mode === 'throw') assert.ok(contains(result.error, businessError), 'business error must be retained');
   }
   assert.ok(pending);
   await bounded(pending, 'put observation');
   await bounded(turn(), 'post-settlement turn');
   assert.equal(client.events.includes('sql:commit'), false);
   const settledAt = client.events.indexOf('held-query-settled');
   const rollbackAt = client.events.indexOf('sql:rollback');
   assert.ok(settledAt >= 0 && rollbackAt > settledAt, 'outer rollback must follow held query settlement');
   assert.equal(client.releaseArgs.length, 1);
   assert.ok(client.releaseArgs[0], 'uncertain client must be discarded');
   assert.ok(client.events.indexOf('release') > rollbackAt);
   assert.deepEqual(client.afterRelease, [], 'SQL dispatched after client release');
  } catch (error) { failed = true; failure = error; }
  finally {
   client.gate.resolve();
   try { await bounded(outer, 'outer cleanup'); } catch (error) { cleanupErrors.push(error); }
   if (pending) try { await bounded(pending, 'put cleanup'); } catch (error) { cleanupErrors.push(error); }
   try { await bounded(turn(), 'cleanup turn'); } catch (error) { cleanupErrors.push(error); }
  }
  if (cleanupErrors.length) throw new AggregateError([...(failed ? [failure] : []), ...cleanupErrors], 'Fixture cleanup failed');
  if (failed) throw failure;
 });
}

test('serial child put and parent receipt commit normally', {timeout: 15000}, async () => {
 const {client, store} = fixture();
 const result = await bounded(observe(store.transaction(async tx => {
  const child = await tx.withSavepoint(async () => tx.put([row]));
  assert.equal(child.ok, true);
  if (child.ok) assert.equal(child.value[0].id, 1);
  await tx.writeReceipt('serial', {ok: true});
  return 'done';
 })), 'serial control');
 assert.equal(result.ok, true);
 if (result.ok) assert.equal(result.value, 'done');
 assert.ok(client.events.includes('sql:savepoint kpi_command_work'));
 assert.ok(client.events.includes('sql:savepoint kpi_put'));
 assert.ok(client.events.includes('sql:commit'));
 assert.equal(client.events.includes('sql:rollback'), false);
 assert.deepEqual(client.committedReceipts, ['serial']);
 assert.equal(client.releaseArgs.length, 1);
 assert.equal(client.releaseArgs[0], undefined);
 await bounded(turn(), 'serial post-release turn');
 assert.deepEqual(client.afterRelease, []);
});

for (const mode of ['overlap', 'abandoned-rejection'] as const) {
 test(`${mode} drains before cleanup and never dispatches a later receipt`, {timeout: 15000}, async () => {
  const {client, store} = fixture();
  client.holdTeam = true;
  const callbackExited = deferred();
  let pending: ReturnType<typeof observe<KpiRow[]>> | undefined;
  const outer = observe(store.transaction(async tx => {
   try {
    const put = tx.put([row]);
    if (mode === 'overlap') pending = observe(put);
    else void put;
    await client.entered.promise;
    if (mode === 'overlap') {
     const second = await observe(tx.writeReceipt('must-not-run', {ok: true}));
     assert.equal(second.ok, false);
    }
   } finally { callbackExited.resolve(); }
  }));

  let failed = false;
  let failure: unknown;
  const cleanupErrors: unknown[] = [];
  try {
   await bounded(callbackExited.promise, `${mode} callback exit`);
   await bounded(turn(), `${mode} drain checkpoint`);
   assert.equal(client.events.includes('sql:rollback'), false);
   assert.equal(client.events.includes('sql:commit'), false);
   assert.equal(client.released, false);
   assert.equal(client.events.some(event => event.startsWith('sql:insert into pm_workspace.kpi_receipts')), false);
   client.gate.resolve();
   const result = await bounded(outer, `${mode} transaction`);
   assert.equal(result.ok, false);
   if (!result.ok) assert.equal((result.error as {outcome?: unknown})?.outcome, 'uncertain');
   assert.ok(client.events.indexOf('sql:rollback') > client.events.indexOf('held-query-settled'));
   assert.ok(client.releaseArgs[0]);
   assert.deepEqual(client.afterRelease, []);
   if (pending) await bounded(pending, `${mode} pending put`);
   await bounded(turn(), `${mode} unhandled-rejection checkpoint`);
  } catch (error) { failed = true; failure = error; }
  finally {
   client.gate.resolve();
   try { await bounded(outer, `${mode} cleanup`); } catch (error) { cleanupErrors.push(error); }
   if (pending) try { await bounded(pending, `${mode} pending cleanup`); } catch (error) { cleanupErrors.push(error); }
  }
  if (cleanupErrors.length) throw new AggregateError([...(failed ? [failure] : []), ...cleanupErrors], 'Fixture cleanup failed');
  if (failed) throw failure;
 });
}
