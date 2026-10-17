(function exposeAdminClient(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof module !== 'object' || !module.exports) {
    root.SmartKpiAdmin = root.SmartKpiAuth
      ? api.createSmartKpiAdmin({ auth: root.SmartKpiAuth })
      : api.createUnavailableAdmin();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAdminClientModule() {
  const PUBLIC_ERRORS = Object.freeze({
    400: ['VALIDATION_ERROR', 'Check the information and try again.'],
    401: ['SESSION_EXPIRED', 'Your session ended. Sign in again.'],
    403: ['ADMIN_ONLY', 'Administrator access is required for this action.'],
    404: ['NOT_FOUND', 'The requested record no longer exists.'],
    409: ['CONFLICT', 'This change conflicts with the current account or team setup.'],
    500: ['SERVICE_ERROR', 'The administration service could not complete the request.']
  });
  const PRIVATE_KEYS = /^(?:email|password|access_?token|refresh_?token|token|service_?key|servicekey)$/i;

  class AdminClientError extends Error {
    constructor(code, message, status = 0) {
      super(message);
      this.name = 'AdminClientError';
      this.code = code;
      this.status = status;
    }
  }

  function publicError(status) {
    const normalizedStatus = PUBLIC_ERRORS[status] ? status : 500;
    const [code, message] = PUBLIC_ERRORS[normalizedStatus];
    return new AdminClientError(code, message, normalizedStatus);
  }

  function sanitizeResult(value) {
    if (Array.isArray(value)) return value.map(sanitizeResult);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !PRIVATE_KEYS.test(key))
      .map(([key, item]) => [key, sanitizeResult(item)]));
  }

  function getErrorStatus(error) {
    return Number(error?.context?.status || error?.status || 500);
  }

  function requireBoolean(value) {
    if (typeof value !== 'boolean') throw publicError(400);
    return value;
  }

  function createSmartKpiAdmin({ auth }) {
    async function invoke(body) {
      const context = auth.getContext();
      if (!context?.active || context.authority !== 'admin') throw publicError(403);
      const generation = auth.getGeneration();
      const client = auth.getClient();
      if (!client?.functions?.invoke) throw publicError(500);

      const { data, error } = await client.functions.invoke('admin-users', { body });
      if (generation !== auth.getGeneration()) {
        throw new AdminClientError('STALE_ADMIN_OPERATION', 'This request belongs to an earlier session.');
      }
      if (error) {
        const status = getErrorStatus(error);
        if (status === 401) {
          try { await auth.signOut(); } catch {}
        }
        throw publicError(status);
      }
      const result = data?.ok === true && Object.hasOwn(data, 'data') ? data.data : data;
      return sanitizeResult(result);
    }

    return Object.freeze({
      listUsers: () => invoke({ action: 'list_users' }),
      createUser: input => invoke({
        action: 'create_user', username: String(input.username || '').trim(),
        password: String(input.password || ''), authority: input.authority,
        teams: [...(input.teams || [])]
      }),
      updateAccess: input => invoke({
        action: 'update_access', userId: input.userId, authority: input.authority,
        teams: [...(input.teams || [])]
      }),
      resetPassword: input => invoke({
        action: 'reset_password', userId: input.userId, password: String(input.password || '')
      }),
      setActive: async input => invoke({
        action: 'set_active', userId: input.userId, isActive: requireBoolean(input.isActive)
      }),
      revokeSessions: input => invoke({ action: 'revoke_sessions', userId: input.userId }),
      createTeam: input => invoke({
        action: 'create_team', teamName: String(input.teamName || '').trim()
      }),
      updateTeam: async input => {
        const body = { action: 'update_team', teamName: String(input.teamName || '').trim() };
        if (Object.hasOwn(input, 'newTeamName')) body.newTeamName = String(input.newTeamName || '').trim();
        if (Object.hasOwn(input, 'sortOrder')) body.sortOrder = Number(input.sortOrder);
        if (Object.hasOwn(input, 'isActive')) body.isActive = requireBoolean(input.isActive);
        return invoke(body);
      }
    });
  }

  function createUnavailableAdmin() {
    const unavailable = () => Promise.reject(publicError(500));
    return Object.freeze({
      listUsers: unavailable, createUser: unavailable, updateAccess: unavailable,
      resetPassword: unavailable, setActive: unavailable, revokeSessions: unavailable,
      createTeam: unavailable, updateTeam: unavailable
    });
  }

  return { createSmartKpiAdmin, createUnavailableAdmin, AdminClientError };
});
