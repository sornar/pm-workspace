const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('KPI auth adapter preserves an explicit error outcome without exposing credentials', async () => {
  const sandbox = {
    fetch: async () => ({
      status: 409,
      ok: false,
      json: async () => ({ error: { code: 'SYNTHETIC_ERROR', message: 'Request not confirmed', outcome: 'unknown' } })
    })
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'pm-auth.js'), 'utf8'), sandbox);
  await assert.rejects(sandbox.SmartKpiAuth.request('/api/kpi/commands'), error =>
    error.status === 409 && error.code === 'SYNTHETIC_ERROR' && error.outcome === 'unknown');
});

test('a terminal business rejection does not erase a valid session before receipt lookup', async () => {
  let calls = 0;
  const sandbox = {fetch: async () => ++calls === 1 ? {
    status: 200, ok: true, json: async () => ({actor: {id: 'alice', name: 'Synthetic', role: 'MEMBER'}, workspaceId: 'fixture', csrf: 'synthetic', kpiCapabilities: {version: 1, canMutate: true, canReadRecovery: true, canManageRecovery: false}})
  } : {
    status: 403, ok: false, json: async () => ({error: {code: 'FORBIDDEN', message: 'Synthetic business rejection', outcome: 'rejected'}})
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'pm-auth.js'), 'utf8'), sandbox);
  await sandbox.SmartKpiAuth.initialize();
  await assert.rejects(sandbox.SmartKpiAuth.request('/api/kpi/commands'), error => error.status === 403 && error.outcome === 'rejected');
  assert.equal(sandbox.SmartKpiAuth.getContext().id, 'alice');
});

test('an uncertain 503 retains the session and propagates the unknown outcome', async () => {
  let calls = 0;
  const sandbox = {fetch: async () => ++calls === 1 ? {
    status: 200, ok: true, json: async () => ({actor: {id: 'alice', name: 'Synthetic', role: 'MEMBER'}, workspaceId: 'fixture', csrf: 'synthetic', kpiCapabilities: {version: 1, canMutate: true, canReadRecovery: true, canManageRecovery: false}})
  } : {
    status: 503, ok: false, json: async () => ({error: {code: 'DEPENDENCY_UNAVAILABLE', message: 'Synthetic outcome unknown', outcome: 'unknown'}})
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'pm-auth.js'), 'utf8'), sandbox);
  await sandbox.SmartKpiAuth.initialize();
  await assert.rejects(sandbox.SmartKpiAuth.request('/api/kpi/commands'), error => error.status === 503 && error.code === 'DEPENDENCY_UNAVAILABLE' && error.outcome === 'unknown');
  assert.equal(sandbox.SmartKpiAuth.getContext().id, 'alice');
});
