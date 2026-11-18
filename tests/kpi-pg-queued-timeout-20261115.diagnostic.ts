import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import * as pg from 'pg';
import type { PoolClient } from 'pg';
import { postgresTransaction } from '../server/postgres-failed-transaction.ts';

// Assumptions from the attached pg/lib/client.js and pg/lib/query.js:
// _attachListeners installs protocol-event handlers; readyForQuery pulses the
// non-pipelined queue; simple queries call connection.query(text); a queued
// query_timeout removes that query without making the active query ready.
// _errorAllQueries invokes callbacks on nextTick, clearing query timers.
// postgresTransaction does not issue BEGIN and requests lowercase 'rollback'.
type Internals = {
  _activeQuery: unknown;
  _queryQueue: Array<{ text?: string }>;
  _attachListeners(connection: EventEmitter): void;
  _errorAllQueries(error: Error): void;
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
function observe<T>(p: Promise<T>): Promise<Outcome<T>> {
  return p.then(value => ({ ok: true, value }), error => ({ ok: false, error }));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
async function bounded<T>(p: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 1500);
  });
  try { return await Promise.race([p, deadline]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

test('queued timeout requests rollback before held query completes', { timeout: 10000 }, async () => {
  const sends: string[] = [];
  const releases: unknown[] = [];
  const connection = Object.assign(new EventEmitter(), {
    parsedStatements: Object.create(null) as Record<string, string>,
    submittedNamedStatements: Object.create(null) as Record<string, string>,
    query(text: string) { sends.push(text); }
  });
  // No connect is called; the fake has no socket or network methods.
  const config = { connection, pipeline: false, host: 'synthetic.invalid', port: 5432,
    user: 'synthetic', database: 'synthetic', password: '' } as unknown as ConstructorParameters<typeof pg.Client>[0];
  const client = new pg.Client(config);
  const internal = client as unknown as Internals;
  internal._attachListeners(connection);
  (client as unknown as { release(error?: Error): void }).release = error => { releases.push(error); };

  const pending: Array<Promise<unknown>> = [];
  const rollbackRequested = deferred<{
    activeBefore: unknown; sendsBefore: string[]; releasesBefore: number;
    activeAfter: unknown; queuedAfter: Array<string | undefined>; sendsAfter: string[]; releasesAfter: number;
  }>();
  let cleaning = false;
  const originalQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
    const arg = args[0];
    const text = typeof arg === 'string' ? arg : arg && typeof arg === 'object' && 'text' in arg ? arg.text : undefined;
    if (text !== 'rollback') return originalQuery(...args);
    const activeBefore = internal._activeQuery;
    const sendsBefore = [...sends];
    const releasesBefore = releases.length;
    const result = originalQuery(...args);
    rollbackRequested.resolve({ activeBefore, sendsBefore, releasesBefore,
      activeAfter: internal._activeQuery, queuedAfter: internal._queryQueue.map(q => q.text),
      sendsAfter: [...sends], releasesAfter: releases.length });
    // If cleanup started before the helper requested rollback, reject that
    // operation too, so its deadline is cleared by the helper's finally.
    if (cleaning) internal._errorAllQueries(new Error('diagnostic cleanup'));
    return result;
  };

  try {
    connection.emit('readyForQuery', { status: 'I' });
    const begin = observe(client.query('BEGIN'));
    pending.push(begin);
    assert.deepEqual(sends, ['BEGIN']);
    connection.emit('commandComplete', { text: 'BEGIN' });
    connection.emit('readyForQuery', { status: 'T' });
    const begun = await bounded(begin, 'BEGIN');
    assert.equal(begun.ok, true);
    if (begun.ok) assert.equal(begun.value.command, 'BEGIN');

    const first = observe(client.query('SELECT 1'));
    pending.push(first);
    const held = internal._activeQuery;
    assert.ok(held);
    assert.deepEqual(sends, ['BEGIN', 'SELECT 1']);

    const secondDone = deferred<unknown>();
    const transaction = observe(postgresTransaction(client as unknown as PoolClient, async tx => {
      const timedQuery = { text: 'SELECT 2', query_timeout: 25 };
      client.query(timedQuery, error => {
        const failure = error ?? new Error('queued query unexpectedly succeeded');
        tx.fail(failure, { outcome: 'uncertain' });
        secondDone.resolve(failure);
      });
      await secondDone.promise;
    }));
    pending.push(transaction);
    assert.equal(internal._activeQuery, held);
    assert.deepEqual(internal._queryQueue.map(q => q.text), ['SELECT 2']);
    assert.deepEqual(sends, ['BEGIN', 'SELECT 1']);

    const timeout = await bounded(secondDone.promise, 'queued timeout');
    assert.ok(timeout instanceof Error);
    assert.equal(timeout.message, 'Query read timeout');
    const request = await bounded(rollbackRequested.promise, 'rollback request');
    assert.equal(request.activeBefore, held);
    assert.equal(request.activeAfter, held);
    assert.deepEqual(request.sendsBefore, ['BEGIN', 'SELECT 1']);
    assert.deepEqual(request.sendsAfter, ['BEGIN', 'SELECT 1']);
    assert.deepEqual(request.queuedAfter, ['rollback']);
    assert.equal(request.releasesBefore, 0);
    assert.equal(request.releasesAfter, 0);
    assert.equal(releases.length, 0);

    connection.emit('commandComplete', { text: 'SELECT 1' });
    connection.emit('readyForQuery', { status: 'T' });
    assert.deepEqual(sends, ['BEGIN', 'SELECT 1', 'rollback']);
    assert.equal(releases.length, 0);
    const firstResult = await bounded(first, 'held query');
    assert.equal(firstResult.ok, true);
    connection.emit('commandComplete', { text: 'ROLLBACK' });
    connection.emit('readyForQuery', { status: 'I' });
    const outcome = await bounded(transaction, 'transaction');
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.error instanceof Error);
      assert.equal((outcome.error as Error & { outcome?: string }).outcome, 'uncertain');
      assert.deepEqual((outcome.error as Error & { transactionErrors?: unknown[] }).transactionErrors, [timeout]);
    }
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
    assert.deepEqual(sends, ['BEGIN', 'SELECT 1', 'rollback']);
  } finally {
    cleaning = true;
    internal._errorAllQueries(new Error('diagnostic cleanup'));
    try { await bounded(Promise.all(pending), 'cleanup'); }
    finally { connection.removeAllListeners(); }
  }
});
