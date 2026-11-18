import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {digest, type KpiTransaction} from '../server/kpi-protocol.ts';
import {fixture} from './fixtures.ts';
import {httpHarness} from './http-harness.ts';

test('a demoted actor cannot read a prior KPI receipt, even for the same actor', async () => {
  class CountingKpiStore extends DemoKpiStore {
    transactions = 0;
    transaction<T>(work: (tx: KpiTransaction) => Promise<T>): Promise<T> {
      this.transactions++;
      return super.transaction(work);
    }
  }
  const state = fixture();
  state.tasks.forEach(task => { task.status = 'DONE'; });
  const kpis = new CountingKpiStore();
  const h = await httpHarness({state, kpis});
  try {
    await h.repo.transact(current => {
      const next = structuredClone(current), time = '2026-09-12T03:00:00.000Z';
      next.access = {
        workspaceRoles: ['alice', 'pm'].map(memberId => ({id: `wr_${memberId}`, memberId, role: 'WORKSPACE_ADMIN' as const, version: 1, createdAt: time, updatedAt: time})),
        teamMemberships: [{id: 'tm_alice', memberId: 'alice', teamId: 'MASTER_ORDER_ALLOCATION', role: 'TEAM_MEMBER', active: true, version: 1, createdAt: time, updatedAt: time, source: 'MANUAL'}],
        projectTeams: [], cutover: {mode: 'ENFORCED', version: 2, updatedAt: time, updatedBy: 'pm'}
      };
      return {state: next, result: null};
    });
    const alice = h.client(), pm = h.client(), anonymous = h.client();
    await alice.login('alice');
    await pm.login('pm');
    const common = {owner: 'Synthetic', workstream_id: null, unit: '%', target: 100, actual: 10, start_date: '2026-01-01', end_date: '2026-12-31', rating_grade: 3, sort_order: 0, smart: {}, rating_criteria: {}};
    const visible = {...common, id: 39000, name: 'Synthetic visible team marker', team: 'MASTER&ORDER ALLOCATION', team_id: 'MASTER_ORDER_ALLOCATION'};
    const hidden = {...common, id: 39001, name: 'Synthetic hidden team marker', team: 'DATA&REPORT', team_id: 'DATA_REPORT'};
    const payload = {requestId: 'scope-kpi-0001', command: {type: 'save', rows: [visible, hidden], expected: {39000: null, 39001: null}}};
    assert.equal((await alice.request('/api/kpi/commands', 'POST', payload)).status, 200);
    const own = await alice.request('/api/kpi/outcome?requestId=scope-kpi-0001');
    assert.equal(own.status, 200);
    assert.equal(own.data.status, 'completed');
    assert.equal(own.data.actorId, 'alice');
    assert.equal(own.data.workspaceId, h.cfg.workspaceId);
    assert.equal(own.data.result.find((row: {id: number}) => row.id === hidden.id).name, hidden.name);
    const other = await pm.request('/api/kpi/outcome?requestId=scope-kpi-0001');
    assert.equal(other.status, 200);
    assert.equal(other.data.status, 'unfinished');
    assert.equal(other.data.actorId, 'pm');
    assert.equal(other.data.workspaceId, h.cfg.workspaceId);
    assert.equal(JSON.stringify(other.data).includes(hidden.name), false);

    const conflictCommand = {type: 'save', rows: [{...visible, actual: 75}], expected: {39000: '0'.repeat(64)}};
    const conflict = await alice.request('/api/kpi/commands', 'POST', {requestId: 'scope-conflict-0001', command: conflictCommand});
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.error.code, 'KPI_CONFLICT');
    assert.equal(conflict.data.error.outcome, 'rejected');
    const conflictOutcome = await alice.request('/api/kpi/outcome?requestId=scope-conflict-0001');
    assert.equal(conflictOutcome.status, 200);
    assert.deepEqual(conflictOutcome.data, {status: 'rejected', requestId: 'scope-conflict-0001', commandHash: digest(conflictCommand), error: {code: 'KPI_CONFLICT', status: 409, conflictId: visible.id}, actorId: 'alice', workspaceId: h.cfg.workspaceId});
    assert.equal(JSON.stringify(conflictOutcome.data).includes(visible.name), false);
    const mismatch = await alice.request('/api/kpi/commands', 'POST', {requestId: 'scope-conflict-0001', command: {...conflictCommand, rows: [{...visible, actual: 80}]}});
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.data.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal((await alice.request('/api/kpi/outcome?requestId=scope-conflict-0001')).data.commandHash, digest(conflictCommand));

    await h.repo.transact(current => {
      const next = structuredClone(current);
      assert.ok(next.access);
      next.access.workspaceRoles = next.access.workspaceRoles.filter(role => role.memberId !== 'alice');
      return {state: next, result: null};
    });
    const rows = await alice.request('/api/kpi/records');
    assert.equal(rows.status, 200);
    assert.ok(rows.data.some((row: {id: number}) => row.id === visible.id));
    assert.equal(rows.data.some((row: {id: number}) => row.id === hidden.id), false);
    assert.equal((await alice.request('/api/kpi/commands', 'POST', payload)).status, 403);
    kpis.transactions = 0;
    const known = await alice.request('/api/kpi/outcome?requestId=scope-kpi-0001');
    const unknown = await alice.request('/api/kpi/outcome?requestId=scope-unknown-0001');
    assert.equal(known.status, 403);
    assert.equal(unknown.status, 403);
    assert.deepEqual(known.data, unknown.data);
    assert.equal(known.headers.get('cache-control'), 'no-store');
    assert.equal(JSON.stringify(known.data).includes(hidden.name), false);
    assert.equal(kpis.transactions, 0);
    const unauthenticated = await anonymous.request('/api/kpi/outcome?requestId=scope-kpi-0001');
    assert.equal(unauthenticated.status, 401);
    assert.equal(JSON.stringify(unauthenticated.data).includes(hidden.name), false);
    await h.repo.transact(current => {
      const next = structuredClone(current), member = next.members.find(item => item.id === 'alice');
      assert.ok(member);
      member.active = false;
      return {state: next, result: null};
    });
    const inactive = await alice.request('/api/kpi/outcome?requestId=scope-kpi-0001');
    assert.equal(inactive.status, 403);
    assert.equal(JSON.stringify(inactive.data).includes(hidden.name), false);
  } finally {
    await h.close();
  }
});

test('KPI receipt is withheld if an actor is demoted during the lookup and is readable after restoration', async () => {
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  class PausingKpiStore extends DemoKpiStore {
    pauseNext = false;
    async transaction<T>(work: (tx: KpiTransaction) => Promise<T>): Promise<T> {
      const result = await super.transaction(work);
      if (this.pauseNext) { this.pauseNext = false; entered(); await blocked; }
      return result;
    }
  }
  const state = fixture(), time = '2026-09-12T03:00:00.000Z';
  state.tasks.forEach(task => { task.status = 'DONE'; });
  state.access = {
    workspaceRoles: ['alice', 'pm'].map(memberId => ({id: `wr_${memberId}`, memberId, role: 'WORKSPACE_ADMIN' as const, version: 1, createdAt: time, updatedAt: time})),
    teamMemberships: [{id: 'tm_alice', memberId: 'alice', teamId: 'MASTER_ORDER_ALLOCATION', role: 'TEAM_MEMBER', active: true, version: 1, createdAt: time, updatedAt: time, source: 'MANUAL'}],
    projectTeams: [], cutover: {mode: 'ENFORCED', version: 2, updatedAt: time, updatedBy: 'pm'}
  };
  const kpis = new PausingKpiStore(), h = await httpHarness({state, kpis});
  try {
    const alice = h.client();
    await alice.login('alice');
    const row = {id: 39100, name: 'Synthetic protected receipt', owner: 'Synthetic', team: 'MASTER&ORDER ALLOCATION', team_id: 'MASTER_ORDER_ALLOCATION', workstream_id: null, unit: '%', target: 100, actual: 10, start_date: '2026-01-01', end_date: '2026-12-31', rating_grade: 3, sort_order: 0, smart: {}, rating_criteria: {}};
    const payload = {requestId: 'scope-paused-0001', command: {type: 'save', rows: [row], expected: {39100: null}}};
    assert.equal((await alice.request('/api/kpi/commands', 'POST', payload)).status, 200);
    kpis.pauseNext = true;
    const lookup = alice.request('/api/kpi/outcome?requestId=scope-paused-0001');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([reached, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('lookup did not pause')), 5000); })]);
    } finally { if (timer) clearTimeout(timer); }
    await h.repo.transact(current => {
      const next = structuredClone(current);
      assert.ok(next.access);
      next.access.workspaceRoles = next.access.workspaceRoles.filter(role => role.memberId !== 'alice');
      return {state: next, result: null};
    });
    release();
    const denied = await lookup;
    assert.equal(denied.status, 403);
    assert.equal(JSON.stringify(denied.data).includes(row.name), false);
    await h.repo.transact(current => {
      const next = structuredClone(current);
      assert.ok(next.access);
      next.access.workspaceRoles.push({id: 'wr_alice_restored', memberId: 'alice', role: 'WORKSPACE_ADMIN', version: 1, createdAt: time, updatedAt: time});
      return {state: next, result: null};
    });
    const restored = await alice.request('/api/kpi/outcome?requestId=scope-paused-0001');
    assert.equal(restored.status, 200);
    assert.equal(restored.data.status, 'completed');
  } finally {
    release();
    await h.close();
  }
});
