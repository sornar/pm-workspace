import test from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {EventEmitter} from 'node:events';
import {DemoKpiStore, PostgresKpiStore} from '../server/kpi-store.ts';
import {digest, KpiService, type KpiTransaction} from '../server/kpi-protocol.ts';
import {DomainError} from '../src/domain/validation.ts';

const admin = {id: 'admin', name: 'Synthetic Admin', role: 'PM', admin: true};
const member = {id: 'alice', name: 'Synthetic Member', role: 'MEMBER', admin: false};
const row = {id: 41001, name: 'Synthetic terminal receipt', owner: 'Synthetic', team: 'MASTER&ORDER ALLOCATION', team_id: 'MASTER_ORDER_ALLOCATION', workstream_id: null, target: 100, actual: 0, unit: '%', start_date: '2026-01-01', end_date: '2026-12-31', rating_grade: 3, sort_order: 0, smart: {}, rating_criteria: {}};

test('a durable rejection prevents a later same-ID attempt from applying after permission changes', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store);
  const [saved] = await service.execute(admin, {requestId: 'terminal-create-01', command: {type: 'save', rows: [row], expected: {41001: null}}});
  await service.execute(admin, {requestId: 'terminal-delete-01', command: {type: 'delete', ids: [41001], expected: {41001: saved.revision}}});
  const envelope = {requestId: 'terminal-restore-01', command: {type: 'restore', id: 41001}};
  await assert.rejects(service.execute(member, envelope), (error: unknown) => (error as {code?: string}).code === 'FORBIDDEN');
  const outcome = await service.outcome(member, envelope.requestId);
  assert.equal(outcome.status, 'rejected');
  assert.equal(outcome.requestId, envelope.requestId);
  assert.equal(outcome.commandHash, digest(envelope.command));
  assert.equal(outcome.error.code, 'FORBIDDEN');
  await assert.rejects(service.execute({...member, admin: true}, envelope), (error: unknown) => (error as {code?: string}).code === 'FORBIDDEN');
  assert.equal((await store.list(10, 0)).some(item => item.id === row.id), false);
  assert.equal((await service.read('audit')).filter(event => event.action === 'RESTORE').length, 0);
});

test('concurrent same-ID rejection and later authorized retry settle to one rejection', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store);
  const [saved] = await service.execute(admin, {requestId: 'race-create-0001', command: {type: 'save', rows: [row], expected: {41001: null}}});
  await service.execute(admin, {requestId: 'race-delete-0001', command: {type: 'delete', ids: [41001], expected: {41001: saved.revision}}});
  const envelope = {requestId: 'race-restore-0001', command: {type: 'restore', id: 41001}};
  const results = await Promise.allSettled([service.execute(member, envelope), service.execute({...member, admin: true}, envelope)]);
  assert.equal(results.every(result => result.status === 'rejected' && (result.reason as {code?: string}).code === 'FORBIDDEN'), true);
  assert.equal((await service.outcome(member, envelope.requestId)).status, 'rejected');
  assert.deepEqual(await store.list(10, 0), []);
  assert.equal((await service.read('audit')).filter(event => event.action === 'RESTORE').length, 0);
});

test('concurrent same-ID authorized success first is replayed once to the later attempt', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store);
  const [saved] = await service.execute(admin, {requestId: 'reverse-create-01', command: {type: 'save', rows: [row], expected: {41001: null}}});
  await service.execute(admin, {requestId: 'reverse-delete-01', command: {type: 'delete', ids: [41001], expected: {41001: saved.revision}}});
  const envelope = {requestId: 'reverse-restore-01', command: {type: 'restore', id: 41001}};
  const results = await Promise.all([service.execute({...member, admin: true}, envelope), service.execute(member, envelope)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal((await service.outcome(member, envelope.requestId)).status, 'completed');
  assert.equal((await store.list(10, 0)).length, 1);
  assert.equal((await service.read('audit')).filter(event => event.action === 'RESTORE').length, 1);
});

test('savepoint rollback removes partial changes but permits a durable rejection in the outer transaction', async () => {
  const store = new DemoKpiStore();
  const result = await store.transaction(async tx => {
    const attempted = await tx.withSavepoint(async () => {
      await tx.put([row]);
      await tx.audit({id: 'synthetic-partial-audit'});
      throw new DomainError('VALIDATION', 'synthetic rejected operation', 400);
    });
    assert.equal(attempted.ok, false);
    await tx.writeReceipt('alice:synthetic-rejection', {hash: 'a'.repeat(64), rejection: {code: 'VALIDATION', status: 400}});
    return attempted.ok;
  });
  assert.equal(result, false);
  assert.deepEqual(await store.list(10, 0), []);
  await store.transaction(async tx => {
    assert.deepEqual(await tx.events(10, 0), []);
    assert.equal((await tx.receipt('alice:synthetic-rejection'))?.rejection.code, 'VALIDATION');
  });
});

test('a corrupt null receipt is never mistaken for an unfinished request or overwritten', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store);
  const requestId = 'corrupt-receipt-01';
  await store.transaction(tx => tx.writeReceipt(`alice:${requestId}`, null as never));
  await assert.rejects(service.outcome(member, requestId), (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
  await assert.rejects(service.execute(member, {requestId, command: {type: 'delete', ids: [41001], expected: {41001: null}}}),
    (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
});

test('a malformed terminal receipt fails closed instead of exposing or replaying it', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store), requestId = 'malformed-receipt-01';
  await store.transaction(tx => tx.writeReceipt(`alice:${requestId}`, {hash: 'a'.repeat(64), rejection: {code: 'VALIDATION', status: 403}}));
  await assert.rejects(service.outcome(member, requestId), (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
  await assert.rejects(service.execute(member, {requestId, command: {type: 'restore', id: 41001}}), (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
});

test('an impossible successful receipt fails closed on outcome and replay', async () => {
  const command = {type: 'delete', ids: [41001], expected: {41001: null}};
  for (const [index, result] of [null, false, 7, 'invalid', [], [null], {}, {ok: false}].entries()) {
    const store = new DemoKpiStore(), service = new KpiService(store), requestId = `corrupt-success-${index}`;
    await store.transaction(tx => tx.writeReceipt(`alice:${requestId}`, {hash: digest(command), result}));
    await assert.rejects(service.outcome(member, requestId), (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
    await assert.rejects(service.execute(member, {requestId, command}), (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
  }
});

test('an impossible success result rolls back partial writes before any receipt is acknowledged', async () => {
  class InvalidPutStore extends DemoKpiStore {
    transaction<T>(work: (tx: KpiTransaction) => Promise<T>): Promise<T> {
      return super.transaction(tx => work({...tx, put: async rows => { await tx.put(rows); return []; }}));
    }
  }
  const store = new InvalidPutStore(), service = new KpiService(store), requestId = 'invalid-success-01';
  await assert.rejects(service.execute(admin, {requestId, command: {type: 'save', rows: [row], expected: {41001: null}}}),
    (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
  assert.deepEqual(await store.list(10, 0), []);
  assert.deepEqual(await service.outcome(admin, requestId), {status: 'unfinished', requestId});
});

test('a success-shaped legacy result for a different operation cannot be replayed', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store), requestId = 'wrong-success-kind-01';
  const command = {type: 'delete', ids: [41001], expected: {41001: null}};
  await store.transaction(tx => tx.writeReceipt(`alice:${requestId}`, {hash: digest(command), result: {line: 2, status: 'ready'}}));
  await assert.rejects(service.execute(member, {requestId, command}), (error: unknown) => (error as {code?: string}).code === 'RECEIPT_CORRUPT');
});

test('a partial delete is rolled back before its terminal rejection is recorded', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store);
  const [saved] = await service.execute(admin, {requestId: 'partial-create-01', command: {type: 'save', rows: [row], expected: {41001: null}}});
  const command = {type: 'delete', ids: [41001, 41002], expected: {41001: saved.revision, 41002: null}};
  await assert.rejects(service.execute(admin, {requestId: 'partial-delete-01', command}), (error: unknown) => (error as {code?: string}).code === 'NOT_FOUND');
  const outcome = await service.outcome(admin, 'partial-delete-01');
  assert.equal(outcome.status, 'rejected');
  assert.equal((await store.list(10, 0))[0].id, 41001);
  assert.equal((await service.read('archives')).length, 0);
  assert.equal((await service.read('audit')).filter(event => event.action === 'DELETE').length, 0);
});

test('legacy success receipts remain readable and an ID cannot be rebound to another command', async () => {
  const store = new DemoKpiStore(), service = new KpiService(store);
  const command = {type: 'delete', ids: [41001], expected: {41001: null}}, requestId = 'legacy-receipt-01';
  await store.transaction(tx => tx.writeReceipt(`alice:${requestId}`, {hash: digest(command), result: {ok: true}, createdAt: '2026-01-01T00:00:00.000Z'}));
  const outcome = await service.outcome(member, requestId);
  assert.deepEqual(outcome, {status: 'completed', requestId, commandHash: digest(command), result: {ok: true}});
  assert.deepEqual(await service.execute(member, {requestId, command}), {ok: true});
  await assert.rejects(service.execute(member, {requestId, command: {...command, ids: [41002]}}),
    (error: unknown) => (error as {code?: string}).code === 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(await service.outcome(member, requestId), outcome);
});

test('unexpected business dependency errors never become terminal receipts', async () => {
  class FailingTeams extends DemoKpiStore {
    async teams(): ReturnType<DemoKpiStore['teams']> { throw Error('synthetic dependency failure'); }
  }
  const store = new FailingTeams(), service = new KpiService(store), requestId = 'unknown-failure-01';
  await assert.rejects(service.execute(admin, {requestId, command: {type: 'save', rows: [row], expected: {41001: null}}}), /synthetic dependency failure/);
  assert.deepEqual(await service.outcome(admin, requestId), {status: 'unfinished', requestId});
  assert.deepEqual(await store.list(10, 0), []);
});

test('a domain 4xx explicitly marked unknown never becomes a terminal receipt', async () => {
  class UncertainTeams extends DemoKpiStore {
    async teams(): ReturnType<DemoKpiStore['teams']> {
      throw Object.assign(new DomainError('VALIDATION', 'synthetic unknown result', 400), {outcome: 'unknown'});
    }
  }
  const store = new UncertainTeams(), service = new KpiService(store), requestId = 'unknown-domain-01';
  await assert.rejects(service.execute(admin, {requestId, command: {type: 'save', rows: [row], expected: {41001: null}}}),
    (error: unknown) => (error as {outcome?: string}).outcome === 'unknown');
  assert.deepEqual(await service.outcome(admin, requestId), {status: 'unfinished', requestId});
});

test('an error after a rejection was committed is not returned as a confirmed rejection', async () => {
  class LostResponseStore extends DemoKpiStore {
    loseNext = false;
    async transaction<T>(work: (tx: KpiTransaction) => Promise<T>): Promise<T> {
      const value = await super.transaction(work);
      if (this.loseNext) { this.loseNext = false; throw Error('synthetic response lost after commit'); }
      return value;
    }
  }
  const store = new LostResponseStore(), service = new KpiService(store), requestId = 'lost-rejection-01';
  store.loseNext = true;
  await assert.rejects(service.execute(member, {requestId, command: {type: 'restore', id: row.id}}), /synthetic response lost after commit/);
  const outcome = await service.outcome(member, requestId);
  assert.equal(outcome.status, 'rejected');
});

test('a failed receipt write cannot be reported as a terminal rejection', async () => {
  class FailingReceiptStore extends DemoKpiStore {
    failNext = false;
    transaction<T>(work: (tx: KpiTransaction) => Promise<T>): Promise<T> {
      return super.transaction(tx => work({...tx, writeReceipt: async (id, doc) => {
        if (this.failNext) { this.failNext = false; throw Error('synthetic receipt write failure'); }
        return tx.writeReceipt(id, doc);
      }}));
    }
  }
  const store = new FailingReceiptStore(), service = new KpiService(store), requestId = 'failed-receipt-01';
  store.failNext = true;
  await assert.rejects(service.execute(member, {requestId, command: {type: 'restore', id: row.id}}), /synthetic receipt write failure/);
  assert.deepEqual(await service.outcome(member, requestId), {status: 'unfinished', requestId});
});

test('failed PostgreSQL savepoint rollback cannot return a definitive rejection', async () => {
  const statements: string[] = [];
  const cleanupFailure = Error('synthetic savepoint rollback failure');
  const businessFailure = new DomainError('VALIDATION', 'synthetic business rejection', 400);
  class Client extends EventEmitter {
    async query(sql: string) {
      statements.push(sql);
      if (sql === 'rollback to savepoint kpi_command_work') throw cleanupFailure;
      return {rows: [], command: sql === 'rollback' ? 'ROLLBACK' : sql.split(' ')[0].toUpperCase()};
    }
    release() {}
  }
  const pool = {on: () => {}, connect: async () => new Client()} as unknown as Pool;
  const store = new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres', 'synthetic', pool);
  const contains = (root: unknown, target: unknown): boolean => {
    const seen = new Set<unknown>();
    const visit = (value: unknown): boolean => {
      if (value === target) return true;
      if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return false;
      seen.add(value);
      return Object.getOwnPropertyNames(value).some(key => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return !!descriptor && 'value' in descriptor && visit(descriptor.value);
      });
    };
    return visit(root);
  };
  await assert.rejects(store.transaction(tx => tx.withSavepoint(async () => { throw businessFailure; })), error => {
    assert.ok(contains(error, cleanupFailure));
    assert.ok(contains(error, businessFailure));
    assert.doesNotMatch(String(error), /synthetic savepoint rollback failure/);
    return true;
  });
  assert.equal(statements.includes('commit'), false);
  assert.equal(statements.includes('rollback'), true);
});
