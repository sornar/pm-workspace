(function exposeAdminHelpers(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SmartKpiAdminHelpers = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAdminHelpers() {
  const PRODUCTION_ORIGINS = new Set([
    'https://sornar.github.io',
    'https://smartkpi.vercel.app'
  ]);
  const LOOPBACK_PATTERN = /^http:\/\/(localhost|127\.0\.0\.1):(\d{1,5})$/;

  function isAllowedOrigin(origin) {
    if (PRODUCTION_ORIGINS.has(origin)) return true;
    const match = typeof origin === 'string' ? LOOPBACK_PATTERN.exec(origin) : null;
    if (!match) return false;
    const port = Number(match[2]);
    return port >= 1 && port <= 65535;
  }

  function extractBearerToken(value) {
    if (typeof value !== 'string') return '';
    const match = /^Bearer ([^\s]+)$/i.exec(value);
    return match ? match[1] : '';
  }

  function toPublicUser(profile, teams, lastSignInAt) {
    return {
      userId: profile.user_id,
      username: profile.username,
      authority: profile.authority,
      isActive: profile.is_active,
      teams: Array.isArray(teams) ? [...teams] : [],
      createdAt: profile.created_at,
      lastSignInAt: lastSignInAt || null
    };
  }

  return { isAllowedOrigin, extractBearerToken, toPublicUser };
});
