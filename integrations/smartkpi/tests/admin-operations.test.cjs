const test = require('node:test');
const assert = require('node:assert/strict');

const { createOperations, authorizeCaller, OperationError } = require(
  '../supabase/functions/admin-users/operations.js'
);

const ACTOR = '00000000-0000-0000-0000-000000000001';
const TARGET = '00000000-0000-0000-0000-000000000002';

function adapter(overrides = {}) {
  const calls = [];
  const base = {
    calls,
    listProfiles: async () => [{ user_id: TARGET, username: 'team.user', authority: 'editor', is_active: true, created_at: 'created' }],
    listAssignments: async () => [{ user_id: TARGET, team_name: 'DATA&REPORT' }],
    listAuthUsers: async () => [{ id: TARGET, last_sign_in_at: 'last' }],
    getTargetProfile: async userId => userId === TARGET ? { user_id: TARGET, username: 'team.user' } : null,
    createAuthUser: async () => ({ id: TARGET }),
    deleteAuthUser: async userId => { calls.push(['deleteAuthUser', userId]); },
    updateAuthPassword: async userId => { calls.push(['updateAuthPassword', userId]); },
    rpc: async (name, args) => { calls.push(['rpc', name, args]); return null; },
    insertTeam: async teamName => { calls.push(['insertTeam', teamName]); }
  };
  return Object.assign(base, overrides);
}

test('list_users returns userId and merges fully paginated adapter results', async () => {
  const api = createOperations(adapter());
  assert.deepEqual(await api.dispatch(ACTOR, { action: 'list_users' }), [{
    userId: TARGET, username: 'team.user', authority: 'editor', isActive: true,
    teams: ['DATA&REPORT'], createdAt: 'created', lastSignInAt: 'last'
  }]);
});

test('create_user creates Auth first and then atomically creates app access', async () => {
  const db = adapter();
  const api = createOperations(db);
  await api.dispatch(ACTOR, { action: 'create_user', username: 'team.user', password: 'safe-password', authority: 'editor', teams: ['DATA&REPORT'] });
  assert.equal(db.calls[0][1], 'admin_create_app_user');
  assert.equal(db.calls[0][2].p_actor_id, ACTOR);
  assert.equal(db.calls[0][2].p_user_id, TARGET);
});

test('create_user cleanup failure cannot create an app profile and never claims success', async () => {
  const db = adapter({
    rpc: async () => { throw new Error('database rejected'); },
    deleteAuthUser: async () => { throw new Error('cleanup rejected'); }
  });
  await assert.rejects(() => createOperations(db).dispatch(ACTOR, {
    action: 'create_user', username: 'team.user', password: 'safe-password', authority: 'editor', teams: ['DATA&REPORT']
  }), error => error instanceof OperationError && error.status === 500 && /review/i.test(error.message));
});

test('update_access uses only the atomic access RPC', async () => {
  const db = adapter();
  await createOperations(db).dispatch(ACTOR, { action: 'update_access', userId: TARGET, authority: 'viewer', teams: ['DATA&REPORT'] });
  assert.equal(db.calls[0][1], 'admin_update_user_access');
});

test('reset_password revokes before and after password update', async () => {
  const db = adapter();
  await createOperations(db).dispatch(ACTOR, { action: 'reset_password', userId: TARGET, password: 'safe-password' });
  assert.deepEqual(db.calls.map(call => call[0] === 'rpc' ? call[1] : call[0]), ['admin_revoke_user_sessions', 'updateAuthPassword', 'admin_revoke_user_sessions']);
});

test('reset_password aborts before password update after bounded pre-revoke failure', async () => {
  const db = adapter({ rpc: async (name, args) => { db.calls.push(['rpc', name, args]); throw new Error('revoke failed'); } });
  await assert.rejects(() => createOperations(db).dispatch(ACTOR, { action: 'reset_password', userId: TARGET, password: 'safe-password' }), OperationError);
  assert.equal(db.calls.filter(call => call[0] === 'rpc').length, 3);
  assert.equal(db.calls.some(call => call[0] === 'updateAuthPassword'), false);
});

test('reset_password post-revoke failure attempts fallback deactivation', async () => {
  let revokes = 0;
  const db = adapter({ rpc: async (name, args) => {
    db.calls.push(['rpc', name, args]);
    if (name === 'admin_revoke_user_sessions' && ++revokes > 1) throw new Error('revoke failed');
  }});
  await assert.rejects(() => createOperations(db).dispatch(ACTOR, {
    action: 'reset_password', userId: TARGET, password: 'safe-password'
  }), error => error instanceof OperationError && error.status === 500);
  assert.equal(db.calls.filter(call => call[1] === 'admin_revoke_user_sessions').length, 4);
  assert.equal(db.calls.some(call => call[1] === 'admin_set_user_active'), true);
});

test('reset_password post-revoke fallback failure still never claims success', async () => {
  let revokes = 0;
  const db = adapter({ rpc: async (name, args) => { db.calls.push(['rpc', name, args]); if (name === 'admin_revoke_user_sessions' && ++revokes > 1) throw new Error('revoke'); if (name === 'admin_set_user_active') throw new Error('root protected'); } });
  await assert.rejects(() => createOperations(db).dispatch(ACTOR, { action: 'reset_password', userId: TARGET, password: 'safe-password' }), error => error.status === 500);
});

test('set_active and patch update_team use their atomic RPCs without team pre-read', async () => {
  const db = adapter();
  const api = createOperations(db);
  await api.dispatch(ACTOR, { action: 'set_active', userId: TARGET, isActive: false });
  await api.dispatch(ACTOR, { action: 'update_team', teamName: 'OLD', newTeamName: 'NEW', sortOrder: 10, isActive: true });
  assert.deepEqual(db.calls.filter(call => call[0] === 'rpc').map(call => call[1]),
    ['admin_set_user_active', 'admin_update_team']);
});

test('revoke_sessions verifies target and calls only the revoke RPC', async () => {
  const db = adapter();
  await createOperations(db).dispatch(ACTOR, { action: 'revoke_sessions', userId: TARGET });
  assert.deepEqual(db.calls.filter(call => call[0] === 'rpc').map(call => call[1]), ['admin_revoke_user_sessions']);
});

test('create_team uses the locked team RPC and maps duplicate conflicts', async () => {
  const db = adapter();
  await createOperations(db).dispatch(ACTOR, { action: 'create_team', teamName: 'NEW TEAM' });
  assert.equal(db.calls[0][1], 'admin_create_team');
  const duplicate = adapter({ rpc: async () => { const error = new Error('duplicate'); error.code = 'SK409'; throw error; } });
  await assert.rejects(() => createOperations(duplicate).dispatch(ACTOR, { action: 'create_team', teamName: 'NEW TEAM' }),
    error => error instanceof OperationError && error.status === 409);
});

test('missing targets map to 404 before Auth or revoke operations', async () => {
  const db = adapter({ getTargetProfile: async () => null });
  await assert.rejects(() => createOperations(db).dispatch(ACTOR, { action: 'revoke_sessions', userId: 'missing' }),
    error => error instanceof OperationError && error.status === 404);
});

test('stable actor and schema codes map to 403 and 500', async () => {
  const actor = adapter({ rpc: async () => { const e = new Error('actor'); e.code = 'SK403'; throw e; } });
  await assert.rejects(() => createOperations(actor).dispatch(ACTOR, { action: 'set_active', userId: TARGET, isActive: true }), e => e.status === 403);
  const schema = adapter({ rpc: async () => { const e = new Error('missing RPC'); e.code = 'PGRST202'; throw e; } });
  await assert.rejects(() => createOperations(schema).dispatch(ACTOR, { action: 'set_active', userId: TARGET, isActive: true }), e => e.status === 500);
});

test('SK409 maps to generic safeguard conflict rather than duplicate wording', async () => {
  const db = adapter({ rpc: async () => { const e = new Error('protected'); e.code = 'SK409'; throw e; } });
  await assert.rejects(() => createOperations(db).dispatch(ACTOR, { action: 'set_active', userId: TARGET, isActive: false }), e => e.status === 409 && /safeguard|conflict/i.test(e.message) && !/already exists/i.test(e.message));
});

test('non-root actor cannot reset or revoke root sessions, while root self-service is allowed', async () => {
  const rootTarget = adapter({ getTargetProfile: async () => ({ user_id: TARGET, username: 'arsa.sor' }) });
  for (const input of [
    { action: 'reset_password', userId: TARGET, password: 'safe-password' },
    { action: 'revoke_sessions', userId: TARGET }
  ]) await assert.rejects(() => createOperations(rootTarget).dispatch(ACTOR, input), e => e.status === 403);
  const self = adapter({ getTargetProfile: async () => ({ user_id: ACTOR, username: 'arsa.sor' }) });
  await createOperations(self).dispatch(ACTOR, { action: 'revoke_sessions', userId: ACTOR });
  assert.equal(self.calls.some(call => call[1] === 'admin_revoke_user_sessions'), true);
});

test('root actor can reset its own password successfully', async () => {
  const self = adapter({ getTargetProfile: async () => ({ user_id: ACTOR, username: 'arsa.sor' }) });
  const result = await createOperations(self).dispatch(ACTOR, {
    action: 'reset_password', userId: ACTOR, password: 'safe-password'
  });
  assert.deepEqual(result, { userId: ACTOR, sessionsRevoked: true });
  assert.equal(self.calls.some(call => call[0] === 'updateAuthPassword'), true);
});

test('caller authorization rejects an RLS-hidden revoked session before admin operations', async () => {
  let profileRead = false;
  await assert.rejects(() => authorizeCaller('token', {
    getIdentity: async () => ({ id: ACTOR }),
    getCallerProfile: async () => { profileRead = true; return null; }
  }), error => error instanceof OperationError && error.status === 401);
  assert.equal(profileRead, true);
});

test('caller authorization distinguishes non-admin and dependency failures', async () => {
  await assert.rejects(() => authorizeCaller('token', {
    getIdentity: async () => ({ id: ACTOR }),
    getCallerProfile: async () => ({ user_id: ACTOR, authority: 'viewer', is_active: true })
  }), error => error instanceof OperationError && error.status === 403);
  await assert.rejects(() => authorizeCaller('token', {
    getIdentity: async () => { const error = new Error('unavailable'); error.status = 503; throw error; },
    getCallerProfile: async () => null
  }), error => error instanceof OperationError && error.status === 500);
});

test('caller authorization treats only confirmed auth statuses as 401', async () => {
  for (const status of [400, 401, 403]) await assert.rejects(() => authorizeCaller('token', { getIdentity: async () => { const e = new Error('invalid'); e.status = status; throw e; } }), e => e.status === 401);
  await assert.rejects(() => authorizeCaller('token', { getIdentity: async () => { throw new Error('network'); } }), e => e.status === 500);
});

test('range pagination includes exact 500-row boundary and deterministic next range', async () => {
  const { paginateRows } = require('../supabase/functions/admin-users/operations.js');
  const ranges = [];
  const rows = await paginateRows(async (from, to) => { ranges.push([from, to]); return from === 0 ? Array(500).fill({}) : [{}]; }, 500);
  assert.equal(rows.length, 501);
  assert.deepEqual(ranges, [[0, 499], [500, 999]]);
});
