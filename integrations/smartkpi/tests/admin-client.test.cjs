const test = require('node:test');
const assert = require('node:assert/strict');

const { createSmartKpiAdmin } = require('../admin-client.js');

function harness(overrides = {}) {
  const calls = [];
  const state = { generation: 4, context: { username: 'example.admin', authority: 'admin', active: true } };
  const client = {
    functions: {
      invoke: async (name, options) => {
        calls.push([name, options]);
        return { data: { ok: true }, error: null };
      }
    }
  };
  const auth = {
    getClient: () => client,
    getContext: () => state.context,
    getGeneration: () => state.generation,
    signOut: async () => { state.context = null; state.generation += 1; }
  };
  Object.assign(client.functions, overrides.functions || {});
  Object.assign(auth, overrides.auth || {});
  return { api: createSmartKpiAdmin({ auth }), calls, state };
}

test('normalizes every admin action payload', async () => {
  const { api, calls } = harness();
  await api.listUsers();
  await api.createUser({ username: ' team.user ', password: 'safe-password', authority: 'editor', teams: ['DATA&REPORT'] });
  await api.updateAccess({ userId: 'u1', authority: 'viewer', teams: ['DATA&REPORT'] });
  await api.resetPassword({ userId: 'u1', password: 'new-password' });
  await api.setActive({ userId: 'u1', isActive: false });
  await api.revokeSessions({ userId: 'u1' });
  await api.createTeam({ teamName: ' TEAM A ' });
  await api.updateTeam({ teamName: 'TEAM A', newTeamName: 'TEAM B', sortOrder: 3, isActive: true });

  assert.deepEqual(calls.map(call => call[0]), Array(8).fill('admin-users'));
  assert.deepEqual(calls.map(call => call[1].body.action), [
    'list_users', 'create_user', 'update_access', 'reset_password',
    'set_active', 'revoke_sessions', 'create_team', 'update_team'
  ]);
  assert.deepEqual(calls[1][1].body, {
    action: 'create_user', username: 'team.user', password: 'safe-password',
    authority: 'editor', teams: ['DATA&REPORT']
  });
  assert.deepEqual(calls[7][1].body, {
    action: 'update_team', teamName: 'TEAM A', newTeamName: 'TEAM B',
    sortOrder: 3, isActive: true
  });
});

test('maps statuses to public errors without leaking backend detail', async () => {
  for (const [status, code, message] of [
    [400, 'VALIDATION_ERROR', 'Check the information and try again.'],
    [403, 'ADMIN_ONLY', 'Administrator access is required for this action.'],
    [404, 'NOT_FOUND', 'The requested record no longer exists.'],
    [409, 'CONFLICT', 'This change conflicts with the current account or team setup.'],
    [500, 'SERVICE_ERROR', 'The administration service could not complete the request.']
  ]) {
    const { api } = harness({ functions: { invoke: async () => ({
      data: null,
      error: { message: 'secret database detail', context: { status } }
    }) } });
    await assert.rejects(api.listUsers(), error =>
      error.code === code && error.message === message && !error.message.includes('secret'));
  }
});

test('401 signs out and reports session loss', async () => {
  let signedOut = 0;
  const { api } = harness({
    functions: { invoke: async () => ({ error: { context: { status: 401 } } }) },
    auth: { signOut: async () => { signedOut += 1; } }
  });
  await assert.rejects(api.listUsers(), error => error.code === 'SESSION_EXPIRED');
  assert.equal(signedOut, 1);
});

test('401 keeps the fixed session error when client sign-out rejects', async () => {
  const { api } = harness({
    functions: { invoke: async () => ({ error: { context: { status: 401 } } }) },
    auth: { signOut: async () => { throw new Error('raw sign-out failure'); } }
  });
  await assert.rejects(api.listUsers(), error =>
    error.code === 'SESSION_EXPIRED' && !error.message.includes('raw sign-out'));
});

test('stale admin results never render after auth generation changes', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const { api, state } = harness({ functions: { invoke: () => pending } });
  const request = api.listUsers();
  state.generation += 1;
  state.context = { username: 'viewer', authority: 'viewer', active: true };
  resolve({ data: [{ username: 'old-admin-result' }], error: null });
  await assert.rejects(request, error => error.code === 'STALE_ADMIN_OPERATION');
});

test('sanitizes credential-shaped fields from returned data', async () => {
  const { api } = harness({ functions: { invoke: async () => ({ data: { ok: true, data: {
    userId: 'u1', username: 'team.user', email: 'internal-address',
    password: 'never-return', access_token: 'never-return', nested: { serviceKey: 'never-return' }
  } }, error: null }) } });
  assert.deepEqual(await api.listUsers(), {
    userId: 'u1', username: 'team.user', nested: {}
  });
});

test('rejects admin calls when the current context is not active admin', async () => {
  const { api, state, calls } = harness();
  state.context = { username: 'viewer', authority: 'viewer', active: true };
  await assert.rejects(api.listUsers(), error => error.code === 'ADMIN_ONLY');
  assert.equal(calls.length, 0);
});

test('setActive requires an explicit boolean without coercion', async () => {
  for (const input of [
    { userId: 'u1' },
    { userId: 'u1', isActive: 'false' },
    { userId: 'u1', isActive: 0 }
  ]) {
    const { api, calls } = harness();
    await assert.rejects(() => api.setActive(input), error =>
      error.code === 'VALIDATION_ERROR' && error.message === 'Check the information and try again.');
    assert.equal(calls.length, 0);
  }
});

test('updateTeam validates an optional isActive and preserves exact booleans', async () => {
  for (const isActive of ['true', 1, null]) {
    const { api, calls } = harness();
    await assert.rejects(() => api.updateTeam({ teamName: 'TEAM A', isActive }), error =>
      error.code === 'VALIDATION_ERROR');
    assert.equal(calls.length, 0);
  }
  const { api, calls } = harness();
  await api.updateTeam({ teamName: 'TEAM A', isActive: false });
  assert.equal(calls[0][1].body.isActive, false);
});
