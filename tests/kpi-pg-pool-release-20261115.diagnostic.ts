import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import * as pg from 'pg';
import type { PoolClient, PoolConfig } from 'pg';

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 2000);
  });
  try { return await Promise.race([promise, deadline]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

class FakePoolClient extends EventEmitter {
  _queryable = true;
  _ending = false;
  endCalls = 0;
  private endCallback: (() => void) | undefined;

  connect(callback: (error?: Error) => void): void { callback(); }
  end(callback: () => void): void {
    this.endCalls++;
    this.endCallback = callback;
  }
  finishEnd(): void {
    const callback = this.endCallback;
    this.endCallback = undefined;
    callback?.();
  }
}

test('pool release(error) removes and ends the injected client', { timeout: 5000 }, async () => {
  const options = { Client: FakePoolClient, max: 1, idleTimeoutMillis: 0,
    host: 'synthetic.invalid', port: 5432, user: 'synthetic', database: 'synthetic',
    password: '', ssl: false } as unknown as PoolConfig;
  const pool = new pg.Pool(options);
  const internals = pool as unknown as { Client: unknown; _clients: unknown[]; _idle: Array<{ client: unknown }> };
  assert.equal(internals.Client, FakePoolClient); // Verify injection before pool.connect().
  const removed: unknown[] = [];
  pool.on('remove', client => removed.push(client));
  let client: PoolClient | undefined;
  let fake: FakePoolClient | undefined;
  let released = false;
  try {
    client = await bounded(pool.connect(), 'fake checkout');
    fake = client as unknown as FakePoolClient;
    assert.ok(fake instanceof FakePoolClient);
    assert.equal(pool.totalCount, 1);
    assert.equal(pool.idleCount, 0);
    assert.ok(internals._clients.includes(fake));

    released = true;
    client.release(new Error('synthetic failure'));
    assert.equal(fake.endCalls, 1);
    assert.equal(pool.totalCount, 0);
    assert.equal(pool.idleCount, 0);
    assert.ok(!internals._clients.includes(fake));
    assert.ok(!internals._idle.some(item => item.client === fake));
    assert.deepEqual(removed, []);

    fake.finishEnd();
    assert.deepEqual(removed, [fake]);
    assert.equal(pool.totalCount, 0);
    assert.equal(pool.idleCount, 0);
  } finally {
    if (client && !released) client.release(new Error('diagnostic cleanup'));
    fake?.finishEnd();
    try { await bounded(pool.end(), 'pool cleanup'); }
    finally {
      fake?.removeAllListeners();
      pool.removeAllListeners();
    }
  }
});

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
  _ended: boolean;
  pipeline: boolean;
};

for (const active of [true, false]) {
  test(`real Client.end requests ${active ? 'destroy for an active query' : 'connection.end when idle'}`,
    { timeout: 5000 }, async () => {
      const connection = new FakeConnection();
      const config = { connection, pipeline: false, host: 'synthetic.invalid', port: 5432,
        user: 'synthetic', database: 'synthetic', password: '', ssl: false
      } as unknown as ConstructorParameters<typeof pg.Client>[0];
      const client = new pg.Client(config);
      const internal = client as unknown as ClientInternals;
      const query = { handleError: () => {} };
      internal._activeQuery = active ? query : null;
      assert.equal(connection._connecting, true);
      assert.equal(internal.pipeline, false);
      assert.equal(internal._queryable, true);
      assert.equal(internal._ended, false);

      let settled = false;
      let observed: Promise<{ error?: unknown }> | undefined;
      try {
        const ending = client.end();
        observed = ending.then(
          () => { settled = true; return {}; },
          error => { settled = true; return { error }; }
        );
        assert.equal(connection.destroyCalls, active ? 1 : 0);
        assert.equal(connection.endCalls, active ? 0 : 1);
        await Promise.resolve();
        assert.equal(settled, false);
        // The fake emits completion only after Client.end has installed its listener.
        connection.emit('end');
        const outcome = await bounded(observed, 'client end');
        assert.ok(!('error' in outcome));
        assert.equal(settled, true);
      } finally {
        connection.emit('end');
        try { if (observed) await bounded(observed, 'client end cleanup'); }
        finally {
          internal._activeQuery = null;
          connection.removeAllListeners();
          client.removeAllListeners();
        }
      }
    });
}
