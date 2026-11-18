import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore} from '../server/kpi-store.ts';

const url = 'postgresql://unused:unused@fixture.supabase.co/postgres';

function deferred() {
 let resolve!: () => void;
 const promise = new Promise<void>(r => { resolve = r; });
 return {promise, resolve};
}
function observe<T>(promise: Promise<T>) {
 return promise.then(
  value => ({ok: true as const, value}),
  error => ({ok: false as const, error})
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

// Follow only diagnostic data properties and array elements, never getters or
// arbitrary object properties. The fixture supplies no proxies.
function containsDiagnostic(root: unknown, target: unknown): boolean {
 const seen = new Set<unknown>();
 const queue: unknown[] = [root];
 for (let count = 0; queue.length && count < 128; count++) {
  const value = queue.shift();
  if (value === target) return true;
  if (value === null || typeof value !== 'object' || seen.has(value)) continue;
  seen.add(value);
  if (Array.isArray(value)) {
   const length = Object.getOwnPropertyDescriptor(value, 'length');
   const n = length && 'value' in length && typeof length.value === 'number'
    ? Math.min(length.value, 128) : 0;
   for (let i = 0; i < n; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (descriptor && 'value' in descriptor) queue.push(descriptor.value);
   }
  } else if (value instanceof Error) {
   for (const key of ['transactionErrors', 'cause', 'errors']) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && 'value' in descriptor) queue.push(descriptor.value);
   }
  }
 }
 return false;
}

// This fixture contains only plain Error objects and arrays; inspect diagnostic
// data properties without traversing unrelated caller-owned values.
function hasDiagnosticCycle(root: unknown): boolean {
 const active = new Set<object>(), done = new Set<object>();
 const visit = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (active.has(value)) return true;
  if (done.has(value)) return false;
  active.add(value);
  const keys = Array.isArray(value) ? Object.keys(value) : value instanceof Error ? ['transactionErrors', 'cause', 'errors'] : [];
  for (const key of keys) {
   const d = Object.getOwnPropertyDescriptor(value, key);
   if (d && 'value' in d && visit(d.value)) return true;
  }
  active.delete(value); done.add(value);
  return false;
 };
 return visit(root);
}

class FakeClient extends EventEmitter {
 readonly events: string[] = [];
 readonly afterRelease: string[] = [];
 readonly releaseArgs: unknown[] = [];
 readonly entered = deferred();
 readonly gate = deferred();
 readonly queryError = new Error('synthetic held audit query failure');
 released = false;
 held = false;

 async query(sql: string, params: unknown[] = []): Promise<{command: string; rows: unknown[]}> {
  this.events.push(`sql:${sql}`);
  if (this.released) this.afterRelease.push(sql);
  if (sql === 'insert into pm_workspace.kpi_audit(id,body) values($1,$2)') {
   if (this.held || params[0] !== 'held') throw new Error('Unexpected audit fixture query');
   this.held = true;
   this.entered.resolve();
   await this.gate.promise;
   this.events.push('held-query-settled');
   throw this.queryError;
  }
  if (sql === 'begin' || sql === "set local lock_timeout='5s'" ||
      sql === "select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))" ||
      sql === 'rollback' || sql === 'commit') {
   return {command: sql.split(/\s+/)[0].toUpperCase(), rows: []};
  }
  throw new Error(`Unexpected synthetic SQL: ${sql}`);
 }
 release(error?: unknown) {
  this.events.push('release');
  this.released = true;
  this.releaseArgs.push(error);
 }
}
class FakePool extends EventEmitter {
 readonly client = new FakeClient();
 async connect() { return this.client; }
}

for (const referencesPriorPoison of [false, true]) test(`overlap drain retains held query error (references prior poison: ${referencesPriorPoison})`, {timeout: 15000}, async () => {
 const pool = new FakePool();
 const client = pool.client;
 const store = new PostgresKpiStore(url, 'synthetic', pool as unknown as Pool);
 const callbackExited = deferred();
 let pending: ReturnType<typeof observe<void>> | undefined;
 let second: Awaited<ReturnType<typeof observe<unknown>>> | undefined;
 let outerSettled = false;
 const outer = observe(store.transaction(async tx => {
  try {
   // Observe the first rejection immediately, but let the callback return while
   // it is still pending so the root scope must perform the drain.
   pending = observe(tx.audit({id: 'held'}));
   await client.entered.promise;
   second = await observe(tx.teams());
  } finally { callbackExited.resolve(); }
 })).then(result => { outerSettled = true; return result; });

 let failed = false;
 let failure: unknown;
 const cleanupErrors: unknown[] = [];
 try {
  await bounded(callbackExited.promise, 'callback exit');
  await bounded(turn(), 'drain checkpoint');
  assert.ok(client.held);
  assert.ok(second, 'overlapping operation must settle');
  assert.equal(second.ok, false, 'overlapping operation must reject');
  if (referencesPriorPoison && !second.ok) Object.defineProperty(client.queryError, 'cause', {value: second.error});
  assert.equal(outerSettled, false, 'outer transaction settled before drain');
  assert.equal(client.events.includes('held-query-settled'), false);
  assert.equal(client.events.includes('sql:rollback'), false);
  assert.equal(client.events.includes('sql:commit'), false);
  assert.equal(client.released, false);
  assert.equal(client.events.some(event => event.startsWith('sql:select team_id,team_name,sort_order,is_active from public.teams')), false, 'overlap must be rejected before dispatch');

  client.gate.resolve();
  const result = await bounded(outer, 'outer transaction');
  assert.ok(pending, 'audit observation must exist');
  const first = await bounded(pending, 'audit observation');
  assert.equal(first.ok, false, 'held audit must reject');
  if (!first.ok) assert.ok(containsDiagnostic(first.error, client.queryError), 'audit rejection must retain the query error');
  assert.equal(result.ok, false, 'poisoned transaction must reject');
  if (!result.ok) {
   const outcome = Object.getOwnPropertyDescriptor(result.error, 'outcome');
   assert.equal(outcome && 'value' in outcome ? outcome.value : undefined, 'uncertain');
   assert.ok(containsDiagnostic(result.error, client.queryError), 'outer diagnostic must retain the original query error by identity');
   assert.equal(hasDiagnosticCycle(result.error), false, 'wrapping must not introduce a diagnostic cycle');
  }
  assert.equal(client.events.includes('sql:commit'), false);
  const settledAt = client.events.indexOf('held-query-settled');
  const rollbackAt = client.events.indexOf('sql:rollback');
  assert.ok(settledAt >= 0 && rollbackAt > settledAt, 'rollback must follow held query settlement');
  assert.equal(client.releaseArgs.length, 1);
  assert.ok(client.releaseArgs[0] instanceof Error, 'client must be discarded');
  assert.ok(client.events.indexOf('release') > rollbackAt);
  await bounded(turn(), 'post-release checkpoint');
  assert.deepEqual(client.afterRelease, [], 'SQL dispatched after client release');
 } catch (error) { failed = true; failure = error; }
 finally {
  client.gate.resolve();
  try { await bounded(outer, 'outer cleanup'); } catch (error) { cleanupErrors.push(error); }
  if (pending) try { await bounded(pending, 'audit cleanup'); } catch (error) { cleanupErrors.push(error); }
  try { await bounded(turn(), 'cleanup checkpoint'); } catch (error) { cleanupErrors.push(error); }
 }
 if (cleanupErrors.length) throw new AggregateError([...(failed ? [failure] : []), ...cleanupErrors], 'Fixture cleanup failed');
 if (failed) throw failure;
});
