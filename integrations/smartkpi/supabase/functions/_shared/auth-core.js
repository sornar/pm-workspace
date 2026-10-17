(function exposeAuthCore(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SmartKpiAuthCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAuthCore() {
  const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/;
  const AUTH_EMAIL_DOMAIN = 'cpf.co.th';

  function normalizeUsername(value) {
    const username = String(value || '').trim().toLowerCase();
    if (username.length < 3 || username.length > 64) {
      throw new Error('Username must contain 3 to 64 characters.');
    }
    if (!USERNAME_PATTERN.test(username)) {
      throw new Error('Username may use lowercase letters, numbers, dot, underscore, and hyphen.');
    }
    return username;
  }

  function usernameToAuthEmail(value) {
    return `${normalizeUsername(value)}@${AUTH_EMAIL_DOMAIN}`;
  }

  function validatePassword(value) {
    return String(value || '').length >= 12
      ? { valid: true, message: '' }
      : { valid: false, message: 'Password must contain at least 12 characters.' };
  }

  function toPublicAuthError(error) {
    const message = String(error?.message || error || '').toLowerCase();
    const isNetworkFailure = error instanceof TypeError ||
      /failed to fetch|network|load failed|connection|timeout/.test(message);

    return isNetworkFailure
      ? 'Unable to reach the sign-in service. Try again.'
      : 'Sign-in failed. Check your username and password.';
  }

  return { normalizeUsername, usernameToAuthEmail, validatePassword, toPublicAuthError };
});
