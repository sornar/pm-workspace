(function exposeAuthClient(root, factory) {
  const isCommonJs = typeof module === 'object' && module.exports;
  const core = isCommonJs ? require('./auth-core.js') : root.SmartKpiAuthCore;
  const permissions = isCommonJs ? require('./permissions.js') : root.SmartKpiPermissions;
  const api = factory(core, permissions);

  if (isCommonJs) module.exports = api;

  if (!isCommonJs) {
    const config = root.KPI_SUPABASE_CONFIG || {};
    const publishableKey = config.publishableKey || config.anonKey;
    const canCreateClient = Boolean(root.supabase?.createClient && config.url && publishableKey);
    root.SmartKpiAuth = canCreateClient
      ? api.createSmartKpiAuth({ client: root.supabase.createClient(config.url, publishableKey, {auth:{storage:root.sessionStorage,storageKey:config.storageKey,detectSessionInUrl:false}}) })
      : api.createUnavailableSmartKpiAuth();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAuthClientModule(core, permissions) {
  const staleError = () => new Error('STALE_AUTH_OPERATION');

  function createSmartKpiAuth({ client, schedule = callback => setTimeout(callback, 0) }) {
    if (!client?.auth) throw new Error('A Supabase client is required.');

    let generation = 0;
    let context = null;
    let currentSessionUserId = null;
    let currentLoad = null;
    let subscription = null;
    let pendingSignOut = Promise.resolve();
    const listeners = new Set();

    function notify() {
      const state = Object.freeze({
        authenticated: Boolean(context?.active),
        context,
        generation
      });
      listeners.forEach(listener => listener(state));
    }

    function invalidate(session = null) {
      generation += 1;
      context = null;
      currentSessionUserId = session?.user?.id || null;
      currentLoad = null;
      notify();
      return generation;
    }

    function assertGeneration(expectedGeneration) {
      if (generation !== expectedGeneration) throw staleError();
    }

    function runClientSignOut() {
      const operation = pendingSignOut
        .catch(() => {})
        .then(() => client.auth.signOut());
      pendingSignOut = operation.then(() => {}, () => {});
      return operation;
    }

    async function rejectUnauthorized(expectedGeneration) {
      assertGeneration(expectedGeneration);
      invalidate(null);
      throw new Error('ACCOUNT_NOT_ACTIVE');
    }

    async function loadAuthorizationContext(session, expectedGeneration) {
      assertGeneration(expectedGeneration);
      if (!session?.user?.id) return null;

      const { data: profile, error: profileError } = await client
        .from('app_users')
        .select('user_id,username,authority,is_active')
        .eq('user_id', session.user.id)
        .single();
      assertGeneration(expectedGeneration);

      if (profileError || !profile?.is_active) return rejectUnauthorized(expectedGeneration);

      const { data: assignments, error: teamError } = await client
        .from('user_team_access')
        .select('team_name')
        .eq('user_id', session.user.id);
      assertGeneration(expectedGeneration);

      if (teamError || !Array.isArray(assignments)) return rejectUnauthorized(expectedGeneration);

      const nextContext = permissions.getCapabilities(
        profile,
        assignments.map(item => item.team_name).filter(Boolean)
      );
      if (!nextContext.active) return rejectUnauthorized(expectedGeneration);

      assertGeneration(expectedGeneration);
      context = nextContext;
      notify();
      return context;
    }

    function startContextLoad(session, expectedGeneration) {
      currentSessionUserId = session.user.id;
      const promise = loadAuthorizationContext(session, expectedGeneration);
      currentLoad = { generation: expectedGeneration, userId: session.user.id, promise };
      promise.finally(() => {
        if (currentLoad?.generation === expectedGeneration) currentLoad = null;
      }).catch(() => {});
      return promise;
    }

    function useNewerTransition(session) {
      if (session?.user?.id && currentSessionUserId === session.user.id) {
        if (currentLoad) return currentLoad.promise;
        if (context?.active) return Promise.resolve(context);
      }
      throw staleError();
    }

    async function loadOrJoin(session, expectedGeneration) {
      try {
        return await startContextLoad(session, expectedGeneration);
      } catch (error) {
        if (error?.message === 'STALE_AUTH_OPERATION') return useNewerTransition(session);
        throw error;
      }
    }

    async function acceptAuthEvent(event, session) {
      if (event === 'SIGNED_OUT' || !session?.user?.id) {
        invalidate(null);
        return null;
      }

      const preservesSameUser = event === 'TOKEN_REFRESHED' ||
        event === 'SIGNED_IN' ||
        event === 'INITIAL_SESSION';
      if (preservesSameUser && currentSessionUserId === session.user.id) {
        if (currentLoad) return currentLoad.promise;
        if (context?.active) return context;
      }

      const expectedGeneration = invalidate(session);
      return loadOrJoin(session, expectedGeneration);
    }

    function subscribeToAuthChanges() {
      if (subscription) return;
      const result = client.auth.onAuthStateChange((event, session) => {
        schedule(() => { void acceptAuthEvent(event, session).catch(() => {}); });
      });
      subscription = result?.data?.subscription || null;
    }

    async function initialize() {
      subscribeToAuthChanges();
      const expectedGeneration = invalidate(null);
      const { data, error } = await client.auth.getSession();
      if (generation !== expectedGeneration) {
        if (currentLoad) return currentLoad.promise;
        return context;
      }
      if (error || !data?.session) return null;
      return loadOrJoin(data.session, expectedGeneration);
    }

    async function signIn(username, password) {
      await pendingSignOut;
      const expectedGeneration = invalidate(null);
      const email = core.usernameToAuthEmail(username);
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data?.session) throw error || new Error('SIGN_IN_FAILED');
      if (generation !== expectedGeneration) return useNewerTransition(data.session);
      return loadOrJoin(data.session, expectedGeneration);
    }

    async function signOut() {
      const expectedGeneration = invalidate(null);
      const { error } = await runClientSignOut();
      if (generation === expectedGeneration && error) throw error;
    }

    async function getAccessToken() {
      const expectedGeneration = generation;
      const { data, error } = await client.auth.getSession();
      assertGeneration(expectedGeneration);
      const session = !error ? data?.session : null;
      const token = session?.access_token;
      if (!token || !context?.active || session.user?.id !== currentSessionUserId) {
        invalidate(null);
        return null;
      }
      return token;
    }

    function onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    return Object.freeze({
      isAvailable: true,
      initialize,
      signIn,
      signOut,
      getAccessToken,
      getContext: () => context,
      getClient: () => client,
      getGeneration: () => generation,
      onChange
    });
  }

  function createUnavailableSmartKpiAuth() {
    const error = () => Promise.reject(new Error('AUTH_SERVICE_UNAVAILABLE'));
    return Object.freeze({
      isAvailable: false,
      initialize: async () => null,
      signIn: error,
      signOut: async () => {},
      getAccessToken: async () => null,
      getContext: () => null,
      getClient: () => null,
      getGeneration: () => 0,
      onChange: () => () => {}
    });
  }

  return { createSmartKpiAuth, createUnavailableSmartKpiAuth };
});
