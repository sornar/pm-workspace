import test from 'node:test';
import {EventEmitter} from 'node:events';
import {Client,type QueryResult} from 'pg';

const marker = 'fixture-cleanup-runner-v1';
const constraint = 'provenance_synthetic_check';
const sql = 'INSERT INTO provenance_synthetic (value) VALUES ($1::integer)';

type Phase = 'environment' | 'setup' | 'server' | 'server-cleanup' | 'local' | 'local-cleanup' | 'control' | 'cleanup';
type EventKind = 'errorMessage' | 'readyForQuery' | 'caught' | 'clientError' | 'connectionError';
type Connection = EventEmitter & {stream: {destroy(): void}};
type DriverError = Error & {code?: string; constraint?: string; detail?: string};

function configuration(): string {
  if (process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER !== marker) throw new Error('Invalid fixture marker');
  if (Object.keys(process.env).some(key => /^PG/i.test(key))) throw new Error('PG environment overrides forbidden');
  const raw = process.env.PM_TEST_DATABASE_URL ?? '';
  if (Array.from(raw).some(char => char === '\\' || /\s/.test(char) || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new Error('Invalid fixture URL');
  const match = /^postgres(?:ql)?:\/\/([^@/?#]+)@(127\.0\.0\.1|\[::1\]):([0-9]{1,5})\/(pm_workspace_test[a-z0-9_]*)$/.exec(raw);
  if (!match) throw new Error('Invalid fixture URL');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Invalid fixture URL'); }
  const port = Number(match[3]);
  if (!url.username || !url.password || url.hostname !== match[2] ||
      url.port !== match[3] || port < 1 || port > 65535 ||
      url.pathname !== '/' + match[4] || url.search || url.hash) {
    throw new Error('Invalid fixture URL');
  }
  return raw;
}

// The marker is a runner contract, not proof that the cluster is owned.
test('diagnostic: real driver error event versus locally reused error', {timeout: 30000}, async t => {
  let phase: Phase = 'environment';
  let client: Client | undefined;
  let connection: Connection | undefined;
  let timedOut = false;
  let overflow = false;
  let readyCount = 0;
  const started = Date.now();
  const failures: string[] = [];
  const sequence: Array<{phase: Phase; event: EventKind}> = [];
  const messages: Array<{phase: Phase; value: unknown}> = [];
  const pending = new Set<Promise<unknown>>();
  const counts: Record<EventKind, number> = {errorMessage: 0, readyForQuery: 0, caught: 0, clientError: 0, connectionError: 0};
  let serverIdentity = false;
  let localIdentity = false;
  let fieldsUnchanged = false;
  let hookCalled = false;
  let controlSucceeded = false;

  function record(event: EventKind): void {
    counts[event]++;
    if (sequence.length < 128) sequence.push({phase, event});
    else overflow = true;
  }
  function ensure(condition: boolean, label: string): void {
    if (!condition) {
      failures.push(label);
      throw new Error('Diagnostic assertion failed');
    }
  }
  function destroy(): void {
    try { connection?.stream.destroy(); } catch { /* outcome remains uncertain */ }
  }
  function track<T>(promise: Promise<T>): Promise<T> {
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }
  function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true;
        destroy();
        reject(new Error('Diagnostic deadline exceeded'));
      }, Math.max(1, ms));
      promise.then(value => { clearTimeout(timer); resolve(value); },
        error => { clearTimeout(timer); reject(error); });
    });
  }
  function operation<T>(work: () => Promise<T>): Promise<T> {
    const remaining = 18000 - (Date.now() - started);
    return bounded(track(Promise.resolve().then(work)), Math.min(3000, Math.max(1, remaining)));
  }
  async function query(text: string, values?: unknown[]): Promise<QueryResult> {
    return operation(() => client!.query(text, values));
  }
  async function readyAfter(previous: number): Promise<void> {
    const deadline = Math.min(started + 18000, Date.now() + 3000);
    while (readyCount <= previous) {
      if (Date.now() >= deadline) {
        timedOut = true;
        destroy();
        throw new Error('Ready deadline exceeded');
      }
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
  }
  async function rejectedInsert(value: unknown): Promise<unknown> {
    try {
      await query(sql, [value]);
    } catch (error) {
      record('caught');
      return error;
    }
    ensure(false, 'Expected insert rejection');
    return undefined;
  }
  function count(p: Phase, event: EventKind): number {
    return sequence.filter(item => item.phase === p && item.event === event).length;
  }

  try {
    const connectionString = configuration();
    phase = 'setup';
    client = new Client({connectionString, ssl: false, connectionTimeoutMillis: 3000,
      statement_timeout: 3000, idle_in_transaction_session_timeout: 10000,
      application_name: 'synthetic-provenance-diagnostic'});
    connection = (client as unknown as {connection: Connection}).connection;
    client.on('error', () => record('clientError'));
    connection.on('error', () => record('connectionError'));
    connection.on('errorMessage', value => {
      record('errorMessage');
      if (messages.length < 128) messages.push({phase, value});
      else overflow = true;
    });
    connection.on('readyForQuery', () => { readyCount++; record('readyForQuery'); });
    await operation(() => client!.connect());
    await query('BEGIN');
    await query('CREATE TEMP TABLE provenance_synthetic (value integer CONSTRAINT provenance_synthetic_check CHECK (value > 0)) ON COMMIT DROP');
    await query('SAVEPOINT provenance_server');

    phase = 'server';
    const serverReady = readyCount;
    const serverError = await rejectedInsert(-1) as DriverError;
    // Query rejection can precede ReadyForQuery; do not issue cleanup yet.
    await readyAfter(serverReady);
    ensure(serverError?.code === '23514' && serverError.constraint === constraint, 'Unexpected server rejection');
    const snapshot = [serverError.code, serverError.constraint, serverError.name, serverError.message, serverError.detail];
    const serverMessages = messages.filter(item => item.phase === 'server');
    serverIdentity = serverMessages.length === 1 && serverMessages[0].value === serverError;
    ensure(serverIdentity, 'Server event identity mismatch');
    ensure(count('server', 'caught') === 1 && count('server', 'readyForQuery') === 1, 'Unexpected server event sequence');

    phase = 'server-cleanup';
    await query('ROLLBACK TO SAVEPOINT provenance_server');
    await query('RELEASE SAVEPOINT provenance_server');
    await query('SAVEPOINT provenance_local');

    phase = 'local';
    const localReady = readyCount;
    const localError = await rejectedInsert({toPostgres() { hookCalled = true; throw serverError; }});
    // pg may send Parse before parameter serialization fails, then Close and Sync.
    await readyAfter(localReady);
    localIdentity = localError === serverError;
    fieldsUnchanged = localIdentity && snapshot.every((value, index) =>
      value === [serverError.code, serverError.constraint, serverError.name, serverError.message, serverError.detail][index]);
    ensure(hookCalled && localIdentity && fieldsUnchanged, 'Local reused error mismatch');
    ensure(count('local', 'caught') === 1 && count('local', 'errorMessage') === 0 &&
      count('local', 'readyForQuery') === 1, 'Unexpected local event sequence');

    phase = 'local-cleanup';
    await query('ROLLBACK TO SAVEPOINT provenance_local');
    await query('RELEASE SAVEPOINT provenance_local');
    phase = 'control';
    const result = await query('SELECT 1 AS value');
    controlSucceeded = result.rows.length === 1 && result.rows[0].value === 1;
    ensure(controlSucceeded, 'Control query failed');
    await query('ROLLBACK');
    ensure(counts.errorMessage === 1, 'Unexpected additional errorMessage');
    ensure(counts.clientError === 0 && counts.connectionError === 0 && !overflow, 'Unexpected asynchronous error or evidence overflow');
  } catch {
    failures.push(phase + ': operation or assertion failed; details suppressed');
  } finally {
    phase = 'cleanup';
    if (failures.length || timedOut) destroy();
    if (client) {
      try { await bounded(track(Promise.resolve().then(() => client!.end())), 2000); }
      catch { failures.push('Client cleanup failed or timed out'); destroy(); }
    }
    if (pending.size) {
      try { await bounded(Promise.allSettled(Array.from(pending)), 2000); }
      catch { failures.push('Pending operation settlement timed out'); destroy(); }
    }
    if (counts.clientError || counts.connectionError || overflow) failures.push('Asynchronous error or evidence overflow');
    t.diagnostic(JSON.stringify({synthetic: true, counts, sequence, serverIdentity,
      localIdentity, fieldsUnchanged, hookCalled, controlSucceeded, timedOut, overflow}));
  }
  if (failures.length) throw new Error(failures.join('; '));
});
