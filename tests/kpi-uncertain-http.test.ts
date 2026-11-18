import test from 'node:test';
import assert from 'node:assert/strict';
import {DemoKpiStore} from '../server/kpi-store.ts';
import type {KpiTransaction} from '../server/kpi-protocol.ts';
import {transactionFailure} from '../server/postgres-failed-transaction.ts';
import {DomainError} from '../src/domain/validation.ts';
import {httpHarness} from './http-harness.ts';

class SyntheticKpiStore extends DemoKpiStore {
  failure: unknown = null;
  readFailure = false;
  transactions = 0;
  override async transaction<T>(work: (tx: KpiTransaction) => Promise<T>): Promise<T> {
    this.transactions++;
    if (this.failure) throw this.failure;
    return super.transaction(work);
  }
  override async list(limit: number, offset: number, visible?: ReadonlySet<string>) {
    if (this.readFailure) throw Error('SYNTHETIC_PRIVATE_READ_FAILURE');
    return super.list(limit, offset, visible);
  }
}

test('Classic KPI service errors are safely reported without suggesting a resend', async () => {
  const kpis = new SyntheticKpiStore(), h = await httpHarness({kpis});
  try {
    const client = h.client(); await client.login('pm');
    const command = {requestId: 'uncertain-http-0001', command: {type: 'delete', ids: [12345], expected: {12345: null}}};
    const failures = [
      new Error('SYNTHETIC_PRIVATE_PLAIN_ERROR'),
      ...(['uncertain', 'committed', 'rejected'] as const).map(outcome =>
        transactionFailure('SYNTHETIC_PRIVATE_TRANSACTION', [new Error('SYNTHETIC_PRIVATE_DETAIL')], outcome)),
    ];
    for (const failure of failures) {
      kpis.failure = failure;
      const post = await client.request('/api/kpi/commands', 'POST', command);
      assert.equal(post.status, 503);
      assert.equal(post.data.error.code, 'DEPENDENCY_UNAVAILABLE');
      assert.equal(post.data.error.outcome, 'unknown');
      assert.match(post.data.error.message, /เก็บคำขอเดิม/);
      assert.equal(post.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(JSON.stringify(post.data), /SYNTHETIC_PRIVATE|transactionErrors|stack/);
      const check = await client.request('/api/kpi/outcome?requestId=uncertain-http-0001');
      assert.equal(check.status, 503);
      assert.equal(check.data.error.code, 'DEPENDENCY_UNAVAILABLE');
      assert.equal('outcome' in check.data.error, false);
      assert.match(check.data.error.message, /เก็บคำขอเดิม/);
      assert.equal(check.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(JSON.stringify(check.data), /SYNTHETIC_PRIVATE|transactionErrors|stack/);
    }
    assert.doesNotMatch(JSON.stringify(h.logs), /SYNTHETIC_PRIVATE/);
    const logged = h.logs.filter(entry => entry.route === '/api/kpi/commands' && entry.status === 503);
    assert.equal(logged.length, failures.length);
    assert.equal(logged.every(entry => entry.errorCode === 'DEPENDENCY_UNAVAILABLE' && entry.durableRequestId === command.requestId), true);

    kpis.failure = new DomainError('VALIDATION', 'Synthetic validation', 400);
    const validation = await client.request('/api/kpi/commands', 'POST', command);
    assert.equal(validation.status, 400); assert.equal(validation.data.error.code, 'VALIDATION');
    const validationCheck = await client.request('/api/kpi/outcome?requestId=uncertain-http-0001');
    assert.equal(validationCheck.status, 400); assert.equal(validationCheck.data.error.code, 'VALIDATION');
    kpis.failure = new DomainError('FORBIDDEN', 'Synthetic denial', 403);
    const forbidden = await client.request('/api/kpi/commands', 'POST', command);
    assert.equal(forbidden.status, 403); assert.equal(forbidden.data.error.code, 'FORBIDDEN');

    const before = kpis.transactions;
    const anonymous = h.client();
    assert.equal((await anonymous.request('/api/kpi/commands', 'POST', command)).status, 401);
    assert.equal((await client.request('/api/kpi/commands', 'POST', command, {'X-CSRF-Token': ''})).status, 403);
    assert.equal(kpis.transactions, before);

    kpis.failure = null;
    const unfinished = await client.request('/api/kpi/outcome?requestId=uncertain-http-0001');
    assert.equal(unfinished.status, 200); assert.equal(unfinished.data.status, 'unfinished');
    kpis.readFailure = true;
    const unrelated = await client.request('/api/kpi/records');
    assert.equal(unrelated.status, 500); assert.equal(unrelated.data.error.code, 'INTERNAL');
    assert.doesNotMatch(JSON.stringify(unrelated.data), /SYNTHETIC_PRIVATE/);
  } finally { await h.close(); }
});
