import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import * as pg from 'pg';
import type { PoolClient } from 'pg';
import { postgresTransaction } from '../server/postgres-failed-transaction.ts';

type Internals = {
  _activeQuery: unknown;
  _queryQueue: Array<{ text?: string }>;
  _attachListeners(connection: EventEmitter): void;
  _errorAllQueries(error: Error): void;
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
function track<T>(promise: Promise<T>) {
  const state = { settled: false, promise: undefined as unknown as Promise<Outcome<T>> };
  state.promise = promise.then(
    value => { state.settled = true; return { ok: true as const, value }; },
    error => { state.settled = true; return { ok: false as const, error }; }
  );
  return state;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 7000);
  });
  try { return await Promise.race([promise, deadline]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

test('rollback remains queued through the deadline and dispatches after fake release', { timeout: 20000 }, async () => {
  const sends: Array<{ text: string; releaseCount: number }> = [];
  const releases: Array<{
    error: unknown; active: unknown; queued: Array<string | undefined>;
    heldSettled: boolean | undefined; rollbackSettled: boolean | undefined;
  }> = [];
  const connection = Object.assign(new EventEmitter(), {
    parsedStatements: Object.create(null) as Record<string, string>,
    submittedNamedStatements: Object.create(null) as Record<string, string>,
    query(text: string) { sends.push({ text, releaseCount: releases.length }); }
  });
  // The supplied connection has no socket. Neither connect nor end is called.
  const config = { connection, pipeline: false, host: 'synthetic.invalid', port: 5432,
    user: 'synthetic', database: 'synthetic', password: '' } as unknown as ConstructorParameters<typeof pg.Client>[0];
  const client = new pg.Client(config);
  const internal = client as unknown as Internals;
  internal._attachListeners(connection);

  const pending: Array<Promise<unknown>> = [];
  let heldState: ReturnType<typeof track> | undefined;
  let rollbackState: ReturnType<typeof track> | undefined;
  let cleaning = false;
  const requested = deferred<{
    activeBefore: unknown; activeAfter: unknown;
    queuedAfter: Array<string | undefined>; releaseCount: number;
    state: ReturnType<typeof track>;
  }>();
  (client as unknown as { release(error?: Error): void }).release = error => {
    releases.push({ error, active: internal._activeQuery,
      queued: internal._queryQueue.map(q => q.text),
      heldSettled: heldState?.settled, rollbackSettled: rollbackState?.settled });
  };
  const originalQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
    const arg = args[0];
    const text = typeof arg === 'string' ? arg :
      arg && typeof arg === 'object' && 'text' in arg ? arg.text : undefined;
    if (text !== 'rollback') return originalQuery(...args);
    const activeBefore = internal._activeQuery;
    const result = originalQuery(...args) as Promise<unknown>;
    // Observe the helper's actual rollback promise immediately, without replacing it.
    const state = track(result);
    rollbackState = state;
    pending.push(state.promise);
    requested.resolve({ activeBefore, activeAfter: internal._activeQuery,
      queuedAfter: internal._queryQueue.map(q => q.text), releaseCount: releases.length, state });
    // If cleanup raced the helper's microtask, also abort this newly queued query.
    if (cleaning) internal._errorAllQueries(new Error('diagnostic cleanup'));
    return result;
  };

  try {
    connection.emit('readyForQuery', { status: 'I' });
    const begin = track(client.query('BEGIN'));
    pending.push(begin.promise);
    assert.deepEqual(sends.map(s => s.text), ['BEGIN']);
    connection.emit('commandComplete', { text: 'BEGIN' });
    connection.emit('readyForQuery', { status: 'T' });
    const begun = await bounded(begin.promise, 'BEGIN');
    assert.equal(begun.ok, true);
    if (begun.ok) assert.equal(begun.value.command, 'BEGIN');

    const held = track(client.query('SELECT 1'));
    heldState = held;
    pending.push(held.promise);
    const activeHeld = internal._activeQuery;
    assert.ok(activeHeld);
    assert.deepEqual(sends.map(s => s.text), ['BEGIN', 'SELECT 1']);

    const secondDone = deferred<unknown>();
    const transaction = track(postgresTransaction(client as unknown as PoolClient, async tx => {
      const timedQuery = { text: 'SELECT 2', query_timeout: 25 };
      client.query(timedQuery, error => {
        const failure = error ?? new Error('queued query unexpectedly succeeded');
        tx.fail(failure, { outcome: 'uncertain' });
        secondDone.resolve(failure);
      });
      await secondDone.promise;
    }));
    pending.push(transaction.promise);
    assert.equal(internal._activeQuery, activeHeld);
    assert.deepEqual(internal._queryQueue.map(q => q.text), ['SELECT 2']);

    const timeout = await bounded(secondDone.promise, 'queued timeout');
    assert.ok(timeout instanceof Error);
    assert.equal(timeout.message, 'Query read timeout');
    const request = await bounded(requested.promise, 'rollback request');
    assert.equal(request.activeBefore, activeHeld);
    assert.equal(request.activeAfter, activeHeld);
    assert.deepEqual(request.queuedAfter, ['rollback']);
    assert.equal(request.releaseCount, 0);
    assert.deepEqual(sends.map(s => s.text), ['BEGIN', 'SELECT 1']);

    // Do not emit SELECT completion until the helper has hit its deadline.
    const outcome = await bounded(transaction.promise, 'rollback deadline and transaction');
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.error instanceof Error);
      const failure = outcome.error as Error & { outcome?: string; transactionErrors?: unknown[] };
      assert.equal(failure.outcome, 'uncertain');
      assert.ok(failure.transactionErrors?.includes(timeout));
      assert.ok(failure.transactionErrors?.some(error =>
        error instanceof Error && error.message === 'Rollback deadline exceeded.'));
    }
    assert.equal(releases.length, 1);
    assert.ok(releases[0].error instanceof Error);
    assert.equal(releases[0].active, activeHeld);
    assert.deepEqual(releases[0].queued, ['rollback']);
    assert.equal(releases[0].heldSettled, false);
    assert.equal(releases[0].rollbackSettled, false);
    assert.equal(held.settled, false);
    assert.equal(request.state.settled, false);
    assert.deepEqual(sends.map(s => s.text), ['BEGIN', 'SELECT 1']);

    connection.emit('commandComplete', { text: 'SELECT 1' });
    connection.emit('readyForQuery', { status: 'T' });
    assert.deepEqual(sends, [
      { text: 'BEGIN', releaseCount: 0 },
      { text: 'SELECT 1', releaseCount: 0 },
      { text: 'rollback', releaseCount: 1 }
    ]);
    const heldResult = await bounded(held.promise, 'held query');
    assert.equal(heldResult.ok, true);
    if (heldResult.ok) assert.equal(heldResult.value.command, 'SELECT');
    assert.equal(request.state.settled, false);
    connection.emit('commandComplete', { text: 'ROLLBACK' });
    connection.emit('readyForQuery', { status: 'I' });
    const rollbackResult = await bounded(request.state.promise, 'rollback');
    assert.equal(rollbackResult.ok, true);
    if (rollbackResult.ok) assert.equal((rollbackResult.value as { command?: string }).command, 'ROLLBACK');
    assert.equal(releases.length, 1);
  } finally {
    cleaning = true;
    internal._errorAllQueries(new Error('diagnostic cleanup'));
    try {
      // A rollback can be added to pending in a helper microtask during cleanup.
      await bounded(Promise.all(pending), 'cleanup transaction');
      await bounded(Promise.all(pending), 'cleanup late rollback');
    } finally {
      connection.removeAllListeners();
    }
  }
});
