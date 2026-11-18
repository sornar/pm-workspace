import test from 'node:test';
import {Pool, type PoolClient} from 'pg';
import {isDeepStrictEqual} from 'node:util';
import {PostgresKpiStore} from '../server/kpi-store.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const syntheticUrl = 'postgresql://unused:unused@fixture.supabase.co/postgres';
const positiveId = '11111111-1111-4111-8111-111111111111';
const negativeId = '22222222-2222-4222-8222-222222222222';

function checkEnvironment(): void {
  if (process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER !== 'fixture-cleanup-runner-v1') throw new Error('ENV_MARKER_REQUIRED');
  if (Object.keys(process.env).some(key => /^PG/i.test(key))) throw new Error('ENV_PG_OVERRIDES_FORBIDDEN');
  let url: URL;
  try { url = new URL(process.env.PM_TEST_DATABASE_URL ?? ''); }
  catch { throw new Error('ENV_DATABASE_URL_INVALID'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port ||
      !url.username || !url.password || url.search || url.hash ||
      !/^\/pm_workspace_test[a-z0-9_]*$/.test(url.pathname)) {
    throw new Error('ENV_DISPOSABLE_LOOPBACK_REQUIRED');
  }
}

function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DEADLINE_OUTCOME_UNKNOWN')), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function code(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? (error as {code?: unknown}).code : undefined;
}
function rejectedOutcome(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'outcome' in error && (error as {outcome?: unknown}).outcome === 'rejected';
}

// The marker is a runner contract, not proof of cluster isolation. The runner
// must stop and verify the entire owned cluster after an uncertain outcome.
test('classic KPI real PostgreSQL command tag', {timeout: 300000}, async () => {
  checkEnvironment();
  let db: Awaited<ReturnType<typeof postgresFixture>> | undefined;
  let pool: Pool | undefined;
  let uncertain = false;
  let asynchronousErrors = 0;
  let workSettled = true;
  const failures: string[] = [];
  const expect = (condition: boolean, label: string) => { if (!condition) failures.push(label); };

  try {
    const creation = postgresFixture({timeoutMs: 10000});
    // If the outer deadline expires, the runner must reconcile the cluster.
    // A late fixture is still offered cleanup rather than being forgotten.
    let creationExpired = false;
    void creation.then(late => {
      if (creationExpired) void late.close().catch(() => {});
    }, () => {});
    try { db = await bounded(creation, 100000); }
    catch (error) { creationExpired = true; throw error; }
    const admin = db.admin;
    admin.on('error', () => { asynchronousErrors++; uncertain = true; });
    const runtime = new URL(db.runtimeUrl);
    if (!/^pm_workspace_test_[a-f0-9]{12}$/.test(runtime.pathname.slice(1)) ||
        !/^pm_test_[a-f0-9]{12}$/.test(decodeURIComponent(runtime.username))) {
      throw new Error('FIXTURE_RESOURCE_INVALID');
    }
    pool = new Pool({connectionString: db.runtimeUrl, ssl: false, max: 1,
      connectionTimeoutMillis: 10000, query_timeout: 12000,
      statement_timeout: 10000, idle_in_transaction_session_timeout: 15000,
      application_name: 'kpi-command-tag-diagnostic'});
    pool.on('error', () => { asynchronousErrors++; uncertain = true; });
    pool.on('connect', client => client.on('error', () => { asynchronousErrors++; uncertain = true; }));
    const removed = new Set<PoolClient>();
    const removalWaiters = new Map<PoolClient, () => void>();
    pool.on('remove', client => { removed.add(client); removalWaiters.get(client)?.(); });
    const waitForRemoval = async (client: PoolClient) => {
      if (!removed.has(client)) await bounded(new Promise<void>(resolve => { removalWaiters.set(client, resolve); }), 12000);
      expect(removed.has(client), 'NEGATIVE_CLIENT_REMOVAL_COMPLETED');
    };
    const ownedPool = pool;
    let checked: PoolClient | undefined;
    // Only capture the genuine checked-out client; do not intercept query or release.
    const wrapper = {
      connect: async () => { checked = await ownedPool.connect(); return checked; },
      on: () => wrapper
    } as unknown as Pool;
    const store = new PostgresKpiStore(syntheticUrl, 'test-scope', wrapper);

    const operation = (async () => {
      await admin.query("set statement_timeout = '10s'");
      await admin.query("set idle_in_transaction_session_timeout = '15s'");
      async function snapshot(): Promise<Record<string, string>> {
        const result: Record<string, string> = {};
        for (const table of ['kpi_receipts', 'kpi_audit'] as const) {
          const rows = await admin.query(`select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) as rows from pm_workspace.${table} t`);
          result[table] = JSON.stringify(rows.rows[0].rows);
        }
        return result;
      }
      async function bodies(table: 'kpi_receipts' | 'kpi_audit', id: string): Promise<unknown[]> {
        const rows = await admin.query(`select body from pm_workspace.${table} where id=$1`, [id]);
        return rows.rows.map(row => row.body);
      }
      const positiveReceipt = {kind: 'synthetic-receipt', id: positiveId};
      const positiveAudit = {kind: 'synthetic-audit', id: positiveId};
      const negativeReceipt = {kind: 'synthetic-receipt', id: negativeId};
      const negativeAudit = {kind: 'synthetic-audit', id: negativeId};
      const initial = await snapshot();
      expect((await bodies('kpi_receipts', positiveId)).length === 0 && (await bodies('kpi_audit', positiveId)).length === 0, 'POSITIVE_IDS_ABSENT');
      expect((await bodies('kpi_receipts', negativeId)).length === 0 && (await bodies('kpi_audit', negativeId)).length === 0, 'NEGATIVE_IDS_ABSENT');
      checked = undefined;
      let positiveEntered = false;
      const positive = await store.transaction(async tx => {
        positiveEntered = true;
        if (!checked) throw new Error('POSITIVE_CLIENT_MISSING');
        await tx.writeReceipt(positiveId, positiveReceipt);
        await tx.audit(positiveAudit);
        return 'positive';
      });
      const committed = await snapshot();
      expect(positiveEntered && positive === 'positive', 'POSITIVE_TRANSACTION_RESULT');
      expect(committed.kpi_receipts !== initial.kpi_receipts && isDeepStrictEqual(await bodies('kpi_receipts', positiveId), [positiveReceipt]), 'POSITIVE_RECEIPT_COMMITTED');
      expect(committed.kpi_audit !== initial.kpi_audit && isDeepStrictEqual(await bodies('kpi_audit', positiveId), [positiveAudit]), 'POSITIVE_AUDIT_COMMITTED');

      checked = undefined;
      let failedClient: PoolClient | undefined;
      let negativeEntered = false;
      let wroteReceipt = false;
      let wroteAudit = false;
      let sawDivision = false;
      let rejected = false;
      let classified = false;
      try {
        await store.transaction(async tx => {
          negativeEntered = true;
          if (!checked) throw new Error('NEGATIVE_CLIENT_MISSING');
          failedClient = checked;
          await tx.writeReceipt(negativeId, negativeReceipt);
          wroteReceipt = true;
          await tx.audit(negativeAudit);
          wroteAudit = true;
          // Deliberate diagnostic injection, not a natural application path.
          try { await checked.query('select 1/0'); }
          catch (error) {
            if (code(error) !== '22012') throw error;
            sawDivision = true;
          }
          return 'nominal';
        });
      } catch (error) {
        rejected = true;
        classified = rejectedOutcome(error);
        if (!classified) uncertain = true;
      }
      expect(negativeEntered && wroteReceipt && wroteAudit && !!failedClient, 'NEGATIVE_WRITES_ATTEMPTED');
      expect(sawDivision, 'NEGATIVE_SQLSTATE_22012');
      expect(rejected, 'NEGATIVE_NOMINAL_SUCCESS_REJECTED');
      expect(classified, 'NEGATIVE_ROLLBACK_OUTCOME_REJECTED');
      const after = await snapshot();
      expect(after.kpi_receipts === committed.kpi_receipts && (await bodies('kpi_receipts', negativeId)).length === 0, 'NEGATIVE_RECEIPT_ROLLED_BACK');
      expect(after.kpi_audit === committed.kpi_audit && (await bodies('kpi_audit', negativeId)).length === 0, 'NEGATIVE_AUDIT_ROLLED_BACK');
      const fresh = await ownedPool.connect();
      try {
        expect(!!failedClient && fresh !== failedClient, 'NEGATIVE_FAILED_CLIENT_DISCARDED');
        const result = await fresh.query('select 1 as value');
        expect(result.rows[0]?.value === 1, 'NEGATIVE_FRESH_CLIENT_WORKS');
      } finally { fresh.release(); }
      // pg-pool removes a failed client from its list before client.end finishes.
      // Await the documented pool remove event before dropping the fixture database.
      if (failedClient && fresh !== failedClient) await waitForRemoval(failedClient);
      expect(asynchronousErrors === 0, 'ASYNC_DRIVER_ERROR');
    })();
    workSettled = false;
    void operation.then(() => { workSettled = true; }, () => { workSettled = true; });
    await bounded(operation, 60000);
  } catch {
    uncertain = true;
    failures.push('DIAGNOSTIC_UNEXPECTED_FAILURE');
  } finally {
    let poolClosed = !pool;
    if (pool) {
      try { await bounded(pool.end(), 15000); poolClosed = true; }
      catch { uncertain = true; failures.push('POOL_CLEANUP_UNKNOWN'); }
    }
    // Avoid dropping a fixture while an operation or pool close may still run.
    if (db && workSettled && poolClosed) {
      try { await bounded(db.close(), 55000); }
      catch (error) {
        uncertain = true;
        failures.push('FIXTURE_CLEANUP_UNKNOWN');
        const candidates: unknown[] = [error];
        const visited = new Set<unknown>();
        while (candidates.length) {
          const item = candidates.pop();
          if (!item || typeof item !== 'object' || visited.has(item)) continue;
          visited.add(item);
          if (item instanceof AggregateError) candidates.push(...item.errors);
          if ('code' in item && (item as {code?: unknown}).code === '55006') failures.push('FIXTURE_DATABASE_IN_USE');
          if (item instanceof Error && /^(Pool close|Setup close|Database drop|Login drop|Admin close) timed out/.test(item.message)) failures.push('FIXTURE_SUBOP_TIMEOUT');
        }
      }
    } else if (db) {
      uncertain = true;
      failures.push('FIXTURE_CLEANUP_DEFERRED');
    }
    if (asynchronousErrors) uncertain = true;
    if (uncertain) failures.push('RUNNER_MUST_STOP_AND_VERIFY_OWNED_CLUSTER');
  }
  if (failures.length) throw new Error(failures.join('; '));
});
