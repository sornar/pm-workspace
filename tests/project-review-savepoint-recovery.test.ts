import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {postgresSavepoint} from '../server/period-savepoints.ts';
import {PostgresProjectReviewReadRepository} from '../server/read-models/postgres-project-review.ts';
import type {ActorScope} from '../src/domain/access.ts';
import type {ProjectReviewPage,ProjectReviewQuery} from '../src/domain/project-review.ts';

// Run with: node --experimental-strip-types --test tests/project-review-savepoint-recovery.test.ts
// The repository stub models its optional-source catch; it does not test authorization.
const optionalSql = 'select synthetic_optional_source';
const scope: ActorScope = {memberId:'synthetic-member',workspaceRole:'WORKSPACE_ADMIN',teamRoles:new Map(),visibleTeamIds:new Set(),capabilities:new Set()};
const query: ProjectReviewQuery = {projectId:'synthetic-project',weekStart:'2026-09-14'};
const now = new Date('2026-09-14T12:00:00.000Z');
const ready = {source: 'ready'};
const degraded = {source: 'unavailable'};

type Failure = 'setup' | 'work' | 'rollbackTo' | 'release';
type Plan = {failures?: Failure[]; commitTag?: 'COMMIT' | 'ROLLBACK'};

class SyntheticClient extends EventEmitter {
  plan: Plan;
  calls: string[] = [];
  releases: unknown[] = [];
  errors: Record<Failure, Error> = {
    setup: new Error('synthetic setup failure'),
    work: new Error('synthetic optional SQL failure'),
    rollbackTo: new Error('synthetic rollback-to failure'),
    release: new Error('synthetic release failure')
  };
  aborted = false;
  savepoint: string | undefined;
  returned = false;
  onReturn: (client: SyntheticClient, discard: boolean) => void;

  constructor(plan: Plan, onReturn: (client: SyntheticClient, discard: boolean) => void) {
    super();
    this.plan = plan;
    this.onReturn = onReturn;
  }

  async query(text: string, _params?: unknown[]) {
    const sql = text.trim().toLowerCase().replace(/\s+/g, ' ');
    this.calls.push(sql);
    const result = (command: string, rows: unknown[] = [], rowCount = 0) => ({command, rows, rowCount});
    const fail = (kind: Failure) => {
      if (this.plan.failures?.includes(kind)) {
        this.aborted = true;
        throw this.errors[kind];
      }
    };
    if (sql.startsWith('begin')) return result('BEGIN');
    if (sql.includes('pm_workspace.pm_storage')) {
      if (this.aborted) throw new Error('synthetic transaction is aborted');
      return result('SELECT', [{ready: 1}], 1);
    }
    const setup = /^savepoint ([a-z_][a-z_0-9]*)$/.exec(sql);
    if (setup) {
      fail('setup');
      if (this.aborted) throw new Error('synthetic transaction is aborted');
      this.savepoint = setup[1];
      return result('SAVEPOINT');
    }
    if (sql === optionalSql) {
      if (this.aborted) throw new Error('synthetic transaction is aborted');
      fail('work');
      return result('SELECT', [{projection: {}}], 1);
    }
    const rollbackTo = /^rollback to(?: savepoint)? ([a-z_][a-z_0-9]*)$/.exec(sql);
    if (rollbackTo) {
      fail('rollbackTo');
      if (rollbackTo[1] !== this.savepoint) throw new Error('synthetic missing savepoint');
      this.aborted = false;
      return result('ROLLBACK');
    }
    const release = /^release(?: savepoint)? ([a-z_][a-z_0-9]*)$/.exec(sql);
    if (release) {
      fail('release');
      if (this.aborted) throw new Error('synthetic transaction is aborted');
      if (release[1] !== this.savepoint) throw new Error('synthetic missing savepoint');
      this.savepoint = undefined;
      return result('RELEASE');
    }
    if (sql === 'commit') {
      const tag = this.aborted ? 'ROLLBACK' : (this.plan.commitTag ?? 'COMMIT');
      this.aborted = false;
      this.savepoint = undefined;
      return result(tag);
    }
    if (sql === 'rollback') {
      this.aborted = false;
      this.savepoint = undefined;
      return result('ROLLBACK');
    }
    throw new Error('unexpected synthetic SQL: ' + sql);
  }

  release(error?: unknown) {
    if (this.returned) throw new Error('synthetic client released twice');
    this.returned = true;
    this.releases.push(error);
    this.onReturn(this, Boolean(error));
  }
}

class SyntheticPool {
  plans: Plan[];
  clients: SyntheticClient[] = [];
  borrowed: SyntheticClient[] = [];
  idle: SyntheticClient[] = [];
  constructor(plans: Plan[]) { this.plans = [...plans]; }
  async connect() {
    let client = this.idle.pop();
    if (!client) {
      const plan = this.plans.shift();
      if (!plan) throw new Error('no synthetic client plan');
      client = new SyntheticClient(plan, (returned, discard) => {
        if (!discard) this.idle.push(returned);
      });
      this.clients.push(client);
    }
    client.returned = false;
    this.borrowed.push(client);
    return client;
  }
}

function storeFor(pool: SyntheticPool): PostgresStateStore {
  return Object.assign(Object.create(PostgresStateStore.prototype), {
    pool, scope: 'synthetic-workspace'
  }) as PostgresStateStore;
}

async function withRepositoryStub<T>(work: (caught: unknown[]) => Promise<T>): Promise<T> {
  const prototype = PostgresProjectReviewReadRepository.prototype;
  const original = prototype.queryProjectReview;
  const caught: unknown[] = [];
  prototype.queryProjectReview = async function () {
    const db=(this as unknown as {db:{optionalQuery:(sql:string,params:unknown[])=>Promise<unknown>}}).db;
    try {
      await db.optionalQuery(optionalSql, ['synthetic-input']);
      return ready as unknown as ProjectReviewPage;
    } catch (error) {
      caught.push(error);
      return degraded as unknown as ProjectReviewPage;
    }
  };
  try { return await work(caught); }
  finally { prototype.queryProjectReview = original; }
}

const read = (store: PostgresStateStore) => store.projectReviewPage(scope, query, now, {});
const isSetup = (sql: string) => /^savepoint /.test(sql);
const isRollbackTo = (sql: string) => /^rollback to /.test(sql);
const isRelease = (sql: string) => /^release /.test(sql);

// Follow diagnostic containers without requiring a particular wrapper class.
function containsError(root: unknown, target: unknown): boolean {
  const seen = new Set<unknown>();
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (value === target) return true;
    if (!value || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
    seen.add(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor=Object.getOwnPropertyDescriptor(value,key);
      if(descriptor && 'value' in descriptor)pending.push(descriptor.value);
    }
  }
  return false;
}

async function rejected(operation: Promise<unknown>): Promise<unknown> {
  let failed = false;
  let error: unknown;
  try { await operation; } catch (caught) { failed = true; error = caught; }
  assert.equal(failed, true, 'the outer page operation must reject');
  return error;
}

function assertDiscarded(client: SyntheticClient) {
  assert.equal(client.releases.length, 1);
  assert.ok(client.releases[0], 'failed client must be released for destruction');
}

test('project-review savepoint transaction controls', async t => {
  await t.test('invalid savepoint names issue no query', () => {
    const calls: string[] = [];
    for (const name of ['', 'WR1_FTE', 'wr1_fte; select 1']) {
      assert.throws(() => postgresSavepoint(async sql => { calls.push(sql); }, undefined, name as 'wr1_fte'), /Invalid savepoint name/);
    }
    assert.deepEqual(calls, []);
  });

  await t.test('Period default savepoint name is preserved', async () => {
    const calls: string[] = [];
    const savepoint = postgresSavepoint(async sql => { calls.push(sql); });
    const workError = new Error('work');
    assert.deepEqual(await savepoint(async () => 1), {ok: true, value: 1});
    const result = await savepoint(async () => { throw workError; });
    assert.deepEqual(result, {ok: false, error: workError});
    assert.deepEqual(calls, ['savepoint period_command_work', 'release savepoint period_command_work', 'savepoint period_command_work', 'rollback to savepoint period_command_work', 'release savepoint period_command_work']);
  });

  await t.test('successful optional SQL commits', async () => {
    await withRepositoryStub(async caught => {
      const pool = new SyntheticPool([{}]);
      assert.strictEqual(await read(storeFor(pool)), ready);
      const client = pool.clients[0];
      assert.deepEqual(caught, []);
      assert.deepEqual(client.calls, ['begin isolation level repeatable read read only', 'select 1 from pm_workspace.pm_storage where scope=$1', 'savepoint wr1_fte', optionalSql, 'release savepoint wr1_fte', 'commit']);
      assert.equal(client.calls.filter(isSetup).length, 1);
      assert.equal(client.calls.filter(isRollbackTo).length, 0);
      assert.equal(client.calls.filter(isRelease).length, 1);
      assert.ok(client.calls.indexOf(optionalSql) < client.calls.findIndex(isRelease));
      assert.equal(client.calls.at(-1), 'commit');
      assert.deepEqual(client.releases, [undefined]);
    });
  });

  await t.test('ordinary optional SQL failure is recovered and degraded', async () => {
    await withRepositoryStub(async caught => {
      const pool = new SyntheticPool([{failures: ['work']}]);
      assert.strictEqual(await read(storeFor(pool)), degraded);
      const client = pool.clients[0];
      assert.deepEqual(caught, [client.errors.work]);
      assert.deepEqual(client.calls, ['begin isolation level repeatable read read only', 'select 1 from pm_workspace.pm_storage where scope=$1', 'savepoint wr1_fte', optionalSql, 'rollback to savepoint wr1_fte', 'release savepoint wr1_fte', 'commit']);
      const work = client.calls.indexOf(optionalSql);
      const rollback = client.calls.findIndex(isRollbackTo);
      const release = client.calls.findIndex(isRelease);
      assert.ok(work >= 0 && work < rollback && rollback < release);
      assert.equal(client.calls.at(-1), 'commit');
      assert.deepEqual(client.releases, [undefined]);
    });
  });

  const cases: Array<{name: string; failures: Failure[]; both?: Failure[]}> = [
    {name: 'caught savepoint setup failure', failures: ['setup']},
    {name: 'caught rollback-to failure after failed optional SQL', failures: ['work', 'rollbackTo'], both: ['work', 'rollbackTo']},
    {name: 'caught release failure after successful optional SQL', failures: ['release']},
    {name: 'caught release failure after failed optional SQL', failures: ['work', 'release'], both: ['work', 'release']}
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      await withRepositoryStub(async caught => {
        const pool = new SyntheticPool([{failures: scenario.failures}]);
        const error = await rejected(read(storeFor(pool)));
        const client = pool.clients[0];
        assert.equal(caught.length, 1, 'repository must catch the optional-source error');
        assert.ok(client.calls.some(isSetup));
        if (scenario.failures.includes('setup')) {
          assert.ok(!client.calls.includes(optionalSql));
        } else {
          assert.ok(client.calls.includes(optionalSql));
        }
        if (scenario.failures.includes('rollbackTo')) assert.ok(client.calls.some(isRollbackTo));
        if (scenario.failures.includes('release')) assert.ok(client.calls.some(isRelease));
        assert.ok(!client.calls.includes('commit'), 'poisoned transaction must not attempt COMMIT');
        assert.ok(client.calls.includes('rollback'));
        assertDiscarded(client);
        for (const kind of scenario.failures) {
          assert.ok(containsError(error, client.errors[kind]), `outer rejection must retain ${kind} error`);
        }
      });
    });
  }

  await t.test('ROLLBACK command tag cannot produce a successful page', async () => {
    await withRepositoryStub(async caught => {
      const pool = new SyntheticPool([{commitTag: 'ROLLBACK'}]);
      const error = await rejected(read(storeFor(pool)));
      assert.equal((error as {outcome?: string}).outcome, 'rejected');
      const client = pool.clients[0];
      assert.deepEqual(caught, []);
      assert.ok(client.calls.includes('commit'));
      assertDiscarded(client);
    });
  });

  await t.test('a client with a caught savepoint failure is not reused', async () => {
    await withRepositoryStub(async () => {
      const pool = new SyntheticPool([{failures: ['setup']}, {}]);
      const store = storeFor(pool);
      await rejected(read(store));
      const failedClient = pool.borrowed[0];
      assertDiscarded(failedClient);
      assert.strictEqual(await read(store), ready);
      assert.equal(pool.borrowed.length, 2);
      assert.notStrictEqual(pool.borrowed[1], failedClient);
      assert.equal(pool.borrowed[1].calls.at(-1), 'commit');
    });
  });
});
