import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import * as pg from 'pg';
import { parse } from 'pg-protocol';

type DatabaseError = Error & {
  length: number;
  severity?: string;
  code?: string;
  constraint?: string;
};
type Internals = {
  readyForQuery: boolean;
  _attachListeners(connection: EventEmitter): void;
  _errorAllQueries(error: Error): void;
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function observe<T>(promise: Promise<T>): Promise<Outcome<T>> {
  return promise.then(
    value => ({ ok: true, value }),
    error => ({ ok: false, error })
  );
}

function packet(code: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.writeUInt8(code.charCodeAt(0), 0);
  header.writeUInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
}

test('synthetic protocol error precedes ready and queued rollback dispatch', { timeout: 3000 }, async () => {
  const DatabaseErrorClass = (pg as unknown as {
    DatabaseError: new (message: string, length: number, name: 'error') => DatabaseError;
  }).DatabaseError;
  const sends: string[] = [];
  const connection = Object.assign(new EventEmitter(), {
    parsedStatements: Object.create(null) as Record<string, string>,
    submittedNamedStatements: Object.create(null) as Record<string, string>,
    query(text: string) { sends.push(text); }
  });
  const config = {
    connection, host: 'synthetic.invalid', port: 5432,
    user: 'fixture', password: 'fixture', database: 'fixture', pipeline: false
  } as unknown as ConstructorParameters<typeof pg.Client>[0];
  const client = new pg.Client(config);
  const internal = client as unknown as Internals;
  internal._attachListeners(connection);
  internal.readyForQuery = true;

  const wire = new PassThrough();
  const decoded: string[] = [];
  const errors: unknown[] = [];
  const parserFinished = parse(wire, message => {
    decoded.push(message.name);
    if (message.name === 'error') {
      errors.push(message);
      connection.emit('errorMessage', message);
    } else if (message.name === 'readyForQuery' || message.name === 'commandComplete') {
      connection.emit(message.name, message);
    }
  });
  const pending: Array<Promise<unknown>> = [];
  try {
    const selectConfig = { text: 'SELECT 1', query_timeout: 1000 };
    const select = observe(client.query(selectConfig));
    pending.push(select);
    assert.deepEqual(sends, ['SELECT 1']);
    assert.equal(internal.readyForQuery, false);

    const errorPacket = packet('E', Buffer.from(
      'SERROR\0C23514\0Msynthetic check violation\0nkpi_active_team\0\0', 'utf8'
    ));
    wire.write(errorPacket.subarray(0, 2));
    assert.deepEqual(decoded, []);
    wire.write(errorPacket.subarray(2, errorPacket.length - 1));
    assert.deepEqual(decoded, []);
    wire.write(errorPacket.subarray(errorPacket.length - 1));
    assert.deepEqual(decoded, ['error']);
    assert.equal(errors.length, 1);
    const parsed = errors[0];
    assert.ok(parsed instanceof DatabaseErrorClass);
    assert.equal(parsed.severity, 'ERROR');
    assert.equal(parsed.code, '23514');
    assert.equal(parsed.message, 'synthetic check violation');
    assert.equal(parsed.constraint, 'kpi_active_team');

    const result = await select;
    assert.equal(result.ok, false);
    if (result.ok) throw new Error('expected SELECT rejection');
    assert.strictEqual(result.error, parsed);
    assert.equal(internal.readyForQuery, false);
    assert.deepEqual(decoded, ['error']);

    const fabricated = Object.assign(
      new DatabaseErrorClass(parsed.message, parsed.length, 'error'),
      { severity: 'ERROR', code: '23514', constraint: 'kpi_active_team' }
    );
    assert.ok(fabricated instanceof DatabaseErrorClass);
    assert.notStrictEqual(fabricated, parsed);
    assert.equal(fabricated.message, parsed.message);
    assert.equal(fabricated.name, parsed.name);
    assert.equal(fabricated.length, parsed.length);
    assert.equal(fabricated.severity, parsed.severity);
    assert.equal(fabricated.code, parsed.code);
    assert.equal(fabricated.constraint, parsed.constraint);

    const rollbackConfig = { text: 'ROLLBACK', query_timeout: 1000 };
    const rollback = observe(client.query(rollbackConfig));
    pending.push(rollback);
    assert.deepEqual(sends, ['SELECT 1']);
    assert.equal(internal.readyForQuery, false);

    wire.write(packet('Z', Buffer.from('E', 'utf8')));
    assert.deepEqual(decoded, ['error', 'readyForQuery']);
    assert.deepEqual(sends, ['SELECT 1', 'ROLLBACK']);
    wire.write(packet('C', Buffer.from('ROLLBACK\0', 'utf8')));
    wire.write(packet('Z', Buffer.from('I', 'utf8')));
    assert.deepEqual(decoded, ['error', 'readyForQuery', 'commandComplete', 'readyForQuery']);
    const rollbackResult = await rollback;
    if (!rollbackResult.ok) throw rollbackResult.error;
    assert.equal(rollbackResult.value.command, 'ROLLBACK');
  } finally {
    try { internal._errorAllQueries(new Error('diagnostic cleanup')); }
    finally {
      wire.end();
      await Promise.all([...pending, parserFinished]);
    }
  }
});
