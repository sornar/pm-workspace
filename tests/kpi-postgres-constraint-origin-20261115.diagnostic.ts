import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore, type KpiRow} from '../server/kpi-store.ts';

// Synthetic resources only. The local submission failure models an ambiguous
// submission whose backend state happens to match the server failure.
const url = 'postgresql://unused:unused@fixture.supabase.co/postgres';
const row = {id: 1, name: 'Synthetic', owner: 'Owner', team: 'Team', team_id: 'T', workstream_id: 'W', target: 1, actual: 0} as KpiRow;
type Origin = 'server' | 'local';
type State = {rows: number[]; receipts: string[]};
type Phase = 'idle' | 'active' | 'aborted' | 'committed' | 'rolledback';
const observe = <T>(p: Promise<T>) => p.then(value => ({ok: true as const, value}), error => ({ok: false as const, error}));
function bounded<T>(p: Promise<T>): Promise<T> {
 let timer: ReturnType<typeof setTimeout>;
 const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Synthetic fixture deadline')), 2000); });
 return Promise.race([p, deadline]).then(value => { clearTimeout(timer); return value; }, error => { clearTimeout(timer); throw error; });
}
function ownValue(value: unknown, key: string): unknown {
 if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
 const d = Object.getOwnPropertyDescriptor(value, key);
 return d && 'value' in d ? d.value : undefined;
}

function fixture(origin: Origin) {
 // The origin remains in this closure; neither the error nor the store receives it.
 class Client extends EventEmitter {
  statements: string[] = [];
  releases: unknown[] = [];
  afterRelease: string[] = [];
  staged: State = {rows: [], receipts: []};
  committed: State = {rows: [], receipts: []};
  snapshots = new Map<string, State>();
  phase: Phase = 'idle';
  released = false;
  failure?: Error;
  async query(sql: string, params: unknown[] = []): Promise<{command: string; rows: unknown[]}> {
   this.statements.push(sql);
   if (this.released) this.afterRelease.push(sql);
   if (sql === 'begin') {
    if (this.phase !== 'idle') throw new Error('Unexpected begin');
    this.staged = structuredClone(this.committed); this.phase = 'active';
    return {command: 'BEGIN', rows: []};
   }
   if (sql === 'rollback') {
    this.staged = structuredClone(this.committed); this.snapshots.clear(); this.phase = 'rolledback';
    return {command: 'ROLLBACK', rows: []};
   }
   if (sql.startsWith('rollback to savepoint ')) {
    const prior = this.snapshots.get(sql.slice(22));
    if (!prior || (this.phase !== 'active' && this.phase !== 'aborted')) throw new Error('Unknown synthetic savepoint');
    this.staged = structuredClone(prior); this.phase = 'active';
    return {command: 'ROLLBACK', rows: []};
   }
   if (this.phase !== 'active') throw new Error('Synthetic transaction is not active');
   if (sql === 'commit') {
    this.committed = structuredClone(this.staged); this.snapshots.clear(); this.phase = 'committed';
    return {command: 'COMMIT', rows: []};
   }
   if (sql.startsWith('savepoint ')) {
    this.snapshots.set(sql.slice(10), structuredClone(this.staged));
    return {command: 'SAVEPOINT', rows: []};
   }
   if (sql.startsWith('release savepoint ')) {
    if (!this.snapshots.delete(sql.slice(18))) throw new Error('Unknown synthetic savepoint');
    return {command: 'RELEASE', rows: []};
   }
   if (sql === "set local lock_timeout='5s'") return {command: 'SET', rows: []};
   if (sql.startsWith('select pg_advisory_xact_lock(')) return {command: 'SELECT', rows: []};
   if (sql.startsWith('select team_id,team_name,is_active from public.teams')) return {command: 'SELECT', rows: [{team_id: 'T', team_name: 'Team', is_active: true}]};
   if (sql.startsWith('select id,"teamId" as team_id,coalesce(active,true) as is_active from pm_workspace.pm_workstreams')) return {command: 'SELECT', rows: [{id: 'W', team_id: 'T', is_active: true}]};
   if (sql.startsWith('insert into public.kpis')) {
    const error = Object.assign(new Error('synthetic constraint'), {code: '23514', constraint: 'kpi_active_team'});
    Object.defineProperty(error, 'stack', {value: 'synthetic stack', writable: true, configurable: true});
    this.failure = error;
    if (origin === 'server') {
     // Synthetic server rejected the INSERT.
     this.phase = 'aborted';
    } else {
     // Synthetic local submission error; backend state is deliberately ambiguous.
     this.phase = 'aborted';
    }
    throw error;
   }
   if (sql.startsWith('insert into pm_workspace.kpi_receipts')) {
    this.staged.receipts.push(String(params[0]));
    return {command: 'INSERT', rows: []};
   }
   throw new Error(`Unexpected synthetic SQL: ${sql}`);
  }
  release(error?: unknown) { this.released = true; this.releases.push(error); }
 }
 class FakePool extends EventEmitter {
  client: Client;
  constructor(client: Client) { super(); this.client = client; }
  async connect() { return this.client; }
  async end() { /* no resources */ }
 }
 const client = new Client();
 const pool = new FakePool(client);
 return {client, store: new PostgresKpiStore(url, 'synthetic', pool as unknown as Pool)};
}

async function exercise(origin: Origin) {
 const {client, store} = fixture(origin);
 let putRejected = false, putError: unknown, receiptAttempts = 0;
 const result = await bounded(observe(store.transaction(async tx => {
  await tx.put([row]).catch(error => { putRejected = true; putError = error; });
  receiptAttempts++;
  await tx.writeReceipt('handled', {code: 'VALIDATION'}).catch(() => {});
  return 'handled';
 })));
 await bounded(store.close());
 return {client, result, putRejected, putError, receiptAttempts};
}

test('indistinguishable constraint fields do not establish origin', {timeout: 5000}, async () => {
 const server = await exercise('server');
 const local = await exercise('local');
 const a = server.client.failure, b = local.client.failure;
 assert.ok(a instanceof Error);
 assert.ok(b instanceof Error);
 // Compare observable own descriptors, including message and fixed stack, rather
 // than treating a shared constructor or prototype as proof of provenance.
 assert.deepEqual(Reflect.ownKeys(a), Reflect.ownKeys(b));
 assert.deepEqual(Object.getOwnPropertyDescriptors(a), Object.getOwnPropertyDescriptors(b));
 assert.equal(Object.getPrototypeOf(a), Object.getPrototypeOf(b));
 for (const error of [a, b]) {
  assert.equal(ownValue(error, 'code'), '23514');
  assert.equal(ownValue(error, 'constraint'), 'kpi_active_team');
  assert.ok('value' in Object.getOwnPropertyDescriptor(error, 'code')!);
  assert.ok('value' in Object.getOwnPropertyDescriptor(error, 'constraint')!);
 }
 for (const run of [server, local]) {
  assert.equal(run.putRejected, true);
  assert.equal(run.receiptAttempts, 1);
  assert.equal(run.client.statements.includes('rollback to savepoint kpi_put'), false);
  assert.equal(run.client.statements.includes('release savepoint kpi_put'), false);
  assert.equal(run.client.releases.length, 1);
  assert.deepEqual(run.client.afterRelease, []);
 }
 // Identical unverified errors must both remain uncertain. Neither fixture's
 // private label is available to the store as trusted server provenance.
 for (const run of [server, local]) {
  assert.notEqual(ownValue(run.putError, 'code'), 'VALIDATION');
  assert.equal(run.result.ok, false);
  if (!run.result.ok) assert.equal(ownValue(run.result.error, 'outcome'), 'uncertain');
  assert.equal(run.client.statements.some(sql => sql.startsWith('insert into pm_workspace.kpi_receipts')), false);
  assert.equal(run.client.statements.includes('commit'), false);
  assert.ok(run.client.statements.includes('rollback'));
  assert.deepEqual(run.client.committed, {rows: [], receipts: []});
  assert.equal(run.client.phase, 'rolledback');
  assert.ok(run.client.releases[0], 'uncertain client must be discarded');
 }
});
