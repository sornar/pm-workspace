import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import * as pg from 'pg';
import type { PoolConfig } from 'pg';

// In-memory only: fake destroy does NOT prove socket closure or server cancellation.
class FakeConnection extends EventEmitter {
  _connecting = true;
  destroyCalls = 0;
  endCalls = 0;
  stream = { destroy: () => { this.destroyCalls++; } };
  end(): void { this.endCalls++; }
}

type ClientInternals = {
  _activeQuery: unknown;
  _queryable: boolean;
  _ending: boolean;
  _ended: boolean;
  pipeline: boolean;
};
type PoolInternals = {
  Client: unknown;
  _clients: pg.Client[];
  _idle: Array<{ client: pg.Client }>;
  _pulseQueue(): void;
  _remove(client: pg.Client): void;
};
type RecordEntry = { client: pg.Client; connection: FakeConnection; endCalls: number };

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 2000);
  });
  try { return await Promise.race([promise, deadline]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

for (const active of [true, false]) {
  test(`pool release(error) calls real Client.end with ${active ? 'an active query' : 'no active query'}`,
    { timeout: 5000 }, async () => {
      const records: RecordEntry[] = [];
      // Pool invokes this function as a constructor; it returns an actual pg.Client.
      function InjectedClient(): pg.Client {
        const connection = new FakeConnection();
        const config = { connection, pipeline: false, host: 'synthetic.invalid', port: 5432,
          user: 'synthetic', database: 'synthetic', password: '', ssl: false
        } as unknown as ConstructorParameters<typeof pg.Client>[0];
        const client = new pg.Client(config);
        assert.equal(client.end, pg.Client.prototype.end);
        const record: RecordEntry = { client, connection, endCalls: 0 };
        records.push(record);
        // Never invoke real connect: it would install transport/lifecycle machinery.
        (client as unknown as { connect(callback: (error?: Error) => void): void }).connect = callback => callback();
        const realEnd = pg.Client.prototype.end as unknown as (this: pg.Client, callback: () => void) => void;
        (client as unknown as { end(callback: () => void): void }).end = callback => {
          record.endCalls++;
          return realEnd.call(client, callback);
        };
        return client;
      }

      const options = { Client: InjectedClient, max: 1, idleTimeoutMillis: 0,
        host: 'synthetic.invalid', port: 5432, user: 'synthetic', database: 'synthetic',
        password: '', ssl: false } as unknown as PoolConfig;
      const pool = new pg.Pool(options);
      const internals = pool as unknown as PoolInternals;
      const removed: pg.Client[] = [];
      pool.on('remove', client => removed.push(client));
      let pulses = 0;
      const originalPulse = internals._pulseQueue;
      internals._pulseQueue = function (this: PoolInternals) { pulses++; return originalPulse.call(this); };
      let ending: Promise<void> | undefined;
      try {
        // This guard must precede pool.connect so a failed injection cannot open a socket.
        assert.equal(internals.Client, InjectedClient);
        const client = await bounded(pool.connect(), 'synthetic checkout');
        assert.equal(records.length, 1);
        const { connection } = records[0];
        const state = client as unknown as ClientInternals;
        assert.equal(client, records[0].client);
        assert.ok(client instanceof pg.Client);
        assert.equal(connection._connecting, true);
        assert.equal(state.pipeline, false);
        assert.equal(state._queryable, true);
        assert.equal(state._ended, false);
        state._activeQuery = active ? { handleError: () => {} } : null;
        assert.equal(pool.totalCount, 1);
        assert.equal(pool.idleCount, 0);
        assert.ok(internals._clients.includes(client));

        const beforePulse = pulses;
        client.release(new Error('synthetic failure'));
        // Release returned; the fake has not emitted end and pool removal is incomplete.
        assert.equal(records[0].endCalls, 1);
        assert.equal(state._ending, true);
        assert.equal(connection.destroyCalls, active ? 1 : 0);
        assert.equal(connection.endCalls, active ? 0 : 1);
        assert.equal(pool.totalCount, 0);
        assert.equal(pool.idleCount, 0);
        assert.ok(!internals._clients.includes(client));
        assert.ok(!internals._idle.some(item => item.client === client));
        assert.deepEqual(removed, []);
        assert.equal(pulses, beforePulse);

        // Fake destroy/end never emits automatically; this completes Client.end's callback.
        connection.emit('end');
        assert.deepEqual(removed, [client]);
        assert.equal(pulses, beforePulse + 1);
        assert.equal(pool.totalCount, 0);
        assert.equal(pool.idleCount, 0);
        assert.equal(pool.waitingCount, 0);
        ending = pool.end();
        await bounded(ending, 'pool end');
        assert.equal(pool.ended, true);
      } finally {
        try {
          // Also remove a checkout if an assertion failed before release.
          for (const client of internals._clients.slice()) internals._remove(client);
        } finally {
          for (const record of records) record.connection.emit('end');
          try {
            if (!pool.ending) ending = pool.end();
            if (ending) await bounded(ending, 'pool cleanup');
          } finally {
            for (const record of records) {
              (record.client as unknown as ClientInternals)._activeQuery = null;
              record.connection.removeAllListeners();
              record.client.removeAllListeners();
            }
            pool.removeAllListeners();
          }
        }
      }
    });
}
