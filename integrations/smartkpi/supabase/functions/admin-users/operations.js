(function exposeAdminOperations(root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(
    root.SmartKpiAdminHelpers || (commonJs ? require('./handler-helpers.js') : null),
    root.SmartKpiAuthCore || (commonJs ? require('../_shared/auth-core.js') : null)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SmartKpiAdminOperations = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createModule(helpers, authCore) {
  class OperationError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  function mapDependencyError(error, fallback) {
    const message = String(error?.message || '');
    if (error?.code === 'SK400') return new OperationError(400, 'The requested access configuration is invalid.');
    if (error?.code === 'SK403') return new OperationError(403, 'Administrator access is required.');
    if (error?.code === 'SK404') return new OperationError(404, 'The requested record was not found.');
    if (error?.code === 'SK409') return new OperationError(409, 'The requested change conflicts with access safeguards.');
    if (error?.code === '23505' || /duplicate|already exists/i.test(message)) {
      return new OperationError(409, 'The requested value already exists.');
    }
    if (/not found/i.test(message)) return new OperationError(404, 'The requested record was not found.');
    if (/last active|only active team|cannot be deactivated/i.test(message)) {
      return new OperationError(409, 'The requested change conflicts with access safeguards.');
    }
    if (/authority|username|team array|assigned team|must be active|nonblank/i.test(message)) {
      return new OperationError(400, 'The requested access configuration is invalid.');
    }
    return new OperationError(500, fallback);
  }

  async function authorizeCaller(token, adapter) {
    let identity;
    try { identity = await adapter.getIdentity(token); }
    catch (error) {
      if ([400, 401, 403].includes(error?.status)) throw new OperationError(401, 'Authentication is required.');
      throw new OperationError(500, 'Authentication service is unavailable.');
    }
    if (!identity) throw new OperationError(401, 'Authentication is required.');
    let profile;
    try { profile = await adapter.getCallerProfile(identity.id); }
    catch { throw new OperationError(500, 'Unable to verify administrator access.'); }
    // RLS hides the profile when private.is_active_session() rejects the JWT session.
    if (!profile) throw new OperationError(401, 'Authentication is required.');
    if (!profile.is_active || profile.authority !== 'admin') {
      throw new OperationError(403, 'Administrator access is required.');
    }
    return identity.id;
  }

  async function paginateRows(fetchPage, pageSize = 500) {
    const rows = [];
    for (let offset = 0; ; offset += pageSize) {
      const page = await fetchPage(offset, offset + pageSize - 1);
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  }

  function createOperations(adapter) {
    async function requireTarget(userId) {
      let target;
      try { target = await adapter.getTargetProfile(userId); }
      catch { throw new OperationError(500, 'Unable to load the user.'); }
      if (!target) throw new OperationError(404, 'User was not found.');
      return target;
    }

    function protectRoot(actorId, target) {
      if (target.username === 'arsa.sor' && actorId !== target.user_id) {
        throw new OperationError(403, 'Administrator access is required.');
      }
    }

    async function callRpc(name, args, message) {
      try { return await adapter.rpc(name, args); }
      catch (error) { throw mapDependencyError(error, message); }
    }

    async function listUsers() {
      let profiles, assignments, authUsers;
      try {
        [profiles, assignments, authUsers] = await Promise.all([
          adapter.listProfiles(), adapter.listAssignments(), adapter.listAuthUsers()
        ]);
      } catch { throw new OperationError(500, 'Unable to list users.'); }
      const teams = new Map();
      for (const row of assignments) {
        const values = teams.get(row.user_id) || [];
        values.push(row.team_name);
        teams.set(row.user_id, values);
      }
      const lastSignIn = new Map(authUsers.map(user => [user.id, user.last_sign_in_at]));
      return profiles.map(profile => helpers.toPublicUser(
        profile, teams.get(profile.user_id) || [], lastSignIn.get(profile.user_id)
      ));
    }

    async function createUser(actorId, input) {
      let user;
      try {
        user = await adapter.createAuthUser({
          email: authCore.usernameToAuthEmail(input.username),
          password: input.password,
          email_confirm: true
        });
      } catch (error) { throw mapDependencyError(error, 'Unable to create the user.'); }
      try {
        await adapter.rpc('admin_create_app_user', {
          p_actor_id: actorId, p_user_id: user.id, p_username: input.username,
          p_authority: input.authority, p_teams: input.teams
        });
      } catch (error) {
        try { await adapter.deleteAuthUser(user.id); }
        catch { throw new OperationError(500, 'Unable to create the user; administrator review is required.'); }
        throw mapDependencyError(error, 'Unable to create the user.');
      }
      return { userId: user.id, username: input.username, authority: input.authority,
        isActive: true, teams: [...input.teams] };
    }

    async function resetPassword(actorId, input) {
      const target = await requireTarget(input.userId);
      protectRoot(actorId, target);
      async function revokeWithRetry() {
        let lastError;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try { await adapter.rpc('admin_revoke_user_sessions', { p_actor_id: actorId, p_user_id: input.userId }); return; }
          catch (error) { lastError = error; }
        }
        throw lastError;
      }
      try { await revokeWithRetry(); }
      catch { throw new OperationError(500, 'Unable to revoke sessions before changing the password.'); }
      try { await adapter.updateAuthPassword(input.userId, input.password); }
      catch { throw new OperationError(500, 'Unable to reset the password.'); }
      try {
        await revokeWithRetry();
      } catch {
        try {
          await adapter.rpc('admin_set_user_active', {
            p_actor_id: actorId, p_user_id: input.userId, p_is_active: false
          });
        } catch { /* Last-admin protection may make fail-closed deactivation unavailable. */ }
        throw new OperationError(500, 'Password changed but session cleanup requires administrator review.');
      }
      return { userId: input.userId, sessionsRevoked: true };
    }

    async function dispatch(actorId, input) {
      if (input.action === 'list_users') return listUsers();
      if (input.action === 'create_user') return createUser(actorId, input);
      if (input.action === 'update_access') {
        await callRpc('admin_update_user_access', {
          p_actor_id: actorId, p_user_id: input.userId,
          p_authority: input.authority, p_teams: input.teams
        }, 'Unable to update access.');
        return { userId: input.userId, authority: input.authority, teams: [...input.teams] };
      }
      if (input.action === 'reset_password') return resetPassword(actorId, input);
      if (input.action === 'set_active') {
        await callRpc('admin_set_user_active', {
          p_actor_id: actorId, p_user_id: input.userId, p_is_active: input.isActive
        }, 'Unable to update the user status.');
        return { userId: input.userId, isActive: input.isActive,
          sessionsRevoked: !input.isActive };
      }
      if (input.action === 'revoke_sessions') {
        const target = await requireTarget(input.userId);
        protectRoot(actorId, target);
        await callRpc('admin_revoke_user_sessions', {
          p_actor_id: actorId, p_user_id: input.userId
        }, 'Unable to revoke user sessions.');
        return { userId: input.userId, sessionsRevoked: true };
      }
      if (input.action === 'create_team') {
        await callRpc('admin_create_team', { p_actor_id: actorId, p_team_name: input.teamName }, 'Unable to create the team.');
        return { teamName: input.teamName, isActive: true };
      }
      if (input.action === 'update_team') {
        return callRpc('admin_update_team', {
          p_actor_id: actorId, p_current_name: input.teamName,
          p_new_name: input.newTeamName ?? null, p_sort_order: input.sortOrder ?? null,
          p_is_active: input.isActive ?? null
        }, 'Unable to update the team.');
      }
      throw new OperationError(400, 'Unsupported admin action.');
    }

    return { dispatch };
  }

  return { createOperations, authorizeCaller, paginateRows, OperationError };
});
