import test from 'node:test';
import assert from 'node:assert/strict';
import {PostgresKpiStore} from '../server/kpi-store.ts';
import {digest, KpiService} from '../server/kpi-protocol.ts';
import {postgresFixture} from './support/postgres-fixture.ts';
import {hasKpiDiagnostic, snapshotKpiLedger} from './support/kpi-postgres-diagnostics.ts';

const admin = {id: 'admin', name: 'Synthetic Admin', role: 'PM', admin: true};
const member = {id: 'alice', name: 'Synthetic Member', role: 'MEMBER', admin: false};
const row = {id: 51001, name: 'Synthetic PostgreSQL receipt', owner: 'Synthetic', team: 'MASTER&ORDER ALLOCATION', team_id: 'MASTER_ORDER_ALLOCATION', workstream_id: null, target: 100, actual: 0, unit: '%', start_date: '2026-01-01', end_date: '2026-12-31', rating_grade: 3, sort_order: 0, smart: {}, rating_criteria: {}};

test('real isolated PostgreSQL rolls back partial work and serializes a terminal rejection', async () => {
  const fixture = await postgresFixture();
  try {
    // Preserve production URL validation while injecting only the disposable pool.
    const store = new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres', 'test-scope', fixture.pool);
    const service = new KpiService(store);
    const [saved] = await service.execute(admin, {requestId: 'pg-terminal-create-01', command: {type: 'save', rows: [row], expected: {51001: null}}});
    const partial = {requestId: 'pg-terminal-partial-01', command: {type: 'delete', ids: [51001, 51002], expected: {51001: saved.revision, 51002: null}}};
    await assert.rejects(service.execute(admin, partial), (error: unknown) => (error as {code?: string}).code === 'NOT_FOUND');
    const failed = await service.outcome(admin, partial.requestId);
    assert.equal(failed.status, 'rejected');
    assert.equal(failed.commandHash, digest(partial.command));
    assert.equal((await store.list(10, 0)).some(item => item.id === row.id), true);
    assert.equal((await service.read('archives')).length, 0);
    assert.equal((await service.read('audit')).filter(event => event.action === 'DELETE').length, 0);

    await service.execute(admin, {requestId: 'pg-terminal-delete-01', command: {type: 'delete', ids: [51001], expected: {51001: saved.revision}}});
    const envelope = {requestId: 'pg-terminal-restore-01', command: {type: 'restore', id: 51001}};
    const holder = await fixture.pool.connect();
    try {
      await holder.query('begin');
      await holder.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
      const first = service.execute(member, envelope);
      void first.catch(() => {});
      const until = Date.now() + 5000;
      let waiting = false;
      while (Date.now() < until) {
        await fixture.admin.query('select pg_stat_clear_snapshot()');
        waiting = (await fixture.admin.query("select 1 from pg_stat_activity where application_name='pm-kpi-integration' and wait_event_type='Lock'")).rowCount! > 0;
        if (waiting) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(waiting, true);
      const second = service.execute({...member, admin: true}, envelope);
      void second.catch(() => {});
      await holder.query('commit');
      const results = await Promise.allSettled([first, second]);
      assert.equal(results.every(result => result.status === 'rejected' && (result.reason as {code?: string}).code === 'FORBIDDEN'), true);
    } finally {
      await holder.query('rollback').catch(() => {});
      holder.release();
    }
    const outcome = await service.outcome(member, envelope.requestId);
    assert.equal(outcome.status, 'rejected');
    assert.equal(outcome.commandHash, digest(envelope.command));
    assert.equal((await store.list(10, 0)).some(item => item.id === row.id), false);
    assert.equal((await service.read('audit')).filter(event => event.action === 'RESTORE').length, 0);

    // Reverse the arrival order: the permitted attempt holds the first place in
    // the advisory lock queue, so both calls must observe the one success.
    const reverse = {requestId: 'pg-reverse-restore-01', command: {type: 'restore', id: 51001}};
    const reverseHolder = await fixture.pool.connect();
    try {
      await reverseHolder.query('begin');
      await reverseHolder.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
      const first = service.execute({...member, admin: true}, reverse);
      void first.catch(() => {});
      const until = Date.now() + 5000;
      let waiting = false;
      while (Date.now() < until) {
        await fixture.admin.query('select pg_stat_clear_snapshot()');
        waiting = (await fixture.admin.query("select 1 from pg_stat_activity where application_name='pm-kpi-integration' and wait_event_type='Lock'")).rowCount! > 0;
        if (waiting) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(waiting, true);
      const second = service.execute(member, reverse);
      void second.catch(() => {});
      await reverseHolder.query('commit');
      const results = await Promise.all([first, second]);
      assert.deepEqual(results[0], results[1]);
    } finally {
      await reverseHolder.query('rollback').catch(() => {});
      reverseHolder.release();
    }
    assert.equal((await service.outcome(member, reverse.requestId)).status, 'completed');
    assert.equal((await store.list(10, 0)).some(item => item.id === row.id), true);
    assert.equal((await service.read('audit')).filter(event => event.action === 'RESTORE').length, 1);
    await fixture.admin.query('insert into pm_workspace.kpi_receipts(id,body) values($1,$2::jsonb)', ['alice:pg-corrupt-0001', 'null']);
    const beforeCorruptRead = await snapshotKpiLedger(fixture.admin);
    await assert.rejects(service.outcome(member, 'pg-corrupt-0001'), (error: unknown) => {
      assert.equal((error as {outcome?: unknown}).outcome, 'uncertain');
      assert.equal(hasKpiDiagnostic(error, {code: 'RECEIPT_CORRUPT', name: 'DomainError'}), true);
      return true;
    });
    assert.deepEqual(await snapshotKpiLedger(fixture.admin), beforeCorruptRead);
    assert.equal((await fixture.admin.query("select body='null'::jsonb as is_json_null from pm_workspace.kpi_receipts where id=$1", ['alice:pg-corrupt-0001'])).rows[0]?.is_json_null, true);
  } finally {
    await fixture.close();
  }
});
