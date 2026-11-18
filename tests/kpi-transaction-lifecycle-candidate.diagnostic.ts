import test from 'node:test';
import assert from 'node:assert/strict';
import {KpiTransactionLifecycle} from './support/kpi-transaction-lifecycle-candidate.ts';

const options = {timeout: 2000};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

async function failure<T>(promise: Promise<T>): Promise<unknown> {
  let rejected = false;
  let reason: unknown;
  try { await promise; } catch (error) { rejected = true; reason = error; }
  assert.equal(rejected, true, 'expected rejection');
  return reason;
}

function harness() {
  const failures: unknown[] = [];
  const guard = new KpiTransactionLifecycle(error => { failures.push(error); });
  return {guard, failures};
}

test('serial root, child and nested child work clears before awaiters resume', options, async () => {
  const {guard, failures} = harness();
  const events: string[] = [];
  const result = await guard.runRoot(async () => {
    await guard.operation(async () => {
      events.push('root-1');
      assert.equal(await guard.query(async () => 1), 1);
      assert.equal(await guard.query(async () => 2), 2);
      await guard.runChild(async () => {
        await guard.operation(async () => {
          events.push('child');
          await guard.runChild(async () => {
            await guard.operation(async () => { events.push('grandchild'); });
          });
          await guard.query(async () => { events.push('parent-query'); });
        });
        await guard.operation(async () => { events.push('child-2'); });
      });
      await guard.query(async () => { events.push('root-query'); });
    });
    await guard.operation(async () => { events.push('root-2'); });
    return 42;
  });
  assert.equal(result, 42);
  assert.deepEqual(events, ['root-1', 'child', 'grandchild', 'parent-query', 'child-2', 'root-query', 'root-2']);
  assert.equal(guard.poisoned, false);
  assert.deepEqual(failures, []);
  assert.ok((await failure(guard.runRoot(async () => 0))) instanceof Error);
});

test('operation is registered before its callback starts', options, async () => {
  const {guard, failures} = harness();
  let overlap: Promise<void> | undefined;
  let called = false;
  const root = guard.runRoot(async () => {
    await guard.operation(async () => {
      overlap = guard.operation(async () => { called = true; });
      await failure(overlap);
    });
  });
  assert.ok(overlap);
  assert.strictEqual(await failure(overlap), guard.error);
  assert.strictEqual(await failure(root), guard.error);
  assert.equal(called, false);
  assert.deepEqual(failures, [guard.error]);
});

test('query is registered before dispatch and overlap poisons', options, async () => {
  const {guard, failures} = harness();
  const gate = deferred<number>();
  let overlap: Promise<number> | undefined;
  let called = false;
  const root = guard.runRoot(async () => {
    await guard.operation(async () => {
      await guard.query(() => {
        overlap = guard.query(async () => { called = true; return 2; });
        return gate.promise;
      });
    });
  });
  try {
    assert.ok(overlap);
    assert.strictEqual(await failure(overlap), guard.error);
    assert.equal(called, false);
  } finally { gate.resolve(1); }
  assert.strictEqual(await failure(root), guard.error);
  assert.deepEqual(failures, [guard.error]);
});

test('root and child closing with an active operation poison, preserving thrown values', options, async () => {
  for (const child of [false, true]) {
    for (const throwing of [false, true]) {
      const {guard, failures} = harness();
      const gate = deferred<void>();
      let pending: Promise<void> | undefined;
      const callback = () => {
        pending = guard.operation(() => gate.promise);
        if (throwing) throw undefined;
        return Promise.resolve('closed');
      };
      const root = child
        ? guard.runRoot(async () => guard.operation(async () => guard.runChild(callback)))
        : guard.runRoot(callback);
      try {
        const reason = await failure(root);
        assert.equal(guard.poisoned, true);
        assert.strictEqual(reason, throwing ? undefined : guard.error);
        assert.deepEqual(failures, [guard.error]);
      } finally { gate.resolve(); }
      assert.ok(pending);
      assert.strictEqual(await failure(pending), guard.error);
    }
  }
});

test('operation settlement with a dispatched query pending poisons', options, async () => {
  for (const throwing of [false, true]) {
    const {guard} = harness();
    const gate = deferred<number>();
    let query: Promise<number> | undefined;
    const root = guard.runRoot(async () => guard.operation(() => {
      query = guard.query(() => gate.promise);
      if (throwing) throw undefined;
      return Promise.resolve('done');
    }));
    try {
      const reason = await failure(root);
      assert.equal(guard.poisoned, true);
      assert.strictEqual(reason, throwing ? undefined : guard.error);
    } finally { gate.resolve(7); }
    assert.ok(query);
    assert.strictEqual(await failure(query), guard.error);
  }
});

test('closed scopes reject late work without dispatching it', options, async () => {
  const {guard} = harness();
  const rootGate = deferred<void>();
  const childGate = deferred<void>();
  let rootLate: Promise<unknown> | undefined;
  let childLate: Promise<unknown> | undefined;
  let called = false;
  await guard.runRoot(async () => {
    rootLate = (async () => {
      await rootGate.promise;
      return failure(guard.operation(async () => { called = true; }));
    })();
    await guard.operation(async () => {
      await guard.runChild(async () => {
        childLate = (async () => {
          await childGate.promise;
          return failure(guard.operation(async () => { called = true; }));
        })();
      });
      childGate.resolve();
      assert.ok(childLate);
      assert.ok((await childLate) instanceof Error);
    });
  });
  rootGate.resolve();
  assert.ok(rootLate);
  assert.ok((await rootLate) instanceof Error);
  assert.equal(called, false);
  assert.equal(guard.poisoned, false);
});

test('stale operation context cannot start another operation in an open scope', options, async () => {
  const {guard} = harness();
  const gate = deferred<void>();
  let late: Promise<unknown> | undefined;
  let called = false;
  const root = guard.runRoot(async () => {
    await guard.operation(async () => {
      late = (async () => {
        await gate.promise;
        return failure(guard.operation(async () => { called = true; }));
      })();
    });
    gate.resolve();
    assert.ok(late);
    assert.strictEqual(await late, guard.error);
  });
  assert.strictEqual(await failure(root), guard.error);
  assert.equal(called, false);
});

test('child control rejects untracked and overlapping parent work', options, async () => {
  {
    const {guard} = harness();
    await guard.runRoot(async () => {
      let called = false;
      assert.ok((await failure(guard.runChild(async () => { called = true; }))) instanceof Error);
      assert.equal(called, false);
      assert.equal(guard.poisoned, false);
    });
  }
  for (const mode of ['query-first', 'child-first'] as const) {
    const {guard} = harness();
    const gate = deferred<void>();
    let blockedCalled = false;
    const root = guard.runRoot(async () => guard.operation(async () => {
      if (mode === 'query-first') {
        const query = guard.query(() => gate.promise);
        try {
          assert.strictEqual(await failure(guard.runChild(async () => { blockedCalled = true; })), guard.error);
        } finally { gate.resolve(); }
        assert.strictEqual(await failure(query), guard.error);
      } else {
        const child = guard.runChild(() => gate.promise);
        try {
          assert.strictEqual(await failure(guard.query(async () => { blockedCalled = true; })), guard.error);
        } finally { gate.resolve(); }
        assert.strictEqual(await failure(child), guard.error);
      }
    }));
    assert.strictEqual(await failure(root), guard.error);
    assert.equal(blockedCalled, false);
  }
});

test('operation cannot finish while its child remains active', options, async () => {
  const {guard} = harness();
  const gate = deferred<void>();
  let child: Promise<void> | undefined;
  const root = guard.runRoot(async () => guard.operation(() => {
    child = guard.runChild(() => gate.promise);
    return Promise.resolve();
  }));
  try { assert.strictEqual(await failure(root), guard.error); }
  finally { gate.resolve(); }
  assert.ok(child);
  assert.strictEqual(await failure(child), guard.error);
});

test('caught query timeout still poisons the outer scope', options, async () => {
  const {guard, failures} = harness();
  const timeout = new Error('Query read timeout');
  const root = guard.runRoot(async () => guard.operation(async () => {
    assert.strictEqual(await failure(guard.query(async () => { throw timeout; })), timeout);
    assert.equal(guard.poisoned, true);
    return 'caught';
  }));
  assert.strictEqual(await failure(root), guard.error);
  assert.deepEqual(failures, [guard.error]);
});

test('discarded settled failures are observed but do not automatically poison', options, async () => {
  const {guard} = harness();
  const reasons = [new Error('operation'), new Error('query'), new Error('child')];
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => { if (reasons.includes(reason as Error)) unhandled.push(reason); };
  process.on('unhandledRejection', listener);
  try {
    await guard.runRoot(async () => {
      void guard.operation(async () => { throw reasons[0]; });
      await new Promise<void>(resolve => setImmediate(resolve));
      void guard.operation(async () => { await guard.query(async () => { throw reasons[1]; }); });
      await new Promise<void>(resolve => setImmediate(resolve));
      void guard.operation(async () => { await guard.runChild(async () => { throw reasons[2]; }); });
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
    assert.equal(guard.poisoned, false);
  } finally {
    process.removeListener('unhandledRejection', listener);
  }
});

test('tokenless detached work can start while its root scope stays open', options, async () => {
  const {guard} = harness();
  const started = deferred<void>(), trigger = deferred<void>(), detachedDone = deferred<void>(), finish = deferred<void>();
  let dispatched = false;
  const root = guard.runRoot(async () => {
    void (async () => {
      await trigger.promise;
      await guard.operation(async () => { dispatched = true; });
      detachedDone.resolve();
    })().catch(error => detachedDone.reject(error));
    started.resolve();
    await finish.promise;
  });
  try {
    await started.promise;
    trigger.resolve();
    await detachedDone.promise;
    assert.equal(dispatched, true);
    assert.equal(guard.poisoned, false);
  } finally {
    finish.resolve();
  }
  await root;
});

test('microtask queued at callback settlement can dispatch, but pending work poisons', options, async () => {
  const {guard} = harness();
  const gate = deferred<void>();
  let pending: Promise<void> | undefined;
  let dispatched = false;
  const root = guard.runRoot(() => {
    queueMicrotask(() => {
      pending = guard.operation(() => { dispatched = true; return gate.promise; });
    });
    return Promise.resolve();
  });
  try {
    assert.strictEqual(await failure(root), guard.error);
    assert.equal(dispatched, true);
  } finally { gate.resolve(); }
  assert.ok(pending);
  assert.strictEqual(await failure(pending), guard.error);
});
