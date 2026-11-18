import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {PostgresKpiTransactionScope} from './support/kpi-postgres-drain-scope-candidate.ts';

function deferred() {
 let resolve!: () => void;
 const promise = new Promise<void>(r => { resolve = r; });
 return {promise, resolve};
}
function observe<T>(promise: Promise<T>, settled: () => void = () => {}) {
 return promise.then(
  value => { settled(); return {ok: true as const, value}; },
  error => { settled(); return {ok: false as const, error}; }
 );
}
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {
  return await Promise.race([promise, new Promise<never>((_, reject) => {
   timer = setTimeout(() => reject(new Error(`Fixture deadline: ${label}`)), 2000);
  })]);
 } finally { if (timer !== undefined) clearTimeout(timer); }
}
function turn() { return new Promise<void>(resolve => setImmediate(resolve)); }
function contains(root: unknown, target: unknown): boolean {
 const seen = new Set<unknown>();
 function visit(value: unknown): boolean {
  if (Object.is(value, target)) return true;
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return false;
  seen.add(value);
  return Object.getOwnPropertyNames(value).some(key => {
   const d = Object.getOwnPropertyDescriptor(value, key);
   return !!d && 'value' in d && visit(d.value);
  });
 }
 return visit(root);
}
function uncertain(error: unknown) {
 assert.equal((error as {outcome?: unknown})?.outcome, 'uncertain');
}

type Result<T> = {ok: true; value: T} | {ok: false; error: unknown};
function rejected<T>(result: Result<T>): unknown {
 assert.equal(result.ok, false, 'expected rejection');
 if (result.ok) throw new Error('expected rejection');
 return result.error;
}
function succeeded<T>(result: Result<T>): T {
 if (!result.ok) throw result.error;
 return result.value;
}

async function fixture(work: (f: {
 gate: () => ReturnType<typeof deferred>;
 watch: <T>(promise: Promise<T>, settled?: () => void) => Promise<Result<T>>;
}) => Promise<void>) {
 const gates: ReturnType<typeof deferred>[] = [];
 const observed: Promise<unknown>[] = [];
 const f = {
  gate() { const g = deferred(); gates.push(g); return g; },
  watch<T>(promise: Promise<T>, settled?: () => void) {
   const result = observe(promise, settled);
   observed.push(result);
   return result;
  }
 };
 let failed = false;
 let failure: unknown;
 const cleanupErrors: unknown[] = [];
 try { await work(f); }
 catch (error) { failed = true; failure = error; }
 finally {
  for (const gate of gates) gate.resolve();
  for (let i = 0; i < observed.length; i++) {
   try { await bounded(observed[i], `cleanup ${i}`); }
   catch (error) { cleanupErrors.push(error); }
  }
 }
 if (cleanupErrors.length) throw new AggregateError([...(failed ? [failure] : []), ...cleanupErrors], 'Fixture cleanup failed');
 if (failed) throw failure;
}

test('serial root and child operations and active contexts', async () => fixture(async f => {
 const scope = new PostgresKpiTransactionScope(() => assert.fail('unexpected poison'));
 assert.throws(() => scope.assertActive());
 const root = f.watch(scope.runRoot(async () => {
  assert.throws(() => scope.assertActive());
  const first = await scope.operation(async () => {
   scope.assertActive();
   const child = await scope.runChild(async () => {
    assert.throws(() => scope.assertActive());
    const a = await scope.operation(async () => { scope.assertActive(); return 'a'; });
    const b = await scope.operation(async () => { scope.assertActive(); return 'b'; });
    return a + b;
   });
   scope.assertActive();
   return child;
  });
  const second = await scope.operation(async () => { scope.assertActive(); return 'c'; });
  return first + second;
 }));
 assert.equal(succeeded(await bounded(root, 'serial root')), 'abc');
 assert.equal(scope.poisoned, false);
 assert.throws(() => scope.assertActive());
}));

for (const level of ['root', 'child'] as const) for (const mode of ['return', 'throw'] as const) {
 test(`${level} callback ${mode} poisons and drains held work`, async () => fixture(async f => {
  const gate = f.gate();
  const notified = deferred();
  const original = new Error('callback failure');
  let notifications = 0;
  let operationSettled = false;
  let outerSettled = false;
  let operation: Promise<Result<void>> | undefined;
  let child: Promise<Result<number>> | undefined;
  const scope = new PostgresKpiTransactionScope(() => { notifications++; notified.resolve(); });
  const body = async () => {
   operation = f.watch(scope.operation(async () => { await gate.promise; }), () => { operationSettled = true; });
   if (mode === 'throw') throw original;
   return 7;
  };
  const outer = f.watch(scope.runRoot(async () => {
   if (level === 'root') return body();
   return scope.operation(async () => {
    child = f.watch(scope.runChild(body));
    return succeeded(await child);
   });
  }), () => { outerSettled = true; });
  await bounded(notified.promise, 'poison notification');
  assert.equal(scope.poisoned, true);
  assert.equal(notifications, 1);
  uncertain(scope.error);
  await bounded(turn(), 'drain checkpoint');
  assert.equal(operationSettled, false);
  assert.equal(outerSettled, false);
  gate.resolve();
  const error = rejected(await bounded(outer, 'outer drain'));
  uncertain(error);
  if (mode === 'throw') assert.ok(contains(error, original), 'original callback error must be retained');
  assert.ok(operation);
  await bounded(operation, 'operation drain');
  if (level === 'child') {
   assert.ok(child);
   const childError = rejected(await bounded(child, 'child drain'));
   uncertain(childError);
   if (mode === 'throw') assert.ok(contains(childError, original));
  }
 }));
}

test('caught overlap poisons immediately and drains the first operation', async () => fixture(async f => {
 const gate = f.gate();
 const ready = deferred();
 let first: Promise<Result<void>> | undefined;
 let second: Promise<Result<void>> | undefined;
 let firstSettled = false;
 let outerSettled = false;
 let secondRan = false;
 let notices = 0;
 const scope = new PostgresKpiTransactionScope(() => { notices++; });
 const outer = f.watch(scope.runRoot(async () => {
  first = f.watch(scope.operation(async () => { await gate.promise; }), () => { firstSettled = true; });
  second = f.watch(scope.operation(async () => { secondRan = true; }));
  assert.equal(scope.poisoned, true, 'overlap must poison before operation returns');
  assert.equal(notices, 1);
  assert.equal(secondRan, false);
  uncertain(rejected(await second));
  ready.resolve();
 }), () => { outerSettled = true; });
 await bounded(ready.promise, 'caught overlap');
 await bounded(turn(), 'overlap checkpoint');
 assert.equal(firstSettled, false);
 assert.equal(outerSettled, false);
 assert.equal(secondRan, false);
 gate.resolve();
 uncertain(rejected(await bounded(outer, 'overlap outer')));
 assert.ok(first);
 await bounded(first, 'first operation');
 assert.ok(second);
 await bounded(second, 'second operation');
}));

test('expired child callback work is rejected without poisoning its healthy parent', async () => fixture(async f => {
 const lateGate = f.gate();
 const parentGate = f.gate();
 const childClosed = deferred();
 let late: Promise<Result<void>> | undefined;
 let lateRan = false;
 const scope = new PostgresKpiTransactionScope(() => assert.fail('unexpected poison'));
 const outer = f.watch(scope.runRoot(async () => {
  await scope.operation(async () => {
   await scope.runChild(async () => {
    late = f.watch((async () => {
     await lateGate.promise;
     await scope.operation(async () => { lateRan = true; });
    })());
   });
   childClosed.resolve();
   await parentGate.promise;
   scope.assertActive();
  });
  return scope.operation(async () => { scope.assertActive(); return 'healthy'; });
 }));
 await bounded(childClosed.promise, 'child closed');
 lateGate.resolve();
 assert.ok(late);
 rejected(await bounded(late, 'expired child work'));
 assert.equal(lateRan, false);
 assert.equal(scope.poisoned, false);
 parentGate.resolve();
 assert.equal(succeeded(await bounded(outer, 'healthy parent')), 'healthy');
 assert.equal(scope.poisoned, false);
}));

test('owning operation cannot finish while its active child is draining', async () => fixture(async f => {
 const gate = f.gate();
 const entered = deferred();
 const notified = deferred();
 let child: Promise<Result<void>> | undefined;
 let owner: Promise<Result<void>> | undefined;
 let childSettled = false;
 let ownerSettled = false;
 let outerSettled = false;
 const scope = new PostgresKpiTransactionScope(() => notified.resolve());
 const outer = f.watch(scope.runRoot(async () => {
  owner = f.watch(scope.operation(async () => {
   child = f.watch(scope.runChild(async () => {
    await scope.operation(async () => { entered.resolve(); await gate.promise; });
   }), () => { childSettled = true; });
  }), () => { ownerSettled = true; });
  return succeeded(await owner);
 }), () => { outerSettled = true; });
 await bounded(entered.promise, 'child entered');
 await bounded(notified.promise, 'owner poison');
 assert.equal(scope.poisoned, true);
 await bounded(turn(), 'owner drain checkpoint');
 assert.equal(childSettled, false);
 assert.equal(ownerSettled, false);
 assert.equal(outerSettled, false);
 gate.resolve();
 uncertain(rejected(await bounded(outer, 'owner outer')));
 assert.ok(owner);
 uncertain(rejected(await bounded(owner, 'owner')));
 assert.ok(child);
 await bounded(child, 'child');
}));

test('throwing poison notification remains visible', async () => fixture(async f => {
 const gate = f.gate();
 const ready = deferred();
 const notificationError = new Error('poison notification failed');
 let calls = 0;
 let first: Promise<Result<void>> | undefined;
 let overlap: Promise<Result<void>> | undefined;
 let outerSettled = false;
 const scope = new PostgresKpiTransactionScope(() => { calls++; throw notificationError; });
 const outer = f.watch(scope.runRoot(async () => {
  first = f.watch(scope.operation(async () => { await gate.promise; }));
  overlap = f.watch(scope.operation(async () => { assert.fail('overlapping work ran'); }));
  assert.equal(scope.poisoned, true);
  assert.equal(calls, 1);
  rejected(await overlap);
  ready.resolve();
 }), () => { outerSettled = true; });
 await bounded(ready.promise, 'notification failure observed');
 await bounded(turn(), 'notification drain checkpoint');
 assert.equal(outerSettled, false);
 gate.resolve();
 const error = rejected(await bounded(outer, 'notification outer'));
 uncertain(error);
 assert.ok(first);
 const firstResult = await bounded(first, 'notification first');
 assert.ok(overlap);
 const overlapResult = await bounded(overlap, 'notification overlap');
 assert.ok(
  contains(error, notificationError) || contains(firstResult, notificationError) || contains(overlapResult, notificationError) || contains(scope.error, notificationError) || (scope.notificationFailed && Object.is(scope.notificationError, notificationError)),
  'notification failure must not be silently lost'
 );
}));

for (const level of ['root', 'child', 'owner'] as const) {
 test(`${level} synchronous throw fences immediately and drains`, async () => fixture(async f => {
  const gate = f.gate();
  const original = new Error(`${level} synchronous failure`);
  let notices = 0;
  let outerSettled = false;
  const scope = new PostgresKpiTransactionScope(() => { notices++; });
  const throwWithPendingOperation = (): Promise<void> => {
   f.watch(scope.operation(async () => { await gate.promise; }));
   throw original;
  };
  const outer = f.watch(scope.runRoot(async () => {
   if (level === 'root') {
    // runRoot has already entered its root callback, so exercise a child scope
    // through a separate root below instead.
    return;
   }
   const owner = scope.operation(() => {
    if (level === 'child') return scope.runChild(throwWithPendingOperation);
    f.watch(scope.runChild(async () => {
     await scope.operation(async () => { await gate.promise; });
    }));
    throw original;
   });
   assert.equal(scope.poisoned, true, 'poison must be set before operation returns');
   assert.equal(notices, 1);
   await owner;
  }), () => { outerSettled = true; });
  if (level === 'root') {
   await bounded(outer, 'unused root');
   const rootScope = new PostgresKpiTransactionScope(() => { notices++; });
   const root = f.watch(rootScope.runRoot(() => {
    f.watch(rootScope.operation(async () => { await gate.promise; }));
    throw original;
   }), () => { outerSettled = true; });
   assert.equal(rootScope.poisoned, true, 'poison must be set before runRoot returns');
   assert.equal(notices, 1);
   outerSettled = false;
   await bounded(turn(), 'root synchronous drain checkpoint');
   assert.equal(outerSettled, false);
   gate.resolve();
   const error = rejected(await bounded(root, 'root synchronous drain'));
   uncertain(error);
   assert.ok(contains(error, original));
   return;
  }
  await bounded(turn(), `${level} synchronous drain checkpoint`);
  assert.equal(outerSettled, false);
  gate.resolve();
  const error = rejected(await bounded(outer, `${level} synchronous drain`));
  uncertain(error);
  assert.ok(contains(error, original));
 }));
}

test('notification failure preserves thrown undefined separately', async () => fixture(async f => {
 const gate = f.gate();
 const scope = new PostgresKpiTransactionScope(() => { throw undefined; });
 const outer = f.watch(scope.runRoot(async () => {
  f.watch(scope.operation(async () => { await gate.promise; }));
  f.watch(scope.operation(async () => {}));
  assert.equal(scope.poisoned, true);
  assert.equal(scope.notificationFailed, true);
  assert.equal(scope.notificationError, undefined);
 }));
 await bounded(turn(), 'undefined notification drain checkpoint');
 gate.resolve();
 uncertain(rejected(await bounded(outer, 'undefined notification outer')));
}));

test('observing a fulfilled value cannot create an unhandled rejection', () => {
 const moduleUrl = new URL('./support/kpi-postgres-drain-scope-candidate.ts', import.meta.url).href;
 const source = `
  import {PostgresKpiTransactionScope} from ${JSON.stringify(moduleUrl)};
  let reads = 0;
  const value = Object.defineProperty({}, 'then', {
   get() { if (++reads === 1) return undefined; throw Error('late then getter'); }
  });
  const fulfilled = Promise.resolve(value);
  new PostgresKpiTransactionScope(() => {}).observe(fulfilled);
  setTimeout(() => {}, 20);
 `;
 const child = spawnSync(process.execPath, [
  '--unhandled-rejections=strict', '--experimental-strip-types', '--input-type=module', '-e', source
 ], {encoding: 'utf8', timeout: 5000});
 assert.equal(child.error, undefined);
 assert.equal(child.status, 0, child.stderr);
});
