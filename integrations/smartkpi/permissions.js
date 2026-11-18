(function exposePermissions(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SmartKpiPermissions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createPermissions() {
  const AUTHORITIES = new Set(['admin', 'editor', 'viewer']);

  function getCapabilities(profile, assignedTeams) {
    const active = Boolean(profile?.is_active && AUTHORITIES.has(profile.authority));
    const authority = active ? profile.authority : 'none';
    const teams = Object.freeze(active ? [...new Set(assignedTeams || [])] : []);
    return Object.freeze({
      username: profile?.username || '',
      authority,
      active,
      teams,
      canManageUsers: authority === 'admin',
      canCreateKpis: authority === 'admin' || authority === 'editor',
      canEditKpis: authority === 'admin' || authority === 'editor',
      canDeleteKpis: authority === 'admin' || authority === 'editor'
    });
  }

  function canAccessTeam(context, teamName) {
    return Boolean(context?.active) &&
      (context.allTeams || context.authority === 'admin' || context.teams.includes(teamName));
  }

  function canWriteTeam(context, teamName) {
    return canAccessTeam(context, teamName) &&
      (context.canEditKpis || context.authority === 'admin' || context.authority === 'editor');
  }

  return { getCapabilities, canAccessTeam, canWriteTeam };
});
