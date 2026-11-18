import test from 'node:test';
import {appendFileSync} from 'node:fs';
import {Pool, type PoolClient} from 'pg';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture, NOW} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {writePmState} from '../server/postgres-state.ts';
import {PostgresBauStore} from '../server/bau-postgres.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';

const scope = 'test-command-tag';
const marker = 'fixture-cleanup-runner-v1';
function traceProgress(stage: string): void {
  const file = process.env.PM_TEST_PROGRESS_FILE?.replaceAll('\\','/');
  const allowed = /^(fixture-start|fixture-done|seed-start|seed-done|negative-start|negative-done|(?:read|readHistory|transact|transaction)-(?:success-start|success-done|abort-start|abort-done)|caught-(?:22012|23503|23505|25P02|42501|42703|42P01|other)|cleanup-start|pool-closed|fixture-closed|cleanup-done)$/;
  if (file && /^D:\/Workspace\/pm-workspace\/\.data\/modernization-20261005\/pg-fixture-[A-Za-z0-9]{6}\/progress\.log$/i.test(file) && allowed.test(stage)) {
    appendFileSync(file, stage + '\n');
  }
}
const tables = [
  'pm_members', 'pm_tasks', 'activity_events', 'pm_event_requests',
  'request_receipts', 'bau_schedules', 'bau_schedule_versions',
  'bau_occurrences', 'bau_receipts', 'kpi_period_cycles',
  'kpi_period_measurements', 'kpi_period_publications',
  'kpi_period_receipts', 'kpi_period_audit'
] as const;

function checkEnvironment(): void {
  if (process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER !== marker) throw new Error('Missing runner marker.');
  if (Object.keys(process.env).some(k => /^PG/i.test(k))) throw new Error('PG environment overrides are forbidden.');
  let url: URL;
  try { url = new URL(process.env.PM_TEST_DATABASE_URL ?? ''); }
  catch { throw new Error('Invalid test database configuration.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port ||
      !url.username || !url.password || url.search || url.hash ||
      !/^\/pm_workspace_test[a-z0-9_]*$/.test(url.pathname)) {
    throw new Error('An explicit loopback disposable-cluster URL is required.');
  }
}

function code(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? (error as {code?: unknown}).code : undefined;
}
function timeoutLike(error: unknown): boolean {
  return error instanceof Error && /timeout|timed out|connection terminated/i.test(error.message);
}
function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Deadline exceeded; outcome unknown.')), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); });
  });
}

// This marker is an operational contract with the outer runner, not proof of isolation.
// The runner must own, stop, and verify termination of the entire disposable cluster.
test('real PostgreSQL aborted-transaction command tags at four adapter entrypoints', {timeout: 180000}, async () => {
  checkEnvironment();
  let db: Awaited<ReturnType<typeof postgresFixture>> | undefined;
  let pool: Pool | undefined;
  let uncertain = false;
  let stage = 'fixture creation';
  let database = '';
  let login = '';
  let asynchronousErrors = 0;
  const failures: string[] = [];
  const expect = (condition: boolean, label: string) => { if (!condition) failures.push(label); };
  try {
    traceProgress('fixture-start');
    db = await postgresFixture({timeoutMs: 10000});
    traceProgress('fixture-done');
    const runtime = new URL(db.runtimeUrl);
    database = runtime.pathname.slice(1);
    login = decodeURIComponent(runtime.username);
    if (!/^pm_workspace_test_[a-f0-9]{12}$/.test(database) || !/^pm_test_[a-f0-9]{12}$/.test(login)) {
      uncertain = true;
      throw new Error('Invalid generated resource names.');
    }
    stage = 'fixture seed';
    traceProgress('seed-start');
    await db.admin.query('grant pm_workspace_writer to ' + login);
    await db.admin.query("insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,'synthetic initial')", [scope]);
    const start = materializeCurrent(fixture());
    start.access = {
      workspaceRoles: [{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
      teamMemberships: [{id:'tm-alice',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}],
      projectTeams: [], cutover: {mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}
    };
    const empty = {...structuredClone(start),members:[],tasks:[],links:[],updates:[],activity:[],projects:[],current:[],access:undefined};
    await db.admin.query('begin');
    await writePmState(db.admin, scope, empty, start);
    await db.admin.query('commit');
    traceProgress('seed-done');

    pool = new Pool({connectionString: db.runtimeUrl, ssl:false, max:1,
      connectionTimeoutMillis:10000, query_timeout:12000, statement_timeout:10000,
      idle_in_transaction_session_timeout:15000, application_name:'command-tag-diagnostic'});
    pool.on('error', () => { asynchronousErrors++; });
    pool.on('connect', client => { client.on('error', () => { asynchronousErrors++; }); });
    const ownedPool = pool;
    const admin = db.admin;
    async function snapshot(): Promise<string> {
      const result: Record<string, unknown> = {};
      const storage = await admin.query('select source_fingerprint from pm_workspace.pm_storage where scope=$1', [scope]);
      result.storage = storage.rows;
      for (const table of tables) {
        const rows = await admin.query(
          `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as rows from pm_workspace.${table} t where scope=$1`, [scope]);
        result[table] = rows.rows[0].rows;
      }
      return JSON.stringify(result);
    }
    async function fingerprint(): Promise<string> {
      const row = await admin.query("select name as source_fingerprint from pm_workspace.pm_members where scope=$1 and id='pm'", [scope]);
      return String(row.rows[0]?.source_fingerprint);
    }
    async function poison(client: PoolClient): Promise<boolean> {
      try { await client.query('select 1/0'); return false; }
      catch (error) { if (timeoutLike(error)) { uncertain = true; throw error; } return code(error) === '22012'; }
    }

    stage = 'PostgreSQL negative control';
    traceProgress('negative-start');
    const negativeBefore = await snapshot();
    await admin.query('begin');
    await admin.query("update pm_workspace.pm_members set name='synthetic rolled back' where scope=$1 and id='pm'", [scope]);
    let division = false;
    try { await admin.query('select 1/0'); }
    catch (error) { if (timeoutLike(error)) { uncertain = true; throw error; } division = code(error) === '22012'; }
    const commit = await admin.query('commit');
    expect(division, 'negative control did not observe division-by-zero');
    expect(commit.command === 'ROLLBACK', 'negative control COMMIT tag was not ROLLBACK');
    expect(await snapshot() === negativeBefore, 'negative control changed durable state');

    traceProgress('negative-done');
    let checked: PoolClient | undefined;
    // Only capture the actual client. Do not change query or release behavior.
    const wrapper = {connect: async () => { checked = await ownedPool.connect(); return checked; }} as unknown as Pool;
    const bau = new PostgresBauStore(wrapper, scope);
    const kpi = new PostgresKpiPeriodStore(wrapper, scope);
    type Name = 'read' | 'readHistory' | 'transact' | 'transaction';
    async function invoke(name: Name, callback: () => Promise<string>): Promise<string> {
      if (name === 'read') return bau.read(async () => callback());
      if (name === 'readHistory') return bau.readHistory('synthetic-missing', {limit:10,offset:0}, async () => callback());
      if (name === 'transact') return bau.transact(async () => callback());
      return kpi.transaction(scope, async () => callback());
    }
    const names: Name[] = ['read','readHistory','transact','transaction'];
    for (const name of names) {
      stage = name + ' successful control';
      traceProgress(name + '-success-start');
      const writable = name === 'transact' || name === 'transaction';
      const before = await snapshot();
      const oldFingerprint = await fingerprint();
      const nextFingerprint = 'synthetic success ' + name;
      checked = undefined;
      let entered = false;
      const value = await invoke(name, async () => {
        entered = true;
        if (!checked) throw new Error('Missing checked-out client.');
        if (writable) await checked.query("update pm_workspace.pm_members set name=$2 where scope=$1 and id='pm'", [scope,nextFingerprint]);
        else await checked.query('select 1');
        return 'success';
      });
      expect(entered && value === 'success', name + ' successful control failed');
      const after = await snapshot();
      if (writable) {
        expect(await fingerprint() === nextFingerprint, name + ' successful control did not commit');
        // Restore the marker independently, then compare every observed table.
        await admin.query("update pm_workspace.pm_members set name=$2 where scope=$1 and id='pm'", [scope,oldFingerprint]);
        expect(await snapshot() === before, name + ' successful control changed other state');
      } else expect(after === before, name + ' successful read changed state');

      traceProgress(name + '-success-done');
      stage = name + ' aborted control';
      traceProgress(name + '-abort-start');
      const baseline = await snapshot();
      checked = undefined;
      let callbackEntered = false;
      let sawDivision = false;
      let rejected = false;
      let failedClient: PoolClient | undefined;
      try {
        await invoke(name, async () => {
          callbackEntered = true;
          if (!checked) throw new Error('Missing checked-out client.');
          failedClient = checked;
          if (writable) await checked.query("update pm_workspace.pm_members set name='synthetic must roll back' where scope=$1 and id='pm'", [scope]);
          sawDivision = await poison(checked);
          return 'otherwise successful';
        });
      } catch (error) {
        if (timeoutLike(error)) { uncertain = true; throw error; }
        rejected = true;
      }
      expect(callbackEntered && sawDivision && !!failedClient, name + ' did not perform the intended SQL error');
      expect(rejected, name + ' returned success after an aborted transaction');
      expect(await snapshot() === baseline, name + ' aborted transaction changed state, receipts, or audit');
      const fresh = await ownedPool.connect();
      try {
        expect(fresh !== failedClient, name + ' reacquired the failed client object');
        const response = await fresh.query('select 1 as value');
        expect(response.rows[0]?.value === 1, name + ' fresh client did not work');
      } finally { fresh.release(); }
      traceProgress(name + '-abort-done');
    }
    expect(asynchronousErrors === 0, 'unexpected pool or client error');
  } catch (error) {
    // Any unexpected driver failure may leave an operation running on the server.
    const errorCode = code(error);
    traceProgress('caught-' + (typeof errorCode === 'string' && /^(22012|23503|23505|25P02|42501|42703|42P01)$/.test(errorCode) ? errorCode : 'other'));
    uncertain = true;
    failures.push(stage + ' failed; details suppressed');
    if (!db && error instanceof Error) {
      const foundDb = error.message.match(/\bdatabase (pm_workspace_test_[a-f0-9]{12})\b/i)?.[1];
      const foundLogin = error.message.match(/\blogin (pm_test_[a-f0-9]{12})\b/i)?.[1];
      if (foundDb) database = foundDb;
      if (foundLogin) login = foundLogin;
    }
  } finally {
    traceProgress('cleanup-start');
    if (pool) {
      try { await bounded(pool.end(), 15000); traceProgress('pool-closed'); }
      catch { uncertain = true; failures.push('Pool cleanup failed or timed out; outcome unknown'); }
    }
    if (db && !uncertain) {
      try { await bounded(db.close(), 55000); traceProgress('fixture-closed'); }
      catch { uncertain = true; failures.push('Fixture cleanup failed or timed out; outcome unknown'); }
    }
    if (uncertain) {
      const names = [database, login].filter(Boolean).join(', ');
      failures.push('Do not assume server termination or COMMIT outcome; runner must reconcile and stop the whole cluster' + (names ? ': ' + names : ''));
    }
  }
  traceProgress('cleanup-done');
  if (failures.length) throw new Error(failures.join('; '));
});
