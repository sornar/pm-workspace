const test = require('node:test');
const assert = require('node:assert/strict');

const { createSmartKpiAuth } = require('../auth-client.js');

function createFakeClient({ profile, assignments = [], session = null } = {}) {
  const calls = { signIn: [], signOut: 0, from: [], authStateCallback: null };
  const client = {
    auth: {
      async signInWithPassword(credentials) {
        calls.signIn.push(credentials);
        return {
          data: { session: session || { access_token: 'signed-token', user: { id: 'user-1' } } },
          error: null
        };
      },
      async signOut() {
        calls.signOut += 1;
        return { error: null };
      },
      async getSession() {
        return { data: { session }, error: null };
      },
      onAuthStateChange(callback) {
        calls.authStateCallback = callback;
        return { data: { subscription: { unsubscribe() {} } } };
      }
    },
    from(table) {
      calls.from.push(table);
      const rows = table === 'app_users' ? profile : assignments;
      const query = {
        select() { return query; },
        eq() { return query; },
        async single() { return { data: rows, error: null }; },
        then(resolve) { return Promise.resolve({ data: rows, error: null }).then(resolve); }
      };
      return query;
    }
  };
  return { client, calls };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function createControllableClient({
  initialSession = null,
  profiles = {},
  assignments = {},
  automaticCallbacks = false,
  signOutGate = null
} = {}) {
  let currentSession = initialSession;
  let authStateCallback = null;
  const calls = { signIn: 0, signOut: 0 };
  const client = {
    auth: {
      async signInWithPassword({ email }) {
        calls.signIn += 1;
        const userId = email.startsWith('admin.a') ? 'user-a' : 'user-b';
        const session = { access_token: `token-${userId}`, user: { id: userId } };
        currentSession = session;
        if (automaticCallbacks) authStateCallback?.('SIGNED_IN', session);
        return { data: { session }, error: null };
      },
      async signOut() {
        calls.signOut += 1;
        if (signOutGate) await signOutGate.promise;
        currentSession = null;
        if (automaticCallbacks) authStateCallback?.('SIGNED_OUT', null);
        return { error: null };
      },
      async getSession() {
        return { data: { session: currentSession }, error: null };
      },
      onAuthStateChange(callback) {
        authStateCallback = callback;
        return { data: { subscription: { unsubscribe() {} } } };
      }
    },
    from(table) {
      let userId = '';
      const query = {
        select() { return query; },
        eq(_column, value) { userId = value; return query; },
        async single() {
          const value = profiles[userId];
          const data = value?.promise ? await value.promise : value;
          return { data, error: null };
        },
        then(resolve, reject) {
          const value = assignments[userId] || [];
          const result = value?.promise ? value.promise : Promise.resolve(value);
          return result.then(data => resolve({ data, error: null }), reject);
        }
      };
      return query;
    }
  };
  return {
    client,
    calls,
    emit(event, session) {
      currentSession = session;
      authStateCallback(event, session);
    }
  };
}

test('signIn maps username internally and loads active authorization context', async () => {
  const { client, calls } = createFakeClient({
    profile: { user_id: 'user-1', username: 'example.member', authority: 'admin', is_active: true },
    assignments: [{ team_name: 'DATA&REPORT' }]
  });
  const auth = createSmartKpiAuth({ client });

  const context = await auth.signIn(' Example.Member ', 'not-a-real-password');

  assert.deepEqual(calls.signIn, [{
    email: 'example.member@cpf.co.th',
    password: 'not-a-real-password'
  }]);
  assert.equal(context.authority, 'admin');
  assert.deepEqual(context.teams, ['DATA&REPORT']);
  assert.equal(auth.getContext(), context);
});

test('invalid authorization profile fails closed without starting an SDK sign out', async () => {
  const { client, calls } = createFakeClient({
    profile: { user_id: 'user-1', username: 'blocked', authority: 'owner', is_active: true }
  });
  const auth = createSmartKpiAuth({ client });

  await assert.rejects(auth.signIn('blocked', 'not-a-real-password'), /ACCOUNT_NOT_ACTIVE/);
  assert.equal(calls.signOut, 0);
  assert.equal(auth.getContext(), null);
});

test('getAccessToken returns the current user token and clears state when absent', async () => {
  const activeSession = { access_token: 'current-user-token', user: { id: 'user-1' } };
  const active = createFakeClient({
    session: activeSession,
    profile: { user_id: 'user-1', username: 'editor.one', authority: 'editor', is_active: true }
  });
  const auth = createSmartKpiAuth({ client: active.client });
  await auth.initialize();
  assert.equal(await auth.getAccessToken(), 'current-user-token');

  active.client.auth.getSession = async () => ({ data: { session: null }, error: null });
  assert.equal(await auth.getAccessToken(), null);
  assert.equal(auth.getContext(), null);
});

test('auth state callback defers refresh and notifies session loss', async () => {
  const activeSession = { access_token: 'current-user-token', user: { id: 'user-1' } };
  const { client, calls } = createFakeClient({
    session: activeSession,
    profile: { user_id: 'user-1', username: 'viewer.one', authority: 'viewer', is_active: true }
  });
  const auth = createSmartKpiAuth({ client });
  const changes = [];
  auth.onChange(state => changes.push(state));
  await auth.initialize();

  calls.authStateCallback('SIGNED_OUT', null);
  assert.notEqual(auth.getContext(), null, 'callback must not perform async refresh inline');
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(auth.getContext(), null);
  assert.equal(changes.at(-1).authenticated, false);
});

test('slow old authorization load cannot restore context after sign out', async () => {
  const slowProfile = deferred();
  const controlled = createControllableClient({ profiles: { 'user-a': slowProfile } });
  const auth = createSmartKpiAuth({ client: controlled.client });

  const oldLoad = auth.signIn('admin.a', 'not-a-real-password');
  await new Promise(resolve => setTimeout(resolve, 0));
  const generationBeforeSignOut = auth.getGeneration();
  await auth.signOut();
  slowProfile.resolve({ user_id: 'user-a', username: 'admin.a', authority: 'admin', is_active: true });

  await assert.rejects(oldLoad, /STALE_AUTH_OPERATION/);
  assert.ok(auth.getGeneration() > generationBeforeSignOut);
  assert.equal(auth.getContext(), null);
});

test('slow user A load cannot replace a newer user B sign-in', async () => {
  const slowProfile = deferred();
  const controlled = createControllableClient({
    profiles: {
      'user-a': slowProfile,
      'user-b': { user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true }
    },
    assignments: { 'user-b': [{ team_name: 'DATA&REPORT' }] }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });

  const oldLoad = auth.signIn('admin.a', 'not-a-real-password');
  await new Promise(resolve => setTimeout(resolve, 0));
  const viewer = await auth.signIn('viewer.b', 'not-a-real-password');
  slowProfile.resolve({ user_id: 'user-a', username: 'admin.a', authority: 'admin', is_active: true });

  await assert.rejects(oldLoad, /STALE_AUTH_OPERATION/);
  assert.equal(viewer.username, 'viewer.b');
  assert.equal(auth.getContext().username, 'viewer.b');
});

test('stale unauthorized result cannot sign out a newer session', async () => {
  const slowProfile = deferred();
  const controlled = createControllableClient({
    profiles: {
      'user-a': slowProfile,
      'user-b': { user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true }
    }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });

  const oldLoad = auth.signIn('admin.a', 'not-a-real-password');
  await new Promise(resolve => setTimeout(resolve, 0));
  await auth.signIn('viewer.b', 'not-a-real-password');
  slowProfile.resolve({ user_id: 'user-a', username: 'admin.a', authority: 'owner', is_active: true });

  await assert.rejects(oldLoad, /STALE_AUTH_OPERATION/);
  assert.equal(controlled.calls.signOut, 0);
  assert.equal(auth.getContext().username, 'viewer.b');
});

test('accepts an authenticated event after initialization found no session', async () => {
  const session = { access_token: 'event-token', user: { id: 'user-b' } };
  const controlled = createControllableClient({
    profiles: {
      'user-b': { user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true }
    },
    assignments: { 'user-b': [{ team_name: 'DATA&REPORT' }] }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });

  assert.equal(await auth.initialize(), null);
  controlled.emit('SIGNED_IN', session);
  await new Promise(resolve => setTimeout(resolve, 5));

  assert.equal(auth.getContext().username, 'viewer.b');
});

test('missing browser client can use a fail-closed unavailable adapter', async () => {
  const { createUnavailableSmartKpiAuth } = require('../auth-client.js');
  const auth = createUnavailableSmartKpiAuth();

  assert.equal(auth.isAvailable, false);
  assert.equal(await auth.initialize(), null);
  await assert.rejects(auth.signIn('viewer.b', 'not-a-real-password'), /AUTH_SERVICE_UNAVAILABLE/);
});

test('same-user token refresh and repeated session events preserve context and generation', async () => {
  const initialSession = { access_token: 'token-1', user: { id: 'user-b' } };
  const controlled = createControllableClient({
    initialSession,
    profiles: {
      'user-b': { user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true }
    }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });
  const changes = [];
  auth.onChange(state => changes.push(state));
  await auth.initialize();
  const stableContext = auth.getContext();
  const stableGeneration = auth.getGeneration();
  const changeCount = changes.length;

  for (const event of ['TOKEN_REFRESHED', 'SIGNED_IN', 'INITIAL_SESSION']) {
    controlled.emit(event, { access_token: `new-${event}`, user: { id: 'user-b' } });
    await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal(auth.getContext(), stableContext);
    assert.equal(auth.getGeneration(), stableGeneration);
  }

  assert.equal(changes.length, changeCount, 'same-user lifecycle events must not publish false state changes');
  assert.equal(changes.slice(changeCount).some(change => !change.authenticated), false);
});

test('automatic SIGNED_IN callback joins the imperative sign-in load without invalidation', async () => {
  const slowProfile = deferred();
  const controlled = createControllableClient({
    automaticCallbacks: true,
    profiles: { 'user-b': slowProfile }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });
  await auth.initialize();

  const signIn = auth.signIn('viewer.b', 'not-a-real-password');
  await new Promise(resolve => setTimeout(resolve, 2));
  const generationDuringLoad = auth.getGeneration();
  slowProfile.resolve({ user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true });

  const context = await signIn;
  assert.equal(context.username, 'viewer.b');
  assert.equal(auth.getGeneration(), generationDuringLoad);
});

test('authorization denial for A cannot start signout before external B authorization', async () => {
  const controlled = createControllableClient({
    profiles: {
      'user-a': { user_id: 'user-a', username: 'admin.a', authority: 'owner', is_active: true },
      'user-b': { user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true }
    }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });
  await auth.initialize();

  await assert.rejects(auth.signIn('admin.a', 'not-a-real-password'), /ACCOUNT_NOT_ACTIVE/);
  controlled.emit('SIGNED_IN', { access_token: 'external-b', user: { id: 'user-b' } });
  await new Promise(resolve => setTimeout(resolve, 5));

  assert.equal(controlled.calls.signOut, 0);
  assert.equal(auth.getContext().username, 'viewer.b');
});

test('explicit signout remains functional and serializes a later sign-in', async () => {
  const gate = deferred();
  const controlled = createControllableClient({
    signOutGate: gate,
    profiles: {
      'user-b': { user_id: 'user-b', username: 'viewer.b', authority: 'viewer', is_active: true }
    }
  });
  const auth = createSmartKpiAuth({ client: controlled.client });

  const signingOut = auth.signOut();
  const signingIn = auth.signIn('viewer.b', 'not-a-real-password');
  await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(controlled.calls.signIn, 0);
  gate.resolve();
  await signingOut;
  await signingIn;

  assert.equal(controlled.calls.signOut, 1);
  assert.equal(controlled.calls.signIn, 1);
  assert.equal(auth.getContext().username, 'viewer.b');
});
