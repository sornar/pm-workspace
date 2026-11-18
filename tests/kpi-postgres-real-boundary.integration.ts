import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool, type PoolClient} from 'pg';
import {PostgresKpiStore} from '../server/kpi-store.ts';
import {KpiService} from '../server/kpi-protocol.ts';
import {postgresFixture} from './support/postgres-fixture.ts';
import {hasKpiDiagnostic} from './support/kpi-postgres-diagnostics.ts';

test('synthetic PostgreSQL constraint failure remains uncertain', {timeout: 300_000}, async () => {
  assert.equal(
    process.env.PM_TEST_OWNED_DISPOSABLE_CLUSTER,
    'fixture-cleanup-runner-v1',
  );
  assert.equal(
    Object.keys(process.env).filter(key => /^PG/i.test(key)).length,
    0,
    'PG-prefixed environment variables are not allowed',
  );

  const rawUrl = process.env.PM_TEST_DATABASE_URL;
  assert.ok(rawUrl, 'PM_TEST_DATABASE_URL is required');
  const url = new URL(rawUrl);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.ok(
    ['127.0.0.1', '[::1]'].includes(url.hostname),
    'fixture URL must use an accepted loopback hostname',
  );
  assert.match(url.pathname, /^\/pm_workspace_test[a-z0-9_]*$/);
  assert.ok(url.port && url.username && url.password, 'fixture credentials and explicit port required');
  // Reject connection-string overrides rather than trying to interpret them.
  assert.equal(url.search, '', 'fixture URL must not contain query parameters');
  assert.equal(url.hash, '', 'fixture URL must not contain a fragment');

  const runnerWarning =
    'Unresolved work: the outer runner must stop and verify the entire owned cluster.';
  let unresolved = false;

  async function bounded<T>(label: string, work: Promise<T>, ms = 15_000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            unresolved = true;
            reject(new Error(`${label} timed out. ${runnerWarning}`));
          }, ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function captureRejection(work: Promise<unknown>): Promise<unknown> {
    try {
      await work;
    } catch (error) {
      return error;
    }
    throw new Error('Expected a rejected operation');
  }

  let fixture: Awaited<ReturnType<typeof postgresFixture>> | undefined;
  let pool: Pool | undefined;
  const asynchronousErrors: unknown[] = [];
  const cleanupErrors: unknown[] = [];
  let primaryError: unknown;
  let failed = false;

  try {
    fixture = await bounded(
      'fixture creation',
      postgresFixture({timeoutMs: 10_000}),
      100_000,
    );
    fixture.admin.on('error', error => asynchronousErrors.push(error));
    fixture.pool.on('error', error => asynchronousErrors.push(error));

    pool = new Pool({
      connectionString: fixture.runtimeUrl,
      ssl: false,
      max: 1,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 10_000,
      idle_in_transaction_session_timeout: 15_000,
      query_timeout: 12_000,
    });
    pool.on('error', error => asynchronousErrors.push(error));
    pool.on('connect', client => client.on('error', error => asynchronousErrors.push(error)));

    const acquired: PoolClient[] = [];
    const removed = new Set<PoolClient>();
    pool.on('acquire', client => acquired.push(client));
    pool.on('remove', client => removed.add(client));

    const store = new PostgresKpiStore(
      'postgresql://unused:unused@fixture.supabase.co/postgres',
      'test-scope',
      pool,
    );
    const service = new KpiService(store);
    const actor = {id: 'admin', name: 'Synthetic Admin', role: 'PM', admin: true};
    const row = {
      id: 51001,
      name: 'Synthetic KPI',
      owner: 'Synthetic',
      team: 'MASTER&ORDER ALLOCATION',
      team_id: 'MASTER_ORDER_ALLOCATION',
      workstream_id: null,
      target: 100,
      actual: 0,
      unit: '%',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      rating_grade: 3,
      sort_order: 0,
      smart: {},
      rating_criteria: {},
    };

    await bounded(
      'install synthetic constraint',
      fixture.admin.query(`
        ALTER TABLE public.kpis
        ADD CONSTRAINT synthetic_test_reject_kpi_id
        CHECK (id <> 51002) NOT VALID
      `),
    );

    async function snapshot() {
      const tables = [
        'public.kpis',
        'pm_workspace.kpi_documents',
        'pm_workspace.kpi_receipts',
        'pm_workspace.kpi_audit',
      ] as const;
      const result: Record<string, unknown[]> = {};
      for (const table of tables) {
        // Table names are fixed literals, never input.
        const query = await bounded(
          `snapshot ${table}`,
          fixture!.admin.query(
            `SELECT to_jsonb(t) AS row FROM ${table} AS t ORDER BY to_jsonb(t)::text`,
          ),
        );
        result[table] = query.rows.map(item => item.row);
      }
      return result;
    }

    const valid = {
      requestId: 'synthetic-save-0001',
      command: {type: 'save' as const, rows: [row], expected: {51001: null}},
    };
    const saved = await bounded('valid save', service.execute(actor, valid));
    assert.equal((await bounded('valid outcome', service.outcome(actor, valid.requestId))).status, 'completed');
    const afterSave = await snapshot();
    assert.ok(
      afterSave['public.kpis'].some(item =>
        typeof item === 'object' && item !== null &&
        (item as {id?: unknown}).id === 51001,
      ),
      'valid synthetic row must be present',
    );
    assert.equal(afterSave['pm_workspace.kpi_receipts'].length, 1);
    assert.equal(afterSave['pm_workspace.kpi_audit'].length, 1);
    assert.deepEqual(await bounded('valid replay', service.execute(actor, valid)), saved);
    assert.deepEqual(await snapshot(), afterSave, 'valid replay changed rows');

    const invalid = {
      requestId: 'synthetic-invalid-team-0001',
      command: {
        type: 'save' as const,
        rows: [{
          ...row,
          id: 51004,
          name: 'Synthetic invalid team',
          team: 'FICTIONAL INVALID TEAM',
          team_id: 'FICTIONAL_INVALID_TEAM',
        }],
        expected: {51004: null},
      },
    };
    const invalidResult = await bounded(
      'invalid save',
      captureRejection(service.execute(actor, invalid)),
    );
    assert.equal((invalidResult as {code?: unknown}).code, 'VALIDATION');
    const invalidStatus = await bounded(
      'invalid outcome',
      service.outcome(actor, invalid.requestId),
    );
    assert.equal(invalidStatus.status, 'rejected');
    if (invalidStatus.status !== 'rejected') throw new Error('Expected a rejected outcome');
    assert.equal(invalidStatus.error.code, 'VALIDATION');
    const afterInvalid = await snapshot();
    assert.equal(afterInvalid['pm_workspace.kpi_receipts'].length, afterSave['pm_workspace.kpi_receipts'].length + 1);
    for (const table of ['public.kpis', 'pm_workspace.kpi_documents', 'pm_workspace.kpi_audit']) {
      assert.deepEqual(afterInvalid[table], afterSave[table], `validation changed ${table}`);
    }

    const invalidReplay = await bounded(
      'invalid replay',
      captureRejection(service.execute(actor, invalid)),
    );
    assert.equal((invalidReplay as {code?: unknown}).code, 'VALIDATION');
    const replayStatus = await bounded(
      'invalid replay outcome',
      service.outcome(actor, invalid.requestId),
    );
    assert.deepEqual(replayStatus, invalidStatus);
    assert.deepEqual(await snapshot(), afterInvalid, 'validation replay changed rows');

    const uncertain = {
      requestId: 'synthetic-constraint-failure-0001',
      command: {
        type: 'save' as const,
        rows: [
          {...row, id: 51003, name: 'Synthetic preceding row'},
          {...row, id: 51002, name: 'Synthetic constraint row'},
        ],
        expected: {51003: null, 51002: null},
      },
    };

    const beforeFailure = await snapshot();
    assert.ok(
      !JSON.stringify(beforeFailure['pm_workspace.kpi_receipts'])
        .includes(uncertain.requestId),
      'failure request must not already have a receipt',
    );

    const acquisitionStart = acquired.length;
    let thrown: unknown;
    let didThrow = false;
    try {
      await bounded('synthetic constraint save', service.execute(actor, uncertain));
    } catch (error) {
      didThrow = true;
      thrown = error;
    }
    assert.ok(didThrow, 'constraint command must throw');
    assert.ok(
      typeof thrown === 'object' && thrown !== null &&
      (thrown as {outcome?: unknown}).outcome === 'uncertain',
      'constraint failure must be uncertain',
    );
    assert.ok(
      hasKpiDiagnostic(thrown, {code: '23514', constraint: 'synthetic_test_reject_kpi_id'}),
      'nested diagnostics must contain the intended PostgreSQL CHECK violation',
    );

    const failureClients = acquired.slice(acquisitionStart);
    assert.ok(failureClients.length > 0, 'failure must check out a real client');
    const failedClient = failureClients[0];

    async function waitForRemoval(client: PoolClient): Promise<void> {
      if (removed.has(client)) return;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pool!.off('remove', onRemove);
          unresolved = true;
          reject(new Error('failed client was not removed within 10 seconds'));
        }, 10_000);
        function onRemove(candidate: PoolClient) {
          if (candidate !== client) return;
          clearTimeout(timer);
          pool!.off('remove', onRemove);
          resolve();
        }
        pool!.on('remove', onRemove);
        if (removed.has(client)) onRemove(client);
      });
    }
    await waitForRemoval(failedClient);

    assert.deepEqual(await snapshot(), beforeFailure, 'failed transaction changed rows');
    const failureStatus = await bounded(
      'uncertain outcome lookup',
      service.outcome(actor, uncertain.requestId),
    );
    assert.deepEqual(failureStatus, {status: 'unfinished', requestId: uncertain.requestId});
    assert.deepEqual(await snapshot(), beforeFailure, 'outcome lookup changed rows');

    const fresh = await bounded('fresh client checkout', pool.connect());
    try {
      assert.notEqual(fresh, failedClient, 'discarded client must not be reused');
      const result = await bounded('fresh client query', fresh.query('SELECT 1 AS value'));
      assert.equal(result.rows[0]?.value, 1);
    } finally {
      if (!unresolved) {
        try {
          fresh.release();
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
    }
  } catch (error) {
    failed = true;
    primaryError = error;
  } finally {
    if (!unresolved) {
      let poolClosed = !pool;
      if (pool) {
        try {
          await bounded('runtime pool cleanup', pool.end());
          poolClosed = true;
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      if (!poolClosed) unresolved = true;
      if (!unresolved && poolClosed && fixture) {
        try {
          await bounded('fixture cleanup', fixture.close(), 20_000);
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
    }
  }

  const errors = [
    ...(failed ? [primaryError] : []),
    ...asynchronousErrors,
    ...cleanupErrors,
    ...(unresolved ? [new Error(runnerWarning)] : []),
  ];
  if (errors.length) {
    throw new AggregateError(errors, 'synthetic PostgreSQL diagnostic failed');
  }
});
