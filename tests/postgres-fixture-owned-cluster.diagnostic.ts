// Local diagnostic only. The runner must own and destroy the disposable cluster.
// The marker and loopback address do not prove isolation.
import test from 'node:test';
import {Client, type PoolClient} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';

const marker = 'fixture-cleanup-runner-v1';
const timeoutMs = 10000;
const operationMs = 15000;
const cleanupMs = 200000;
type Fixture = Awaited<ReturnType<typeof postgresFixture>>;
type Names = {database: string; login: string};
type Outcome = PromiseSettledResult<void>;
class DiagnosticCheckError extends Error {}
class UncertainError extends DiagnosticCheckError {}

function guard(): string {
  if (process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER !== marker) throw new Error('Owned disposable cluster marker required.');
  const raw = process.env.PM_TEST_DATABASE_URL;
  const match = raw?.match(/^postgres(?:ql)?:\/\/(?:[^\s/?#@]*@)?127\.0\.0\.1:([0-9]+)\/pm_workspace_test_bootstrap$/);
  if (!raw || !match || Number(match[1]) < 1 || Number(match[1]) > 65535) {
    throw new Error('An explicit IPv4 loopback bootstrap URL and numeric port are required.');
  }
  try {
    const url = new URL(raw);
    if (url.hostname !== '127.0.0.1' || url.pathname !== '/pm_workspace_test_bootstrap' || url.search || url.hash) throw new Error();
  } catch {
    throw new Error('Invalid bootstrap URL.');
  }
  return raw;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new DiagnosticCheckError(message);
}

function namesOf(fixture: Fixture): Names {
  const admin = new URL(fixture.adminUrl);
  const runtime = new URL(fixture.runtimeUrl);
  const database = admin.pathname.slice(1);
  const login = runtime.username;
  const match = /^pm_workspace_test_([0-9a-f]{12})$/.exec(database);
  check(match && login === `pm_test_${match[1]}`, 'Invalid generated fixture names.');
  check(runtime.pathname === admin.pathname, 'Fixture database names differ.');
  return {database, login};
}

// This deadline observes late rejection; it does not cancel the operation.
async function bounded<T>(label: string, ms: number, action: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(action).catch(error => {
        if (error instanceof Error && /^(Query read timeout|timeout expired|Connection terminated due to connection timeout|timeout exceeded when trying to connect)$/.test(error.message)) {
          throw new UncertainError(`${label} timed out; outcome is uncertain.`);
        }
        throw error;
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UncertainError(`${label} timed out; outcome is uncertain.`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function settled(promise: Promise<void>): Promise<Outcome> {
  return promise.then(
    () => ({status: 'fulfilled', value: undefined} as const),
    reason => ({status: 'rejected', reason} as const),
  );
}

function issue(error: unknown, fallback: string): string {
  return error instanceof DiagnosticCheckError ? error.message : fallback;
}

function checkout(fixture: Fixture, issues: string[], clientErrors: Error[]): Promise<PoolClient> {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new UncertainError('Pool checkout timed out; outcome is uncertain.'));
    }, operationMs);
    Promise.resolve().then(() => fixture.pool.connect()).then(client => {
      clearTimeout(timer);
      client.on('error', error => { clientErrors.push(error); });
      if (timedOut) {
        try { client.release(true); }
        catch {
          issues.push('Late pool client release failed; outcome is uncertain.');
          console.error('Late pool client release failed; outcome is uncertain.');
        }
      } else resolve(client);
    }, () => {
      clearTimeout(timer);
      if (!timedOut) reject(new DiagnosticCheckError('Pool checkout failed; outcome may be uncertain.'));
    });
  });
}

function hasCause(value: Error): boolean {
  return value.cause !== undefined;
}

// Accept exactly the fixture's three expected cleanup failures, including the
// empty timeout aggregate. Any other nested error or cause is an extra failure.
function blockedClose(error: unknown, names: Names): boolean {
  if (!(error instanceof AggregateError) || hasCause(error)) return false;
  const message = `PostgreSQL fixture cleanup failed or timed out; cleanup may be incomplete. Unresolved: database ${names.database}, login ${names.login}.`;
  if (error.message !== message || error.errors.length !== 3) return false;
  let pool = 0, database = 0, skip = 0;
  for (const item of error.errors) {
    if (item instanceof AggregateError && !hasCause(item) && item.errors.length === 0 &&
        item.message === `Pool close timed out after ${timeoutMs}ms; outcome is unknown.`) {
      pool++;
    } else if (item instanceof Error && !(item instanceof AggregateError) && !hasCause(item) &&
               'code' in item && item.code === '55006') {
      database++;
    } else if (item instanceof Error && !(item instanceof AggregateError) && !hasCause(item) &&
               item.message === 'Login drop was not attempted because database cleanup or the admin connection is unresolved.') {
      skip++;
    } else return false;
  }
  return pool === 1 && database === 1 && skip === 1;
}

async function exists(admin: Client, names: Names): Promise<{database: boolean; login: boolean}> {
  const db = await bounded('Database inventory query', operationMs, () => admin.query('select datname from pg_database where datname = $1', [names.database]));
  const role = await bounded('Role inventory query', operationMs, () => admin.query('select rolname from pg_roles where rolname = $1 and rolcanlogin', [names.login]));
  return {database: db.rows.length === 1, login: role.rows.length === 1};
}

async function inventory(admin: Client): Promise<string> {
  const db = await bounded('Database inventory query', operationMs, () => admin.query('select datname from pg_database where datname ~ $1 order by datname', ['^pm_workspace_test_[0-9a-f]{12}$']));
  const roles = await bounded('Role inventory query', operationMs, () => admin.query('select rolname from pg_roles where rolcanlogin and rolname ~ $1 order by rolname', ['^pm_test_[0-9a-f]{12}$']));
  return JSON.stringify([db.rows.map(row => row.datname), roles.rows.map(row => row.rolname)]);
}

test('local diagnostic: real fixture cleanup in an owned disposable cluster', async () => {
  const raw = guard();
  const issues: string[] = [];
  const clientErrors: Error[] = [];
  const poolErrors: Error[] = [];
  const adminErrors: Error[] = [];
  const admin = new Client({connectionString: raw, ssl: false, connectionTimeoutMillis: timeoutMs, query_timeout: operationMs});
  admin.on('error', error => { adminErrors.push(error); });
  let adminAttempted = false;
  const watchPool = (fixture: Fixture) => fixture.pool.on('error', error => { poolErrors.push(error); });
  try {
    adminAttempted = true;
    await bounded('Admin connect', operationMs, () => admin.connect());

    let successful: Fixture | undefined;
    let successClose: Promise<PromiseSettledResult<void>[]> | undefined;
    let successCloseObserved = false;
    try {
      successful = await postgresFixture();
      watchPool(successful);
      const names = namesOf(successful);
      const before = await exists(admin, names);
      check(before.database && before.login, 'Successful fixture resources missing.');
      const client = await checkout(successful, issues, clientErrors);
      let destroy = false;
      try {
        const result = await bounded('Fixture pool query', operationMs, () => client.query('select 1 as value'));
        check(result.rows[0]?.value === 1, 'Fixture pool query failed.');
      } catch (error) {
        destroy = true;
        throw error;
      } finally {
        try { client.release(destroy); } catch { issues.push('Fixture client release failed.'); }
      }
      successClose = Promise.allSettled([successful.close(), successful.close()]);
      successCloseObserved = true;
      const outcomes = await bounded('Concurrent fixture cleanup', cleanupMs, () => successClose!);
      check(outcomes.every(outcome => outcome.status === 'fulfilled'), 'Concurrent closes failed; cleanup may be unresolved.');
      const after = await exists(admin, names);
      check(!after.database && !after.login, 'Successful fixture resources remain.');
      const expectedShared = ['anon', 'authenticated', 'pm_kpi_server', 'pm_workspace_writer'];
      const shared = await bounded('Shared role query', operationMs, () => admin.query('select rolname from pg_roles where rolname=any($1::text[]) order by rolname', [expectedShared]));
      check(JSON.stringify(shared.rows.map(row => row.rolname)) === JSON.stringify([...expectedShared].sort()), 'Shared fixture roles were not retained.');
    } catch (error) {
      issues.push(issue(error, 'Successful-fixture diagnostic failed; cleanup may be unresolved.'));
    } finally {
      if (successful && !successCloseObserved) {
        try {
          successClose = Promise.allSettled([successful.close()]);
          successCloseObserved = true;
          const outcomes = await bounded('Successful fixture cleanup', cleanupMs, () => successClose!);
          if (outcomes.some(outcome => outcome.status === 'rejected')) issues.push('Successful-fixture cleanup failed; outcome is unresolved.');
        } catch (error) {
          issues.push(issue(error, 'Successful-fixture cleanup failed; outcome is unresolved.'));
        }
      }
    }
    if (issues.length) throw new DiagnosticCheckError('Stop after unsuccessful fixture cleanup.');

    let unexpectedFixture: Fixture | undefined;
    try {
      const before = await inventory(admin);
      const synthetic = new Error('unique synthetic beforeMigration failure');
      let caught: unknown;
      let rejected = false;
      try {
        unexpectedFixture = await postgresFixture({beforeMigration: async () => { throw synthetic; }});
      } catch (error) {
        rejected = true;
        caught = error;
      }
      check(rejected && caught === synthetic, 'Synthetic hook error or cleanup outcome was unexpected.');
      check(await inventory(admin) === before, 'Fixture inventory changed after hook failure.');
    } catch (error) {
      issues.push(issue(error, 'Synthetic-hook diagnostic failed; setup cleanup may be unresolved.'));
    } finally {
      if (unexpectedFixture) {
        watchPool(unexpectedFixture);
        try { await bounded('Unexpected fixture cleanup', cleanupMs, () => unexpectedFixture!.close()); }
        catch (error) { issues.push(issue(error, 'Unexpected fixture cleanup failed; outcome is unresolved.')); }
      }
    }
    if (issues.length) throw new DiagnosticCheckError('Stop after unsuccessful hook cleanup.');

    let heldFixture: Fixture | undefined;
    let held: PoolClient | undefined;
    let heldNames: Names | undefined;
    let closeOutcome: Promise<Outcome> | undefined;
    let closeObserved = false;
    let destroyHeld = false;
    try {
      heldFixture = await postgresFixture({timeoutMs});
      watchPool(heldFixture);
      heldNames = namesOf(heldFixture);
      const before = await exists(admin, heldNames);
      check(before.database && before.login, 'Held fixture resources missing.');
      held = await checkout(heldFixture, issues, clientErrors);
      try {
        const result = await bounded('Held client query', operationMs, () => held!.query('select 1 as value'));
        check(result.rows[0]?.value === 1, 'Held client query failed.');
      } catch (error) { destroyHeld = true; throw error; }
      closeOutcome = settled(heldFixture.close());
      closeObserved = true;
      const outcome = await bounded('Held fixture cleanup', 60000, () => closeOutcome!);
      check(outcome.status === 'rejected' && blockedClose(outcome.reason, heldNames),
        'Held cleanup error list differed from the exact expected timeout, 55006 and dependent-login skip; extra or nested failures are rejected.');
      const after = await exists(admin, heldNames);
      check(after.database && after.login, 'In-use fixture resources were removed.');
      try {
        const result = await bounded('Held client usability query', operationMs, () => held!.query('select 1 as value'));
        check(result.rows[0]?.value === 1, 'Held client was disconnected.');
      } catch (error) { destroyHeld = true; throw error; }
    } catch (error) {
      issues.push(issue(error, 'Held-client diagnostic failed; cleanup may be unresolved.'));
    } finally {
      if (held) {
        try { held.release(destroyHeld); }
        catch { issues.push('Held client release failed; outcome is uncertain.'); }
      }
      // This is reconciliation information, not a claim that release cleaned up.
      if (heldNames) console.log(`Unresolved; manual reconciliation required: database ${heldNames.database}, login ${heldNames.login}.`);
      else if (heldFixture) issues.push('Held fixture names could not be validated; cleanup is unresolved.');
      if (heldFixture && !closeObserved) {
        try {
          closeOutcome = settled(heldFixture.close());
          closeObserved = true;
          const outcome = await bounded('Held fixture cleanup', 60000, () => closeOutcome!);
          if (outcome.status === 'rejected') issues.push('Held-fixture cleanup failed; outcome is unresolved.');
        } catch (error) {
          issues.push(issue(error, 'Held-fixture cleanup failed; outcome is unresolved.'));
        }
      }
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
  } catch (error) {
    if (!issues.length) issues.push(issue(error, 'Admin connection or diagnostic operation failed; outcome may be uncertain.'));
  } finally {
    if (adminAttempted) {
      try { await bounded('Diagnostic admin cleanup', operationMs, () => admin.end()); }
      catch (error) { issues.push(issue(error, 'Diagnostic admin cleanup failed; outcome is uncertain.')); }
    }
    if (clientErrors.length || poolErrors.length || adminErrors.length) issues.push('Unexpected diagnostic client or pool error.');
  }
  // Never include driver errors, URLs, passwords, SQL, or fixture objects.
  if (issues.length) throw new Error(issues.join(' '));
});
