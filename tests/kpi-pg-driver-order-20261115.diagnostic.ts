import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import * as pg from 'pg';

// Private driver shapes are intentionally local to this diagnostic.
type Internals = {
  readyForQuery: boolean;
  _activeQuery: unknown;
  _queryQueue: Array<{ text?: string }>;
  _attachListeners(connection: EventEmitter): void;
  _handleErrorMessage(error: Error): void;
  _errorAllQueries(error: Error): void;
};

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
function observe<T>(promise: Promise<T>): Promise<Outcome<T>> {
  return promise.then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error })
  );
}

function fixture() {
  const sends: string[] = [];
  const connection = Object.assign(new EventEmitter(), {
    parsedStatements: Object.create(null) as Record<string, string>,
    submittedNamedStatements: Object.create(null) as Record<string, string>,
    query(text: string) { sends.push(text); }
  });
  // The fake connection cannot create a socket or send protocol messages.
  const config = { connection, host: 'synthetic.invalid', user: 'fixture', password: 'fixture', database: 'fixture', port: 5432 } as unknown as ConstructorParameters<typeof pg.Client>[0];
  const client = new pg.Client(config);
  const internal = client as unknown as Internals;
  internal._attachListeners(connection);
  const pending: Array<Promise<unknown>> = [];
  return { client, internal, connection, sends, pending };
}

async function cleanup(f: ReturnType<typeof fixture>) {
  // Also clears a pending query_timeout through the driver's query callback.
  f.internal._errorAllQueries(new Error('diagnostic cleanup'));
  await Promise.all(f.pending);
}

test('error callback precedes readiness and queued rollback dispatch', { timeout: 1000 }, async () => {
  const f = fixture();
  try {
    const DatabaseError = (pg as unknown as {
      DatabaseError: new (message: string, length: number, name: 'error') => Error;
    }).DatabaseError;
    const error = new DatabaseError('synthetic database error', 0, 'error');
    let observed: Error | undefined;
    let readyAtCallback: boolean | undefined;
    f.internal.readyForQuery = false;
    f.internal._activeQuery = {
      handleError(err: Error) {
        observed = err;
        readyAtCallback = f.internal.readyForQuery;
      }
    };
    f.internal._handleErrorMessage(error);
    assert.equal(observed, error);
    assert.equal(readyAtCallback, false);
    assert.equal(f.internal.readyForQuery, false);

    const rollback = observe(f.client.query('ROLLBACK'));
    f.pending.push(rollback);
    assert.deepEqual(f.sends, []);
    assert.equal(f.internal._queryQueue.length, 1);
    assert.equal(f.internal._queryQueue[0]?.text, 'ROLLBACK');

    f.connection.emit('readyForQuery', { status: 'E' });
    assert.deepEqual(f.sends, ['ROLLBACK']);
    assert.equal(f.internal._queryQueue.length, 0);
    f.connection.emit('commandComplete', { text: 'ROLLBACK' });
    f.connection.emit('readyForQuery', { status: 'I' });
    const result = await rollback;
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.value.command, 'ROLLBACK');
  } finally {
    await cleanup(f);
  }
});

test('read timeout leaves rollback queued until synthetic readiness', { timeout: 1000 }, async () => {
  const f = fixture();
  try {
    f.internal.readyForQuery = true;
    const config = { text: 'SELECT 1', query_timeout: 25 };
    const select = observe(f.client.query(config));
    f.pending.push(select);
    assert.deepEqual(f.sends, ['SELECT 1']);
    assert.equal(f.internal.readyForQuery, false);

    const timedOut = await select;
    assert.equal(timedOut.ok, false);
    if (!timedOut.ok) {
      assert.ok(timedOut.error instanceof Error);
      assert.equal(timedOut.error.message, 'Query read timeout');
    }
    assert.equal(f.internal.readyForQuery, false);
    const rollback = observe(f.client.query('ROLLBACK'));
    f.pending.push(rollback);
    assert.deepEqual(f.sends, ['SELECT 1']);
    assert.equal(f.internal._queryQueue.length, 1);
    assert.equal(f.internal._queryQueue[0]?.text, 'ROLLBACK');

    f.connection.emit('readyForQuery', { status: 'E' });
    assert.deepEqual(f.sends, ['SELECT 1', 'ROLLBACK']);
    assert.equal(f.internal._queryQueue.length, 0);
    f.connection.emit('commandComplete', { text: 'ROLLBACK' });
    f.connection.emit('readyForQuery', { status: 'I' });
    const result = await rollback;
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.value.command, 'ROLLBACK');
  } finally {
    await cleanup(f);
  }
});

test('a DatabaseError-shaped object alone does not attest a server response', () => {
  const DatabaseError = (pg as unknown as {
    DatabaseError: new (message: string, length: number, name: 'error') => Error;
  }).DatabaseError;
  const fabricated = Object.assign(new DatabaseError('synthetic only', 0, 'error'), {code:'23514',constraint:'kpi_active_team'});
  assert.ok(fabricated instanceof DatabaseError);
  assert.equal(fabricated.code, '23514');
});
