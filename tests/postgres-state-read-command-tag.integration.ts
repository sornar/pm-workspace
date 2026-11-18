import test from 'node:test';
import {Pool, type PoolClient} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {PM_TABLES, tableRows} from '../server/pm-tables.ts';
import {PostgresStateStore} from '../server/postgres-state.ts';

const scope = 'synthetic-state-read-command-tag';
// This constructor URL is inert: its pool is replaced before any store method runs.
const syntheticUrl = 'postgres://postgres.synthetic:synthetic@aws-0-us-east-1.pooler.supabase.com:6543/postgres';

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

function code(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as {code?: unknown}).code : undefined;
}

type Observation = {
  poison: boolean;
  client?: PoolClient;
  commits: number;
  division: boolean;
  tag?: string;
};

// The marker is a runner contract, not proof of isolation. The independent
// runner must stop and verify termination of the entire owned cluster.
test('standalone state reads reject real aborted transaction command tags', {timeout: 240000}, async () => {
  const failures: string[] = [];
  const expect = (condition: boolean, label: string) => { if (!condition) failures.push(label); };
  let db: Awaited<ReturnType<typeof postgresFixture>> | undefined;
  let pool: Pool | undefined;
  let unusedPool: Pool | undefined;
  let uncertain = false;
  let asynchronousErrors = 0;

  try {
    checkEnvironment();
    db = await bounded(postgresFixture({timeoutMs: 10000}), 100000);
    const admin = db.admin;
    admin.on('error', () => { asynchronousErrors++; uncertain = true; });
    const runtime = new URL(db.runtimeUrl);
    const login = decodeURIComponent(runtime.username);
    if (!/^pm_workspace_test_[a-f0-9]{12}$/.test(runtime.pathname.slice(1)) ||
        !/^pm_test_[a-f0-9]{12}$/.test(login)) {
      throw new Error('FIXTURE_RESOURCE_INVALID');
    }

    await bounded((async () => {
      await admin.query("set statement_timeout = '10s'");
      await admin.query("set idle_in_transaction_session_timeout = '15s'");
      await admin.query('grant pm_workspace_writer to ' + login);
      await admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic')", [scope]);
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
        [scope, JSON.stringify([{...member, position: 0, name: 'synthetic member',
          email: 'pm@example.invalid', googleSub: 'synthetic-pm'}])]
      );

      pool = new Pool({connectionString: db!.runtimeUrl, ssl: false, max: 1,
        connectionTimeoutMillis: 10000, query_timeout: 12000,
        statement_timeout: 10000, idle_in_transaction_session_timeout: 15000,
        application_name: 'state-read-command-tag'});
      pool.on('error', () => { asynchronousErrors++; uncertain = true; });
      pool.on('connect', client => {
        client.on('error', () => { asynchronousErrors++; uncertain = true; });
      });
      const ownedPool = pool;
      let observation: Observation | undefined;
      const forwardingPool = {
        connect: async () => {
          const client = await ownedPool.connect();
          const current = observation;
          if (!current) throw new Error('OBSERVATION_MISSING');
          current.client = client;
          // All methods, including event registration and release(error), are
          // bound to the real client. Only promise-based query is intercepted.
          return new Proxy(client, {
            get(target, property) {
              if (property === 'query') {
                return async (...args: unknown[]) => {
                  const isCommit = typeof args[0] === 'string' && /^\s*commit\s*;?\s*$/i.test(args[0]);
                  if (isCommit) {
                    current.commits++;
                    if (current.poison) {
                      // Artificial negative control: the application read did
                      // not itself swallow this deliberately injected error.
                      try {
                        await target.query('select 1/0');
                      } catch (error) {
                        if (code(error) !== '22012') throw error;
                        current.division = true;
                      }
                    }
                  }
                  const result = await (Reflect.apply(target.query, target, args) as Promise<{command: string}>);
                  if (isCommit) current.tag = result.command;
                  return result;
                };
              }
              const value = Reflect.get(target, property, target);
              return typeof value === 'function' ? value.bind(target) : value;
            }
          });
        }
      } as unknown as Pool;
      const store = new PostgresStateStore(syntheticUrl, scope);
      const injectable = store as unknown as {pool: Pool};
      unusedPool = injectable.pool;
      injectable.pool = forwardingPool;
      await bounded(unusedPool.end(), 5000);
      unusedPool = undefined;

      async function snapshot(): Promise<Record<string, string>> {
        const result: Record<string, string> = {};
        for (const table of ['pm_members', 'request_receipts', 'pm_event_requests', 'activity_events'] as const) {
          const rows = await admin.query(
            `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as rows from pm_workspace.${table} t where scope=$1`,
            [scope]
          );
          result[table] = JSON.stringify(rows.rows[0].rows);
        }
        return result;
      }
      const sameObservations = (before: Record<string, string>, after: Record<string, string>, prefix: string) => {
        expect(before.pm_members === after.pm_members, prefix + '_MEMBER_UNCHANGED');
        expect(before.request_receipts === after.request_receipts, prefix + '_RECEIPTS_UNCHANGED');
        expect(before.pm_event_requests === after.pm_event_requests && before.activity_events === after.activity_events,
          prefix + '_AUDIT_UNCHANGED');
      };
      const initial = await snapshot();
      const seeded = await admin.query('select name from pm_workspace.pm_members where scope=$1 and id=$2', [scope, 'pm']);
      expect(seeded.rowCount === 1 && seeded.rows[0]?.name === 'synthetic member', 'SEED_MEMBER');

      for (const name of ['bootstrap', 'load'] as const) {
        const prefix = name === 'bootstrap' ? 'BOOTSTRAP' : 'LOAD';
        const invoke = async (): Promise<boolean> => {
          if (name === 'bootstrap') {
            const page = await store.bootstrapPage('pm');
            return page.actor.id === 'pm' && page.actor.name === 'synthetic member';
          }
          const state = await store.load();
          return state.members.some(member => member.id === 'pm' && member.name === 'synthetic member');
        };

        const positive: Observation = {poison: false, commits: 0, division: false};
        observation = positive;
        const result = await invoke();
        expect(result, prefix + '_POSITIVE_RESULT');
        expect(!!positive.client && positive.commits === 1 && positive.tag === 'COMMIT', prefix + '_POSITIVE_COMMIT');
        sameObservations(initial, await snapshot(), prefix + '_POSITIVE');

        const baseline = await snapshot();
        const negative: Observation = {poison: true, commits: 0, division: false};
        observation = negative;
        let rejected = false;
        try { await invoke(); }
        catch { rejected = true; }
        // Without a returned command tag, an unexpected driver failure could
        // leave work in flight. Do not perform cleanup as if it had stopped.
        if (negative.tag === undefined) {
          uncertain = true;
          throw new Error('NEGATIVE_OUTCOME_UNKNOWN');
        }
        expect(!!negative.client && negative.commits === 1, prefix + '_NEGATIVE_COMMIT_REQUESTED');
        expect(negative.division, prefix + '_NEGATIVE_SQLSTATE_22012');
        expect(negative.tag === 'ROLLBACK', prefix + '_NEGATIVE_ROLLBACK_TAG');
        expect(rejected, prefix + '_NEGATIVE_ADAPTER_REJECTS');
        sameObservations(baseline, await snapshot(), prefix + '_NEGATIVE');

        const fresh = await ownedPool.connect();
        try {
          expect(!!negative.client && fresh !== negative.client, prefix + '_FAILED_CLIENT_NOT_REUSED');
          const response = await fresh.query('select 1 as value');
          expect(response.rows[0]?.value === 1, prefix + '_FRESH_CLIENT_WORKS');
        } finally { fresh.release(); }
      }
      expect(asynchronousErrors === 0, 'ASYNC_DRIVER_ERROR');
    })(), 70000);
  } catch {
    uncertain = true;
    failures.push('DIAGNOSTIC_UNEXPECTED_FAILURE');
  } finally {
    // A deadline does not cancel its operation. In that case the runner, not
    // this test, must stop and verify the entire cluster; do not race cleanup.
    if (!uncertain && unusedPool) {
      try { await bounded(unusedPool.end(), 5000); }
      catch { uncertain = true; failures.push('UNUSED_POOL_CLEANUP_UNKNOWN'); }
    }
    if (!uncertain && pool) {
      try { await bounded(pool.end(), 15000); }
      catch { uncertain = true; failures.push('POOL_CLEANUP_UNKNOWN'); }
    }
    if (!uncertain && db) {
      try { await bounded(db.close(), 55000); }
      catch { uncertain = true; failures.push('FIXTURE_CLEANUP_UNKNOWN'); }
    }
    if (asynchronousErrors) {
      uncertain = true;
      failures.push('ASYNC_DRIVER_ERROR');
    }
    if (uncertain) failures.push('RUNNER_MUST_STOP_AND_VERIFY_OWNED_CLUSTER');
  }
  if (failures.length) throw new Error(failures.join('; '));
});
