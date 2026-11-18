(function exposeAdminValidation(root, factory) {
  const api = factory(root.SmartKpiAuthCore);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SmartKpiAdminValidation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAdminValidation(authCore) {
  const ACTIONS = Object.freeze([
    'list_users',
    'create_user',
    'update_access',
    'reset_password',
    'set_active',
    'revoke_sessions',
    'create_team',
    'update_team'
  ]);
  const AUTHORITIES = Object.freeze(['admin', 'editor', 'viewer']);
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ALLOWED_FIELDS = Object.freeze({
    list_users: Object.freeze(['action']),
    create_user: Object.freeze(['action', 'username', 'password', 'authority', 'teams']),
    update_access: Object.freeze(['action', 'userId', 'authority', 'teams']),
    reset_password: Object.freeze(['action', 'userId', 'password']),
    set_active: Object.freeze(['action', 'userId', 'isActive']),
    revoke_sessions: Object.freeze(['action', 'userId']),
    create_team: Object.freeze(['action', 'teamName']),
    update_team: Object.freeze([
      'action',
      'teamName',
      'newTeamName',
      'sortOrder',
      'isActive'
    ])
  });

  function hasOwn(record, field) {
    return Object.prototype.hasOwnProperty.call(record, field);
  }

  function isPlainRecord(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype === null || prototype === Object.prototype) return true;
    if (Object.getPrototypeOf(prototype) !== null || !hasOwn(prototype, 'constructor')) {
      return false;
    }
    const constructor = prototype.constructor;
    return typeof constructor === 'function' &&
      Function.prototype.toString.call(constructor) ===
        Function.prototype.toString.call(Object);
  }

  function requireRequestObject(body) {
    if (!isPlainRecord(body)) throw new Error('Admin request body must be a plain object.');
  }

  function requireOwnField(body, field) {
    if (!hasOwn(body, field)) throw new Error(`${field} is required as an own field.`);
  }

  function rejectInheritedField(body, field) {
    if (!hasOwn(body, field) && field in body) {
      throw new Error(`${field} must be an own field when provided.`);
    }
  }

  function rejectUnknownFields(body, action) {
    const allowed = ALLOWED_FIELDS[action];
    const unknown = Object.keys(body).find(field => !allowed.includes(field));
    if (unknown) throw new Error('Unknown field for admin action.');
  }

  function requireAuthCore() {
    if (!authCore) throw new Error('Authentication validation is unavailable.');
    return authCore;
  }

  function normalizeTeams(value) {
    if (!Array.isArray(value)) throw new Error('Teams must be an array.');

    const teams = [];
    for (const valueItem of value) {
      if (typeof valueItem !== 'string') {
        throw new Error('Each team name must be text.');
      }
      const teamName = valueItem.trim();
      if (teamName && !teams.includes(teamName)) teams.push(teamName);
    }
    return teams;
  }

  function normalizeUserId(value) {
    const userId = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!UUID_PATTERN.test(userId)) throw new Error('userId must be a valid UUID.');
    return userId;
  }

  function normalizePassword(value) {
    if (typeof value !== 'string') {
      throw new Error('Password must contain at least 12 characters.');
    }
    const result = requireAuthCore().validatePassword(value);
    if (!result.valid) throw new Error(result.message);
    return value;
  }

  function normalizeAuthority(value) {
    if (typeof value !== 'string' || !AUTHORITIES.includes(value)) {
      throw new Error('Invalid authority.');
    }
    return value;
  }

  function normalizeTeamName(value) {
    const teamName = typeof value === 'string' ? value.trim() : '';
    if (!teamName) throw new Error('Team name must not be blank.');
    return teamName;
  }

  function requireAssignedTeam(authority, teams) {
    if (authority !== 'admin' && teams.length === 0) {
      throw new Error('Editor and viewer accounts require at least one team.');
    }
  }

  function normalizeAdminRequest(body) {
    requireRequestObject(body);
    requireOwnField(body, 'action');
    const action = typeof body.action === 'string' ? body.action : '';
    if (!ACTIONS.includes(action)) throw new Error('Unsupported admin action.');
    rejectUnknownFields(body, action);

    if (action === 'list_users') return { action };

    if (action === 'create_user') {
      requireOwnField(body, 'username');
      requireOwnField(body, 'password');
      requireOwnField(body, 'teams');
      rejectInheritedField(body, 'authority');
      const username = requireAuthCore().normalizeUsername(body.username);
      const password = normalizePassword(body.password);
      const authority = hasOwn(body, 'authority')
        ? normalizeAuthority(body.authority)
        : 'editor';
      const teams = normalizeTeams(body.teams);
      requireAssignedTeam(authority, teams);
      return { action, username, password, authority, teams };
    }

    if (action === 'update_access') {
      requireOwnField(body, 'userId');
      requireOwnField(body, 'authority');
      requireOwnField(body, 'teams');
      const userId = normalizeUserId(body.userId);
      const authority = normalizeAuthority(body.authority);
      const teams = normalizeTeams(body.teams);
      requireAssignedTeam(authority, teams);
      return { action, userId, authority, teams };
    }

    if (action === 'reset_password') {
      requireOwnField(body, 'userId');
      requireOwnField(body, 'password');
      return {
        action,
        userId: normalizeUserId(body.userId),
        password: normalizePassword(body.password)
      };
    }

    if (action === 'set_active') {
      requireOwnField(body, 'userId');
      if (!hasOwn(body, 'isActive')) {
        throw new Error('isActive must be provided as an own boolean field.');
      }
      if (typeof body.isActive !== 'boolean') {
        throw new Error('isActive must be a boolean.');
      }
      return {
        action,
        userId: normalizeUserId(body.userId),
        isActive: body.isActive
      };
    }

    if (action === 'revoke_sessions') {
      requireOwnField(body, 'userId');
      return { action, userId: normalizeUserId(body.userId) };
    }

    if (action === 'create_team') {
      requireOwnField(body, 'teamName');
      return { action, teamName: normalizeTeamName(body.teamName) };
    }

    requireOwnField(body, 'teamName');
    const hasNewTeamName = hasOwn(body, 'newTeamName');
    const hasSortOrder = hasOwn(body, 'sortOrder');
    const hasIsActive = hasOwn(body, 'isActive');
    if (!hasNewTeamName && !hasSortOrder && !hasIsActive) {
      throw new Error('update_team requires at least one update field.');
    }

    const normalized = {
      action,
      teamName: normalizeTeamName(body.teamName)
    };
    if (hasNewTeamName) normalized.newTeamName = normalizeTeamName(body.newTeamName);
    if (hasSortOrder) {
      if (!Number.isInteger(body.sortOrder)) throw new Error('sortOrder must be an integer.');
      if (body.sortOrder < -2147483648 || body.sortOrder > 2147483647) {
        throw new Error('sortOrder must be a 32-bit integer.');
      }
      normalized.sortOrder = body.sortOrder;
    }
    if (hasIsActive) {
      if (typeof body.isActive !== 'boolean') throw new Error('isActive must be a boolean.');
      normalized.isActive = body.isActive;
    }
    return normalized;
  }

  return { normalizeAdminRequest };
});
