import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {DatabaseError, parse} from 'pg-protocol';
import pg from 'pg';

// Synthetic protocol bytes only; this does not open a PostgreSQL connection.
test('a public DatabaseError can imitate parsed constraint fields', async () => {
 const fields = Buffer.from('SERROR\0C23514\0Msynthetic constraint\0nkpi_active_team\0\0');
 const size = Buffer.alloc(4);
 size.writeInt32BE(fields.length + 4);
 const packet = Buffer.concat([Buffer.from('E'), size, fields]);
 const messages: unknown[] = [];
 await parse(Readable.from([packet]), message => { messages.push(message); });
 assert.equal(messages.length, 1);
 const parsed = messages[0];
 assert.ok(parsed instanceof DatabaseError);
 const forged = new DatabaseError('synthetic constraint', packet.length - 1, 'error');
 forged.severity = 'ERROR';
 forged.code = '23514';
 forged.constraint = 'kpi_active_team';
 const fieldsOf = (value: DatabaseError) => ({
  name: value.name, message: value.message, severity: value.severity,
  code: value.code, constraint: value.constraint
 });
 assert.deepEqual(fieldsOf(forged), fieldsOf(parsed));
 assert.ok(forged instanceof DatabaseError);
 assert.equal(new Error('Query read timeout') instanceof DatabaseError, false);
});

test('a public driver event can deliver a forged error to the active query', () => {
 // Constructing a client and emitting an in-memory event does not connect.
 const client = new pg.Client({connectionString: 'postgresql://unused:unused@localhost/unused'});
 const internal = client as unknown as {
  connection: EventEmitter;
  _activeQuery: {handleError: (error: unknown) => void} | null;
  _attachListeners: (connection: EventEmitter) => void;
 };
 internal._attachListeners(internal.connection);
 let received: unknown;
 internal._activeQuery = {handleError(error) { received = error; }};
 const forged = new DatabaseError('synthetic constraint', 20, 'error');
 forged.code = '23514';
 forged.constraint = 'kpi_active_team';
 internal.connection.emit('errorMessage', forged);
 assert.equal(received, forged);
 assert.equal(internal._activeQuery, null);
});
