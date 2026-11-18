import {strict as assert} from 'node:assert';
import {postgresTransaction} from '../server/postgres-failed-transaction.ts';
import test from 'node:test';

// This fake deliberately permits behavior not claimed to match real pg.
const HELD = 'insert into audit values (\'held\')';
const FAILING = 'insert into audit values (\'failing\')';
const RECEIPT = 'insert into receipt values (\'receipt\')';

function deferred<T>() {
 let resolve!: (value: T | PromiseLike<T>) => void;
 const promise = new Promise<T>(r => { resolve = r; });
 return {promise, resolve};
}

async function bounded<T>(promise: Promise<T>, label: string, timeoutMs = 2000): Promise<T> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 const deadline = new Promise<never>((_, reject) => {
  timer = setTimeout(() => reject(new Error(`Deadline exceeded: ${label}`)), timeoutMs);
 });
 try { return await Promise.race([promise, deadline]); }
 finally { if (timer !== undefined) clearTimeout(timer); }
}

class AdversarialClient {
 readonly events: string[] = [];
 readonly durable: string[] = [];
 readonly staged: string[] = [];
 readonly gate = deferred<void>();
 readonly genericFailure = new Error('synthetic generic audit failure');
 private inTransaction = false;
 private released = false;
 private listener: ((error: unknown) => void) | undefined;
 discard: Error | undefined;

 on(event: string, listener: (error: unknown) => void) {
  assert.equal(event, 'error');
  assert.equal(this.listener, undefined);
  this.listener = listener;
  return this;
 }
 removeListener(event: string, listener: (error: unknown) => void) {
  assert.equal(event, 'error');
  assert.equal(this.listener, listener);
  this.listener = undefined;
  this.events.push('listener-removed');
  return this;
 }
 release(error?: Error) {
  assert.equal(this.released, false);
  this.released = true;
  this.discard = error;
  this.events.push('release');
 }
 async query(sql: string): Promise<{command: string}> {
  if (sql === 'begin') {
   assert.equal(this.inTransaction, false);
   this.inTransaction = true;
   this.events.push('begin');
   return {command: 'BEGIN'};
  }
  if (sql === HELD) {
   assert.equal(this.inTransaction, true);
   this.events.push('held-dispatched');
   await this.gate.promise;
   if (this.released) {
    assert.equal(this.inTransaction, false);
    this.durable.push('audit');
    this.events.push('held-after-release-autocommit');
   } else {
    assert.equal(this.inTransaction, true);
    this.staged.push('audit');
    this.events.push('held-staged');
   }
   return {command: 'INSERT'};
  }
  if (sql === FAILING) {
   assert.equal(this.inTransaction, true);
   this.events.push('audit-failed');
   throw this.genericFailure;
  }
  if (sql === RECEIPT) {
   assert.equal(this.inTransaction, true);
   this.events.push('receipt-dispatched');
   this.staged.push('receipt');
   return {command: 'INSERT'};
  }
  if (sql === 'rollback') {
   assert.equal(this.inTransaction, true);
   this.events.push('rollback');
   this.staged.length = 0;
   this.inTransaction = false;
   return {command: 'ROLLBACK'};
  }
  if (sql === 'commit') {
   assert.equal(this.inTransaction, true);
   this.events.push('commit');
   this.durable.push(...this.staged);
   this.staged.length = 0;
   this.inTransaction = false;
   return {command: 'COMMIT'};
  }
  throw new Error(`Unexpected query: ${sql}`);
 }
}

async function scenario(fence: boolean) {
 const client = new AdversarialClient();
 const waitingForHeld = deferred<void>();
 let heldObserved: Promise<void> | undefined;
 let heldSettled = false;
 let heldResult: {ok:true} | {ok:false;error:unknown} | undefined;
 let outerSettled = false;
 let workFailed = false;
 let workError: unknown;
 let cleanupFailures: unknown[];
 await bounded(client.query('begin'), 'begin');

 const outer = postgresTransaction(
  client as unknown as Parameters<typeof postgresTransaction>[0],
  async transaction => {
   let poisoned = false;
   const request = async (sql: string) => {
    if (poisoned) {
     client.events.push('receipt-blocked');
     throw client.genericFailure;
    }
    try { return await client.query(sql); }
    catch (error) {
     if (fence) {
      poisoned = true;
      client.events.push('poison');
      transaction.fail(error, {outcome: 'uncertain'});
     }
     throw error;
    }
   };
   const held = request(HELD);
   // Observe the held promise even if the callback exits before awaiting it.
   heldObserved = held.then(
    () => { heldSettled = true; heldResult = {ok:true}; },
    error => { heldSettled = true; heldResult = {ok:false,error}; }
   );
   try { await request(FAILING); assert.fail('Expected audit failure'); }
   catch (error) { assert.equal(error, client.genericFailure); }
   await request(RECEIPT);
   client.events.push('waiting-for-held');
   waitingForHeld.resolve(undefined);
   await held;
   return 'done';
  },
  () => { client.events.push('before-release'); }
 );
 // Attach both handlers immediately, including for the early-exit case.
 const observedOuter = outer.then(
  value => { outerSettled = true; return {ok: true as const, value}; },
  error => { outerSettled = true; return {ok: false as const, error}; }
 );

 try {
  if (!fence) {
   await bounded(waitingForHeld.promise, 'callback awaits held audit');
   assert.equal(outerSettled, false);
   assert.equal(heldSettled, false);
   assert.deepEqual(client.staged, ['receipt']);
   assert.deepEqual(client.durable, []);
   assert.deepEqual(client.events, [
    'begin', 'held-dispatched', 'audit-failed', 'receipt-dispatched', 'waiting-for-held'
   ]);
   client.gate.resolve(undefined);
   const result = await bounded(observedOuter, 'no-fence transaction');
   assert.equal(result.ok, true);
   if (result.ok) assert.equal(result.value, 'done');
   assert.ok(heldObserved);
   await bounded(heldObserved, 'no-fence held observation');
   assert.deepEqual(heldResult, {ok:true});
   assert.deepEqual(client.durable, ['receipt', 'audit']);
   assert.equal(client.discard, undefined);
   assert.deepEqual(client.events, [
    'begin', 'held-dispatched', 'audit-failed', 'receipt-dispatched', 'waiting-for-held',
    'held-staged', 'commit', 'before-release', 'release', 'listener-removed'
   ]);
  } else {
   const result = await bounded(observedOuter, 'fenced transaction');
   assert.equal(result.ok, false);
   if (!result.ok) {
    assert.equal(result.error.outcome, 'uncertain');
    assert.equal(result.error.transactionErrors[0], client.genericFailure);
   }
   assert.equal(heldSettled, false);
   assert.deepEqual(client.staged, []);
   assert.deepEqual(client.durable, []);
   assert.ok(client.discard instanceof Error);
   assert.deepEqual(client.events, [
    'begin', 'held-dispatched', 'audit-failed', 'poison', 'receipt-blocked',
    'rollback', 'before-release', 'release', 'listener-removed'
   ]);
   // Only now permit the already-dispatched operation to complete.
   client.gate.resolve(undefined);
   assert.ok(heldObserved);
   await bounded(heldObserved, 'fenced held observation');
   assert.deepEqual(heldResult, {ok:true});
   assert.deepEqual(client.durable, ['audit']);
   assert.equal(client.events.at(-1), 'held-after-release-autocommit');
  }
 } catch (error) {
  workFailed = true;workError = error;
 } finally {
  // Release and observe outstanding work even when an assertion fails.
  client.gate.resolve(undefined);
  const cleanup = await Promise.allSettled([
   bounded(observedOuter, 'transaction cleanup', 7000),
   ...(heldObserved ? [bounded(heldObserved, 'held cleanup', 7000)] : [])
  ]);
  cleanupFailures = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
 }
 if (cleanupFailures.length) throw new AggregateError([...(workFailed ? [workError] : []), ...cleanupFailures], 'Synthetic cleanup failed');
 if (workFailed) throw workError;
}

test('without the naive fence the synthetic callback waits for held work', {timeout: 10000}, async () => { await scenario(false); });
test('the naive fence permits a fake held effect after rollback and release', {timeout: 10000}, async () => { await scenario(true); });
