import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {isNativeError, isProxy} from 'node:util/types';
import type {Pool} from 'pg';
import {PostgresKpiStore, type KpiRow} from '../server/kpi-store.ts';

// All SQL and state are synthetic; the injected pool never opens a connection.
const url = 'postgresql://unused:unused@fixture.supabase.co/postgres';
const row = {id: 1, name: 'Synthetic', owner: 'Owner', team: 'Team', team_id: 'T', workstream_id: 'W', target: 1, actual: 0} as KpiRow;
type Stage = 'team' | 'workstream' | 'insert';
const stageOf = (sql: string): Stage | undefined => {
 if (sql.startsWith('select team_id,team_name,is_active from public.teams')) return 'team';
 if (sql.startsWith('select id,"teamId" as team_id,coalesce(active,true) as is_active from pm_workspace.pm_workstreams')) return 'workstream';
 if (sql.startsWith('insert into public.kpis')) return 'insert';
};
const observe = <T>(p: Promise<T>) => p.then(value => ({ok: true as const, value}), error => ({ok: false as const, error}));
async function bounded<T>(p: Promise<T>): Promise<T> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  return await Promise.race([p, new Promise<never>((_, reject) => {
   timer = setTimeout(() => reject(new Error('Synthetic fixture deadline')), 2000);
  })]);
 } finally { if (timer !== undefined) clearTimeout(timer); }
}

// Only used for the ordinary Error fixture. Inspect data descriptors, not getters.
function contains(root: unknown, target: unknown): boolean {
 const seen = new Set<unknown>();
 function visit(value: unknown): boolean {
  if (value === target) return true;
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key => {
   const d = Object.getOwnPropertyDescriptor(value, key);
   return !!d && 'value' in d && visit(d.value);
  });
 }
 return visit(root);
}
// Used only for the BigInt fixture's ordinary Error graph.
function containsTypeError(root: unknown): boolean {
 const seen = new Set<unknown>();
 const visit = (value: unknown): boolean => {
  if (value instanceof TypeError) return true;
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key => {
   const d = Object.getOwnPropertyDescriptor(value, key);
   return !!d && 'value' in d && visit(d.value);
  });
 };
 return visit(root);
}
function containsDiagnosticValue(root: unknown, target: unknown): boolean {
 const seen = new Set<unknown>(), queue: unknown[] = [root];
 while (queue.length) {
  const value = queue.shift();
  if (Object.is(value, target)) return true;
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value) || isProxy(value)) continue;
  seen.add(value);
  const keys = Array.isArray(value) ? Object.keys(value) : isNativeError(value) ? ['transactionErrors', 'cause', 'errors'] : [];
  for (const key of keys) {
   const d = Object.getOwnPropertyDescriptor(value, key);
   if (d && 'value' in d) queue.push(d.value);
  }
 }
 return false;
}
function diagnosticHasCycle(root: unknown): boolean {
 const active = new Set<object>(), done = new Set<object>();
 const visit = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object' || isProxy(value)) return false;
  if (active.has(value)) return true;
  if (done.has(value)) return false;
  active.add(value);
  const keys = Array.isArray(value) ? Object.keys(value) : isNativeError(value) ? ['transactionErrors', 'cause', 'errors'] : [];
  for (const key of keys) {
   const d = Object.getOwnPropertyDescriptor(value, key);
   if (d && 'value' in d && visit(d.value)) return true;
  }
  active.delete(value); done.add(value);
  return false;
 };
 return visit(root);
}
function ownValue(value: unknown, key: string): unknown {
 if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
 const d = Object.getOwnPropertyDescriptor(value, key);
 return d && 'value' in d ? d.value : undefined;
}

type State = {rows: number[]; receipts: string[]};
class Client extends EventEmitter {
 readonly statements: string[] = [];
 readonly releases: unknown[] = [];
 readonly afterRelease: string[] = [];
 staged: State = {rows: [], receipts: []};
 committed: State = {rows: [], receipts: []};
 snapshots = new Map<string, State>();
 failStage?: Stage;
 failure: unknown;
 fired = false;
 aborted = false;
 released = false;
 rollbackFailure?: Error;
 releaseFailure?: Error;
 async query(sql: string, params: unknown[] = []): Promise<{command: string; rows: unknown[]}> {
  this.statements.push(sql);
  if (this.released) this.afterRelease.push(sql);
  if (sql === 'rollback' && this.rollbackFailure) throw this.rollbackFailure;
  const stage = stageOf(sql);
  if (stage && stage === this.failStage && !this.fired) {
   this.fired = true;
   this.aborted = true;
   throw this.failure;
  }
  if (this.aborted && sql !== 'rollback' && !sql.startsWith('rollback to savepoint ')) throw new Error('Synthetic transaction is aborted');
  if (sql === 'begin') this.staged = structuredClone(this.committed);
  else if (sql === "set local lock_timeout='5s'" || sql.startsWith('select pg_advisory_xact_lock(')) { /* setup */ }
  else if (sql.startsWith('savepoint ')) this.snapshots.set(sql.slice(10), structuredClone(this.staged));
  else if (sql.startsWith('rollback to savepoint ')) {
   const prior = this.snapshots.get(sql.slice(22));
   if (!prior) throw new Error('Unknown synthetic savepoint');
   this.staged = structuredClone(prior);
   this.aborted = false;
  } else if (sql.startsWith('release savepoint ')) {
   if (!this.snapshots.delete(sql.slice(18))) throw new Error('Unknown synthetic savepoint');
  } else if (stage === 'team') return {command: 'SELECT', rows: [{team_id: 'T', team_name: 'Team', is_active: true}]};
  else if (stage === 'workstream') return {command: 'SELECT', rows: [{id: 'W', team_id: 'T', is_active: true}]};
  else if (stage === 'insert') {
   if (/on conflict\(id\) do update set\s+returning/i.test(sql)) throw new Error('Synthetic malformed update clause');
   this.staged.rows.push(row.id);
   return {command: 'INSERT', rows: [row]};
  } else if (sql.startsWith('insert into pm_workspace.kpi_receipts')) this.staged.receipts.push(String(params[0]));
  else if (sql === 'commit') this.committed = structuredClone(this.staged);
  else if (sql === 'rollback') { this.staged = structuredClone(this.committed); this.aborted = false; }
  else throw new Error(`Unexpected synthetic SQL: ${sql}`);
  return {command: sql.split(/\s+/)[0].toUpperCase(), rows: []};
 }
 release(error?: unknown) { this.released = true; this.releases.push(error); if (this.releaseFailure) throw this.releaseFailure; }
}
class FakePool extends EventEmitter {
 readonly client: Client;
 constructor(client: Client) { super(); this.client = client; }
 async connect() { return this.client; }
 async end() { /* no resources */ }
}
function fixture() {
 const client = new Client();
 const pool = new FakePool(client);
 return {client, store: new PostgresKpiStore(url, 'synthetic', pool as unknown as Pool)};
}

for (const stage of ['team', 'workstream', 'insert'] as const)
for (const scope of ['root', 'child'] as const)
for (const kind of ['error', 'undefined', 'null', 'getter', 'proxy'] as const)
for (const mode of ['catch', 'ignore'] as const) {
 test(`${scope}: ${mode} ${kind} rejection at put ${stage} cannot write a receipt`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  let getterReads = 0, proxyTraps = 0;
  const ordinary = new Error('synthetic SQL rejection');
  const hostile = new Error('synthetic hostile rejection');
  Object.defineProperty(hostile, 'message', {get() { getterReads++; throw new Error('untrusted getter'); }});
  const proxy = new Proxy(new Error('synthetic proxy rejection'), {
   getPrototypeOf() { proxyTraps++; throw new Error('untrusted proxy trap'); },
   get() { proxyTraps++; throw new Error('untrusted proxy trap'); }
  });
  const failure = kind === 'error' ? ordinary : kind === 'undefined' ? undefined : kind === 'null' ? null : kind === 'getter' ? hostile : proxy;
  client.failStage = stage;
  client.failure = failure;
  let bodyEntered = false, putRejected = false, receiptAttempts = 0;
  const run = observe(store.transaction(async tx => {
   const receipt = async () => {
    receiptAttempts++;
    await tx.writeReceipt('must-not-run', {ok: true}).then(() => {}, () => {});
   };
   const body = async () => {
    bodyEntered = true;
    if (mode === 'catch') await tx.put([row]).catch(() => { putRejected = true; });
    else { void tx.put([row]); await new Promise<void>(resolve => setImmediate(resolve)); }
    await receipt();
   };
   if (scope === 'child') {
    try { await tx.withSavepoint(body); } catch { /* caller continues */ }
    await receipt();
   } else await body();
   return 'caller continued';
  }));
  try {
   const result = await bounded(run);
   assert.equal(bodyEntered, true);
   assert.equal(client.fired, true, 'the selected SQL must actually reject');
   if (mode === 'catch') assert.equal(putRejected, true, 'the put rejection must reach the caller');
   assert.ok(receiptAttempts > 0, 'the caller must attempt a receipt');
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
   assert.equal(client.statements.includes('commit'), false);
   assert.ok(client.statements.includes('rollback'));
   assert.deepEqual(client.committed, {rows: [], receipts: []});
   assert.equal(client.releases.length, 1);
   assert.ok(client.releases[0], 'uncertain client must be discarded');
   assert.deepEqual(client.afterRelease, []);
   assert.equal(result.ok, false, 'ignored SQL rejection must make the result uncertain');
   if (!result.ok) {
    // Do not inspect the hostile rejection itself, even if it escaped directly.
    assert.notEqual(result.error, hostile);
    assert.notEqual(result.error, proxy);
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    if (kind === 'error') assert.ok(contains(result.error, ordinary), 'original SQL rejection must be retained');
   }
   assert.equal(getterReads, 0, 'untrusted error getter must not be invoked');
   assert.equal(proxyTraps, 0, 'untrusted error proxy traps must not be invoked');
  } finally { await bounded(store.close()); }
 });
}

for (const scope of ['root', 'child'] as const) {
 test(`${scope}: caught put serialization error cannot write a receipt`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const invalid = {...row, target: 1n} as KpiRow;
  let original: unknown;
  const run = observe(store.transaction(async tx => {
   const body = async () => { await tx.put([invalid]).catch(error => { original = error; }); };
   if (scope === 'child') await tx.withSavepoint(body).catch(() => {}); else await body();
   await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
  }));
  try {
   const result = await bounded(run);
   assert.ok(containsTypeError(original), 'the caught diagnostic must retain the serialization TypeError');
   assert.equal(client.statements.some(sql => sql.startsWith('insert into public.kpis')), false);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
   assert.equal(client.statements.includes('commit'), false);
   assert.ok(client.statements.includes('rollback'));
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(contains(result.error, original));
   }
   assert.deepEqual(client.committed, {rows: [], receipts: []});
   assert.ok(client.releases[0]);
  } finally { await bounded(store.close()); }
 });

 for (const overlap of [false, true]) test(`${scope}: serialization fault retains original error (overlap: ${overlap})`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const marker = new Error('synthetic serialization failure');
  let injectedTeams = false;
  const run = observe(store.transaction(async tx => {
   const invalid = {...row, extra: {toJSON() {
    if (overlap) { injectedTeams = true; void tx.teams(); }
    throw marker;
   }}} as KpiRow;
   const body = async () => { await tx.put([invalid]).catch(() => {}); };
   if (scope === 'child') await tx.withSavepoint(body).catch(() => {}); else await body();
   await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
  }));
  try {
   const result = await bounded(run);
   assert.equal(injectedTeams, overlap);
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(contains(result.error, marker), 'the original serialization error must be retained');
   }
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
   assert.equal(client.statements.includes('commit'), false);
   assert.ok(client.statements.includes('rollback'));
   assert.ok(client.releases[0]);
  } finally { await bounded(store.close()); }
 });

 for (const kind of ['undefined', 'null', 'proxy', 'getter'] as const) test(`${scope}: serialization throws ${kind} without dispatching a receipt`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  let traps = 0;
  const proxy = new Proxy(new Error('synthetic proxy'), {
   getPrototypeOf() { traps++; throw new Error('untrusted trap'); },
   get() { traps++; throw new Error('untrusted trap'); }
  });
  const hostile = new Error('synthetic accessor');
  Object.defineProperty(hostile, 'message', {get() { traps++; throw new Error('untrusted getter'); }});
  const thrown = kind === 'undefined' ? undefined : kind === 'null' ? null : kind === 'proxy' ? proxy : hostile;
  const invalid = {...row, extra: {toJSON() { throw thrown; }}} as KpiRow;
  const run = observe(store.transaction(async tx => {
   const body = async () => { await tx.put([invalid]).catch(() => {}); };
   if (scope === 'child') await tx.withSavepoint(body).catch(() => {}); else await body();
   await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
  }));
  try {
   const result = await bounded(run);
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.notEqual(result.error, proxy);
    assert.notEqual(result.error, hostile);
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(containsDiagnosticValue(result.error, thrown), 'the thrown value must be retained without inspecting it');
   }
   assert.equal(traps, 0);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
   assert.equal(client.statements.includes('commit'), false);
   assert.ok(client.statements.includes('rollback'));
   assert.ok(client.releases[0]);
  } finally { await bounded(store.close()); }
 });

 test(`${scope}: a failed serialization poison notification preserves errors without a new cycle`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const descriptor = Object.getOwnPropertyDescriptor(Object, 'is');
  assert.ok(descriptor && 'value' in descriptor);
  const originalIs = descriptor.value as typeof Object.is;
  const marker = new Error('synthetic serialization failure');
  let signalError: Error | undefined, fresh: unknown;
  const restore = () => { Object.defineProperty(Object, 'is', descriptor); };
  try {
   const result = await bounded(observe(store.transaction(async tx => {
    const invalid = {...row, extra: {toJSON() {
     void tx.teams(); // This poisons the active scope before serialization fails.
     Object.defineProperty(Object, 'is', {...descriptor, value: function(candidate: unknown, other: unknown) {
      const message = isNativeError(candidate) && !isProxy(candidate) ? Object.getOwnPropertyDescriptor(candidate, 'message') : undefined;
      if (message && 'value' in message && message.value === 'KPI put serialization failed.') {
       fresh = candidate;
       signalError = new Error('synthetic poison signal failure');
       Object.defineProperty(signalError, 'cause', {value: candidate});
       throw signalError;
      }
      return originalIs(candidate, other);
     }});
     throw marker;
    }}} as KpiRow;
    const body = async () => {
     try { await tx.put([invalid]); } catch { /* retain failure via transaction */ }
     finally { restore(); }
    };
    if (scope === 'child') await tx.withSavepoint(body).catch(() => {}); else await body();
    await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
   })));
   assert.ok(signalError, 'the injected notification failure must occur');
   assert.ok(fresh, 'the notification must expose the new failure');
   assert.equal(diagnosticHasCycle(fresh), false, 'the new failure must not acquire a back-reference');
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(containsDiagnosticValue(result.error, marker));
    assert.ok(containsDiagnosticValue(result.error, signalError));
    assert.equal(diagnosticHasCycle(result.error), false);
   }
   assert.equal(client.statements.includes('commit'), false);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
  } finally { restore(); await bounded(store.close()); }
 });

 test(`${scope}: serialization notification cannot create a cycle through its receiver`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'push');
  assert.ok(descriptor && 'value' in descriptor);
  const originalPush = descriptor.value;
  const marker = new Error('synthetic serialization failure');
  let signalError: Error | undefined;
  const restore = () => { Object.defineProperty(Array.prototype, 'push', descriptor); };
  try {
   const result = await bounded(observe(store.transaction(async tx => {
    const invalid = {...row, extra: {toJSON() {
     void tx.teams();
     Object.defineProperty(Array.prototype, 'push', {...descriptor, value: function(this: unknown, ...args: unknown[]) {
      const candidate = args[0];
      const message = isNativeError(candidate) && !isProxy(candidate) ? Object.getOwnPropertyDescriptor(candidate, 'message') : undefined;
      if (message && 'value' in message && message.value === 'KPI put serialization failed.') {
       signalError = new Error('synthetic receiver capture');
       Object.defineProperty(signalError, 'cause', {value: this});
       throw signalError;
      }
      return Reflect.apply(originalPush, this, args);
     }});
     throw marker;
    }}} as KpiRow;
    const body = async () => {
     try { await tx.put([invalid]); } catch { /* retain failure via transaction */ }
     finally { restore(); }
    };
    if (scope === 'child') await tx.withSavepoint(body).catch(() => {}); else await body();
    await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
   })));
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(containsDiagnosticValue(result.error, marker));
    if (signalError) assert.ok(containsDiagnosticValue(result.error, signalError));
    assert.equal(diagnosticHasCycle(result.error), false, 'notification must not expose a subsequently mutated diagnostic array');
   }
   assert.equal(client.statements.includes('commit'), false);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
  } finally { restore(); await bounded(store.close()); }
 });

 for (const fault of ['rollback', 'release'] as const) test(`${scope}: serialization failure retains ${fault} failure`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const marker = new Error('synthetic serialization failure');
  const cleanup = new Error(`synthetic ${fault} failure`);
  if (fault === 'rollback') client.rollbackFailure = cleanup; else client.releaseFailure = cleanup;
  const invalid = {...row, extra: {toJSON() { throw marker; }}} as KpiRow;
  const run = observe(store.transaction(async tx => {
   const body = async () => { await tx.put([invalid]).catch(() => {}); };
   if (scope === 'child') await tx.withSavepoint(body).catch(() => {}); else await body();
   await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
  }));
  try {
   const result = await bounded(run);
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(containsDiagnosticValue(result.error, marker));
    assert.ok(containsDiagnosticValue(result.error, cleanup));
   }
   assert.ok(client.statements.includes('rollback'));
   assert.equal(client.statements.includes('commit'), false);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
  } finally { await bounded(store.close()); }
 });

 for (const mode of ['catch', 'propagate'] as const) test(`${scope}: serialization cleanup notification failure is retained without cycles (${mode})`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const descriptor = Object.getOwnPropertyDescriptor(Object, 'is');
  assert.ok(descriptor && 'value' in descriptor);
  const originalIs = descriptor.value as typeof Object.is;
  const marker = new Error('synthetic serialization failure');
  let signalError: Error | undefined;
  const restore = () => { Object.defineProperty(Object, 'is', descriptor); };
  try {
   const result = await bounded(observe(store.transaction(async tx => {
    const invalid = {...row, extra: {toJSON() {
     Object.defineProperty(Object, 'is', {...descriptor, value: function(candidate: unknown, other: unknown) {
      const message = isNativeError(candidate) && !isProxy(candidate) ? Object.getOwnPropertyDescriptor(candidate, 'message') : undefined;
      if (message && 'value' in message && message.value === 'Savepoint rollback or release failed.') {
       signalError = new Error('synthetic cleanup signal failure');
       Object.defineProperty(signalError, 'cause', {value: candidate});
       throw signalError;
      }
      return originalIs(candidate, other);
     }});
     throw marker;
    }}} as KpiRow;
    const body = async () => {
     try { await tx.put([invalid]); }
     catch (error) { if (mode === 'propagate') throw error; }
     finally { restore(); }
    };
    if (scope === 'child') {
     if (mode === 'catch') await tx.withSavepoint(body).catch(() => {});
     else await tx.withSavepoint(body);
    } else await body();
    await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
   })));
   assert.ok(signalError, 'the injected cleanup notification failure must occur');
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(containsDiagnosticValue(result.error, marker));
    assert.ok(containsDiagnosticValue(result.error, signalError), 'cleanup signal error must be retained');
    assert.equal(diagnosticHasCycle(result.error), false, 'cleanup diagnostics must not acquire a back-reference');
   }
   assert.equal(client.statements.includes('commit'), false);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
  } finally { restore(); await bounded(store.close()); }
 });

 if (scope === 'child') test('child: repeated cleanup notification failures are all retained', {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const descriptor = Object.getOwnPropertyDescriptor(Object, 'is');
  assert.ok(descriptor && 'value' in descriptor);
  const originalIs = descriptor.value as typeof Object.is;
  const marker = new Error('synthetic serialization failure');
  const signalErrors: Error[] = [];
  const restore = () => { Object.defineProperty(Object, 'is', descriptor); };
  try {
   const result = await bounded(observe(store.transaction(async tx => {
    const invalid = {...row, extra: {toJSON() {
     Object.defineProperty(Object, 'is', {...descriptor, value: function(candidate: unknown, other: unknown) {
      const message = isNativeError(candidate) && !isProxy(candidate) ? Object.getOwnPropertyDescriptor(candidate, 'message') : undefined;
      if (message && 'value' in message && typeof message.value === 'string' && message.value.startsWith('Savepoint ')) {
       const signalError = new Error('synthetic repeated cleanup signal failure');
       Object.defineProperty(signalError, 'cause', {value: candidate});
       signalErrors[signalErrors.length] = signalError;
       throw signalError;
      }
      return originalIs(candidate, other);
     }});
     throw marker;
    }}} as KpiRow;
    try { await tx.withSavepoint(async () => { await tx.put([invalid]).catch(() => {}); }).catch(() => {}); }
    finally { restore(); }
    await tx.writeReceipt('must-not-run', {ok: true}).catch(() => {});
   })));
   assert.ok(signalErrors.length >= 2, 'both cleanup notifications must fail');
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(ownValue(result.error, 'outcome'), 'uncertain');
    assert.ok(containsDiagnosticValue(result.error, marker));
    for (const signalError of signalErrors) assert.ok(containsDiagnosticValue(result.error, signalError));
    assert.equal(diagnosticHasCycle(result.error), false);
   }
   assert.equal(client.statements.includes('commit'), false);
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
  } finally { restore(); await bounded(store.close()); }
 });

 test(`${scope}: local team classification rejection remains recoverable`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  let rejection: unknown;
  const run = observe(store.transaction(async tx => {
   const body = async () => { await tx.put([{...row, team: 'Unknown'}]).catch(error => { rejection = error; }); };
   if (scope === 'child') await tx.withSavepoint(body); else await body();
   await tx.writeReceipt('validation', {code: 'VALIDATION'});
  }));
  try {
   const result = await bounded(run);
   assert.equal(result.ok, true);
   assert.equal(ownValue(rejection, 'code'), 'VALIDATION');
   assert.ok(client.statements.includes('rollback to savepoint kpi_put'));
   assert.ok(client.statements.includes('release savepoint kpi_put'));
   assert.deepEqual(client.committed, {rows: [], receipts: ['validation']});
  } finally { await bounded(store.close()); }
 });

 test(`${scope}: SQL is constructed before serialization hooks run`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'filter');
  assert.ok(descriptor && 'value' in descriptor);
  const originalFilter = descriptor.value;
  let putSucceeded = false;
  const invalidatingHook = {toJSON() {
   Object.defineProperty(Array.prototype, 'filter', {...descriptor, value: function(this: unknown[], ...args: unknown[]) {
    if (this.includes('workstream_scope') && this.includes('rating_justification')) return [];
    return Reflect.apply(originalFilter, this, args);
   }});
   return 'synthetic';
  }};
  const restore = () => { Object.defineProperty(Array.prototype, 'filter', descriptor); };
  try {
   const result = await bounded(observe(store.transaction(async tx => {
    const body = async () => {
     try { await tx.put([{...row, extra: invalidatingHook}]); putSucceeded = true; }
     catch { /* exercise the downstream caller behavior */ }
     finally { restore(); }
    };
    if (scope === 'child') await tx.withSavepoint(body); else await body();
    await tx.writeReceipt('handled', {ok: true});
   })));
   assert.equal(result.ok, true);
   assert.equal(putSucceeded, true, 'valid preconstructed SQL must not be changed by serialization');
   assert.equal(client.statements.some(sql => /on conflict\(id\) do update set\s+returning/i.test(sql)), false);
   assert.deepEqual(client.committed, {rows: [1], receipts: ['handled']});
  } finally { restore(); await bounded(store.close()); }
 });

 test(`${scope}: healthy serial put and receipt commit`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  const run = observe(store.transaction(async tx => {
   const put = async () => tx.put([row]);
   const value = scope === 'child' ? await tx.withSavepoint(put) : {ok: true as const, value: await put()};
   await tx.writeReceipt('healthy', {ok: true});
   return value;
  }));
  try {
   const result = await bounded(run);
   assert.equal(result.ok, true);
   if (result.ok) {
    assert.equal(result.value.ok, true);
    if (result.value.ok) assert.equal(result.value.value[0].id, row.id);
   }
   assert.deepEqual(client.committed, {rows: [1], receipts: ['healthy']});
   assert.ok(client.statements.includes('commit'));
   assert.equal(client.statements.includes('rollback'), false);
   assert.equal(client.releases.length, 1);
   assert.equal(client.releases[0], undefined);
   assert.deepEqual(client.afterRelease, []);
  } finally { await bounded(store.close()); }
 });

 test(`${scope}: unverified 23514 put constraint remains uncertain`, {timeout: 5000}, async () => {
  const {client, store} = fixture();
  client.failStage = 'insert';
  client.failure = Object.assign(new Error('synthetic constraint'), {code: '23514', constraint: 'other_check'});
  let rejected = false, putError: unknown;
  const run = observe(store.transaction(async tx => {
   const body = async () => {
    await tx.put([row]).catch(error => { rejected = true; putError = error; });
    return 'handled';
   };
   const value = scope === 'child' ? await tx.withSavepoint(body).catch(() => undefined) : await body();
   await tx.writeReceipt('constraint-handled', {code: 'VALIDATION'}).catch(() => {});
   return value;
  }));
  try {
   const result = await bounded(run);
   assert.equal(client.fired, true);
   assert.equal(rejected, true);
   assert.notEqual(ownValue(putError, 'code'), 'VALIDATION');
   assert.equal(result.ok, false, 'an unverified database error must remain uncertain');
   if (!result.ok) {assert.equal(ownValue(result.error, 'outcome'), 'uncertain');assert.ok(containsDiagnosticValue(result.error, client.failure));}
   assert.equal(client.statements.includes('rollback to savepoint kpi_put'), false);
   assert.equal(client.statements.includes('release savepoint kpi_put'), false);
   assert.equal(client.statements.includes('commit'), false);
   assert.ok(client.statements.includes('rollback'));
   assert.equal(client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
   assert.deepEqual(client.committed, {rows: [], receipts: []});
   assert.equal(client.releases.length, 1);
   assert.ok(client.releases[0]);
   assert.deepEqual(client.afterRelease, []);
  } finally { await bounded(store.close()); }
 });
}
