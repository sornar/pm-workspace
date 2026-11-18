import test from 'node:test';
import {appendFileSync} from 'node:fs';
import {Pool, type PoolClient} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {PM_TABLES, tableRows} from '../server/pm-tables.ts';
import {PostgresStateStore} from '../server/postgres-state.ts';

const scope = 'synthetic-writer-command-tag';
const syntheticUrl = 'postgres://postgres.synthetic:synthetic@aws-0-us-east-1.pooler.supabase.com:6543/postgres';
function traceProgress(stage:string):void {
 const file=process.env.PM_TEST_PROGRESS_FILE?.replaceAll('\\','/').replace(/progress\.log$/,'progress-writer.log');
 const allowed=/^(fixture-start|fixture-done|seed-start|seed-done|pool-start|pool-done|positive-start|positive-done|negative-start|negative-done|cleanup-start|pool-closed|fixture-closed|cleanup-done|caught-(?:22012|23503|23505|25P02|42501|42703|42P01|Error|TypeError|AssertionError|other))$/;
 if(file&&/^D:\/Workspace\/pm-workspace\/\.data\/modernization-20261005\/pg-fixture-[A-Za-z0-9]{6}\/progress-writer\.log$/i.test(file)&&allowed.test(stage))appendFileSync(file,stage+'\n');
}

function checkEnvironment(): void {
  if (process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER !== 'fixture-cleanup-runner-v1') {
    throw new Error('ENV_MARKER_REQUIRED');
  }
  if (Object.keys(process.env).some(key => /^PG/i.test(key))) {
    throw new Error('ENV_PG_OVERRIDES_FORBIDDEN');
  }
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
    promise.then(value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); });
  });
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as {code?: unknown}).code : undefined;
}

function rejectedOutcome(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'outcome' in error &&
    (error as {outcome?: unknown}).outcome === 'rejected';
}

// The marker is a runner contract, not proof of isolation. The independent
// runner must stop and verify termination of the entire owned cluster.
test('workspace writer real PostgreSQL command tag', {timeout: 240000}, async () => {
  checkEnvironment();
  let db: Awaited<ReturnType<typeof postgresFixture>> | undefined;
  let pool: Pool | undefined;
  let unusedPool: Pool | undefined;
  let uncertain = false;
  let asynchronousErrors = 0;
  const failures: string[] = [];
  const expect = (condition: boolean, label: string) => { if (!condition) failures.push(label); };

  try {
    traceProgress('fixture-start');
    db = await bounded(postgresFixture({timeoutMs: 10000}), 100000);
    traceProgress('fixture-done');
    const admin = db.admin;
    admin.on('error', () => { asynchronousErrors++; uncertain = true; });
    const runtime = new URL(db.runtimeUrl);
    const database = runtime.pathname.slice(1);
    const login = decodeURIComponent(runtime.username);
    if (!/^pm_workspace_test_[a-f0-9]{12}$/.test(database) ||
        !/^pm_test_[a-f0-9]{12}$/.test(login)) {
      throw new Error('FIXTURE_RESOURCE_INVALID');
    }

    await bounded((async () => {
      traceProgress('seed-start');
      await admin.query("set statement_timeout = '10s'");
      await admin.query("set idle_in_transaction_session_timeout = '15s'");
      await admin.query('grant pm_workspace_writer to ' + login);
      await admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic')", [scope]);

      // Generate the member columns from the same static table definition used
      // by the state writer; no other fixture domain rows are inserted.
      const definition = PM_TABLES.find(item => item.table === 'members');
      if (!definition) throw new Error('SEED_DEFINITION_MISSING');
      const member = tableRows(materializeCurrent(fixture()), definition).find(row => row.id === 'pm');
      if (!member) throw new Error('SEED_MEMBER_MISSING');
      const fields = ['position', ...Object.keys(definition.fields)];
      const quote = (value: string) => '"' + value + '"';
      const columns = fields.map(quote).join(',');
      const record = ['position integer', ...Object.entries(definition.fields)
        .map(([name, type]) => quote(name) + ' ' + type)].join(',');
      await admin.query(
        `insert into pm_workspace.pm_members(scope,${columns}) select $1,${columns} from jsonb_to_recordset($2::jsonb) as r(${record})`,
        [scope, JSON.stringify([{...member, position: 0, name: 'synthetic initial'}])]
      );

      traceProgress('seed-done');
      traceProgress('pool-start');
      pool = new Pool({connectionString: db!.runtimeUrl, ssl: false, max: 1,
        connectionTimeoutMillis: 10000, query_timeout: 12000,
        statement_timeout: 10000, idle_in_transaction_session_timeout: 15000,
        application_name: 'workspace-writer-command-tag'});
      pool.on('error', () => { asynchronousErrors++; uncertain = true; });
      pool.on('connect', client => {
        client.on('error', () => { asynchronousErrors++; uncertain = true; });
      });
      const ownedPool = pool;
      let checked: PoolClient | undefined;
      // Capture only the checked-out object; query and release are untouched.
      const wrapper = {connect: async () => {
        checked = await ownedPool.connect();
        return checked;
      }} as unknown as Pool;
      const store = new PostgresStateStore(syntheticUrl, scope);
      const injectable = store as unknown as {pool: Pool};
      unusedPool = injectable.pool;
      injectable.pool = wrapper;
      await bounded(unusedPool.end(), 5000);
      unusedPool = undefined;
      traceProgress('pool-done');

      async function snapshot() {
        const tables = ['pm_members', 'request_receipts', 'pm_event_requests', 'activity_events'] as const;
        const result: Record<string, string> = {};
        for (const table of tables) {
          const rows = await admin.query(
            `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as rows from pm_workspace.${table} t where scope=$1`,
            [scope]
          );
          result[table] = JSON.stringify(rows.rows[0].rows);
        }
        return result;
      }
      async function memberName(): Promise<unknown> {
        const result = await admin.query('select name from pm_workspace.pm_members where scope=$1 and id=$2', [scope, 'pm']);
        return result.rows[0]?.name;
      }
      const unchangedOtherRows = (a: Record<string, string>, b: Record<string, string>) =>
        a.request_receipts === b.request_receipts && a.pm_event_requests === b.pm_event_requests &&
        a.activity_events === b.activity_events;

      traceProgress('positive-start');
      const initial = await snapshot();
      expect(await memberName() === 'synthetic initial', 'POSITIVE_SEED_MEMBER');
      checked = undefined;
      let positiveEntered = false;
      let positiveUpdated = false;
      const positive = await store.withWriter(async () => {
        positiveEntered = true;
        if (!checked) throw new Error('POSITIVE_CLIENT_MISSING');
        const result = await checked.query('update pm_workspace.pm_members set name=$3 where scope=$1 and id=$2',
          [scope, 'pm', 'synthetic committed']);
        positiveUpdated = result.rowCount === 1;
        return 'positive';
      });
      const committed = await snapshot();
      expect(positiveEntered && positiveUpdated && positive === 'positive', 'POSITIVE_WRITER_RESULT');
      expect(await memberName() === 'synthetic committed' && committed.pm_members !== initial.pm_members,
        'POSITIVE_DURABLE_COMMIT');
      expect(unchangedOtherRows(initial, committed), 'POSITIVE_RECEIPT_AUDIT_UNCHANGED');

      traceProgress('positive-done');
      traceProgress('negative-start');
      const baseline = await snapshot();
      checked = undefined;
      let negativeEntered = false;
      let negativeUpdated = false;
      let sawDivision = false;
      let rejected = false;
      let failedClient: PoolClient | undefined;
      try {
        await store.withWriter(async () => {
          negativeEntered = true;
          if (!checked) throw new Error('NEGATIVE_CLIENT_MISSING');
          failedClient = checked;
          const result = await checked.query('update pm_workspace.pm_members set name=$3 where scope=$1 and id=$2',
            [scope, 'pm', 'synthetic must roll back']);
          negativeUpdated = result.rowCount === 1;
          try {
            await checked.query('select 1/0');
          } catch (error) {
            if (errorCode(error) !== '22012') throw error;
            sawDivision = true;
          }
          return 'nominal';
        });
      } catch (error) {
        rejected = true;
        // An unclassified rejection could be a driver failure with work still
        // running. Do not treat it as evidence of a known rollback.
        if (!rejectedOutcome(error)) uncertain = true;
      }
      expect(negativeEntered && negativeUpdated && !!failedClient, 'NEGATIVE_WRITER_UPDATE');
      expect(sawDivision, 'NEGATIVE_SQLSTATE_22012');
      expect(rejected, 'NEGATIVE_ADAPTER_REJECTS');
      const after = await snapshot();
      expect(after.pm_members === baseline.pm_members, 'NEGATIVE_MEMBER_UNCHANGED');
      expect(unchangedOtherRows(baseline, after), 'NEGATIVE_RECEIPT_AUDIT_UNCHANGED');
      const fresh = await ownedPool.connect();
      try {
        expect(!!failedClient && fresh !== failedClient, 'NEGATIVE_FAILED_CLIENT_NOT_REUSED');
        const result = await fresh.query('select 1 as value');
        expect(result.rows[0]?.value === 1, 'NEGATIVE_FRESH_CLIENT_WORKS');
      } finally { fresh.release(); }
      expect(asynchronousErrors === 0, 'ASYNC_DRIVER_ERROR');
      traceProgress('negative-done');
    })(), 60000);
  } catch (error) {
    const value=errorCode(error);
    const known=typeof value==='string'&&/^(22012|23503|23505|25P02|42501|42703|42P01)$/.test(value)?value:error instanceof Error&&/^(Error|TypeError|AssertionError)$/.test(error.name)?error.name:'other';
    traceProgress('caught-'+known);
    uncertain = true;
    failures.push('DIAGNOSTIC_UNEXPECTED_FAILURE');
  } finally {
    traceProgress('cleanup-start');
    if (unusedPool) {
      try { await bounded(unusedPool.end(), 5000); }
      catch { uncertain = true; failures.push('UNUSED_POOL_CLEANUP_UNKNOWN'); }
    }
    if (pool) {
      try { await bounded(pool.end(), 15000); traceProgress('pool-closed'); }
      catch { uncertain = true; failures.push('POOL_CLEANUP_UNKNOWN'); }
    }
    if (db && !uncertain) {
      try { await bounded(db.close(), 55000); traceProgress('fixture-closed'); }
      catch { uncertain = true; failures.push('FIXTURE_CLEANUP_UNKNOWN'); }
    }
    if (asynchronousErrors) uncertain = true;
    if (uncertain) failures.push('RUNNER_MUST_STOP_AND_VERIFY_OWNED_CLUSTER');
  }
  traceProgress('cleanup-done');
  if (failures.length) throw new Error(failures.join('; '));
});
