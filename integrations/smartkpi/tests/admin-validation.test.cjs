const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

require('../auth-core.js');
const {
  normalizeAdminRequest
} = require('../supabase/functions/admin-users/validation.js');

const USER_ID = '00000000-0000-0000-0000-000000000001';
const SYNTHETIC_PASSWORD = ['Synthetic', 'Pass', '12!'].join('');

function withInheritedField(field, value, callback) {
  const previous = Object.getOwnPropertyDescriptor(Object.prototype, field);
  Object.defineProperty(Object.prototype, field, {
    configurable: true,
    value
  });
  try {
    callback();
  } finally {
    if (previous) Object.defineProperty(Object.prototype, field, previous);
    else delete Object.prototype[field];
  }
}

test('rejects a missing, non-object, or array request body', () => {
  assert.throws(() => normalizeAdminRequest(null), /object/i);
  assert.throws(() => normalizeAdminRequest('list_users'), /object/i);
  assert.throws(() => normalizeAdminRequest([]), /object/i);
  assert.throws(() => normalizeAdminRequest(new Date()), /plain object/i);
  assert.throws(
    () => normalizeAdminRequest(Object.create({ action: 'list_users' })),
    /plain object/i
  );
});

test('accepts a null-prototype record with an own action', () => {
  const body = Object.create(null);
  body.action = 'list_users';
  assert.deepEqual(normalizeAdminRequest(body), { action: 'list_users' });
});

test('never accepts an inherited action', () => {
  withInheritedField('action', 'list_users', () => {
    assert.throws(() => normalizeAdminRequest({}), /action/i);
  });
});

test('normalizes list_users to its closed request shape', () => {
  assert.deepEqual(normalizeAdminRequest({ action: 'list_users' }), {
    action: 'list_users'
  });
  assert.throws(
    () => normalizeAdminRequest({ action: 'list_users', unexpected: true }),
    /unknown field/i
  );
});

test('normalizes a new editor with exact case-sensitive team names', () => {
  const result = normalizeAdminRequest({
    action: 'create_user',
    username: '  Data.Editor ',
    password: SYNTHETIC_PASSWORD,
    authority: 'editor',
    teams: [' DATA&REPORT ', '', 'DATA&REPORT', 'data&report']
  });

  assert.equal(result.action, 'create_user');
  assert.equal(result.username, 'data.editor');
  assert.equal(result.password.length, SYNTHETIC_PASSWORD.length);
  assert.equal(result.authority, 'editor');
  assert.deepEqual(result.teams, ['DATA&REPORT', 'data&report']);
});

test('rejects invalid create_user input and unknown fields', () => {
  const valid = {
    action: 'create_user',
    username: 'user.one',
    password: SYNTHETIC_PASSWORD,
    authority: 'editor',
    teams: ['DATA&REPORT']
  };

  assert.throws(
    () => normalizeAdminRequest({ ...valid, username: 'bad user' }),
    /username|letters, numbers/i
  );
  assert.throws(
    () => normalizeAdminRequest({ ...valid, password: 'short' }),
    /12 characters/i
  );
  assert.throws(
    () => normalizeAdminRequest({ ...valid, authority: 'owner' }),
    /authority/i
  );
  assert.throws(
    () => normalizeAdminRequest({ ...valid, teams: [] }),
    /at least one team/i
  );
  assert.throws(
    () => normalizeAdminRequest({ ...valid, extra: 'nope' }),
    /unknown field/i
  );
});

test('create_user defaults only a truly omitted authority and requires own teams', () => {
  const result = normalizeAdminRequest({
    action: 'create_user',
    username: 'default.editor',
    password: SYNTHETIC_PASSWORD,
    teams: ['DATA&REPORT']
  });
  assert.equal(result.authority, 'editor');

  for (const authority of [null, false, '']) {
    assert.throws(() => normalizeAdminRequest({
      action: 'create_user',
      username: 'invalid.authority',
      password: SYNTHETIC_PASSWORD,
      authority,
      teams: ['DATA&REPORT']
    }), /authority/i);
  }
  for (const authority of [['admin'], { toString: () => 'admin' }, 123]) {
    assert.throws(() => normalizeAdminRequest({
      action: 'create_user',
      username: 'typed.authority',
      password: SYNTHETIC_PASSWORD,
      authority,
      teams: []
    }), /authority/i);
  }

  assert.throws(() => normalizeAdminRequest({
    action: 'create_user',
    username: 'admin.without.teams',
    password: SYNTHETIC_PASSWORD,
    authority: 'admin'
  }), /teams/i);
});

test('allows an admin without team assignments', () => {
  const result = normalizeAdminRequest({
    action: 'create_user',
    username: 'global.admin',
    password: SYNTHETIC_PASSWORD,
    authority: 'admin',
    teams: []
  });

  assert.equal(result.authority, 'admin');
  assert.deepEqual(result.teams, []);
});

test('normalizes update_access and requires a shaped user id', () => {
  assert.deepEqual(normalizeAdminRequest({
    action: 'update_access',
    userId: USER_ID.toUpperCase(),
    authority: 'viewer',
    teams: ['DEMAND&SUPPLY', 'DEMAND&SUPPLY']
  }), {
    action: 'update_access',
    userId: USER_ID,
    authority: 'viewer',
    teams: ['DEMAND&SUPPLY']
  });

  assert.throws(() => normalizeAdminRequest({
    action: 'update_access',
    userId: 'not-a-uuid',
    authority: 'admin',
    teams: []
  }), /userId|UUID/i);
});

test('update_access requires own authority and teams for full replacement', () => {
  assert.throws(() => normalizeAdminRequest({
    action: 'update_access',
    userId: USER_ID,
    teams: ['DATA&REPORT']
  }), /authority/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'update_access',
    userId: USER_ID,
    authority: 'admin'
  }), /teams/i);
  for (const authority of [['admin'], { toString: () => 'admin' }, 123]) {
    assert.throws(() => normalizeAdminRequest({
      action: 'update_access',
      userId: USER_ID,
      authority,
      teams: []
    }), /authority/i);
  }
  withInheritedField('authority', 'admin', () => {
    assert.throws(() => normalizeAdminRequest({
      action: 'update_access',
      userId: USER_ID,
      teams: []
    }), /authority/i);
  });
  withInheritedField('teams', ['DATA&REPORT'], () => {
    assert.throws(() => normalizeAdminRequest({
      action: 'update_access',
      userId: USER_ID,
      authority: 'viewer'
    }), /teams/i);
  });
});

test('rejects explicitly undefined teams instead of defaulting to empty', () => {
  assert.throws(() => normalizeAdminRequest({
    action: 'create_user',
    username: 'admin.undefined.teams',
    password: SYNTHETIC_PASSWORD,
    authority: 'admin',
    teams: undefined
  }), /array/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'update_access',
    userId: USER_ID,
    authority: 'admin',
    teams: undefined
  }), /array/i);
});

test('validates reset_password without exposing its value in test output', () => {
  const result = normalizeAdminRequest({
    action: 'reset_password',
    userId: USER_ID,
    password: SYNTHETIC_PASSWORD
  });

  assert.equal(result.action, 'reset_password');
  assert.equal(result.userId, USER_ID);
  assert.equal(result.password.length, SYNTHETIC_PASSWORD.length);
  assert.throws(() => normalizeAdminRequest({
    action: 'reset_password',
    userId: USER_ID,
    password: 'short'
  }), /12 characters/i);
});

test('requires explicit booleans for set_active', () => {
  assert.deepEqual(normalizeAdminRequest({
    action: 'set_active',
    userId: USER_ID,
    isActive: false
  }), {
    action: 'set_active',
    userId: USER_ID,
    isActive: false
  });

  assert.throws(() => normalizeAdminRequest({
    action: 'set_active',
    userId: USER_ID,
    isActive: 'false'
  }), /boolean/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'set_active',
    userId: USER_ID
  }), /boolean/i);
});

test('normalizes revoke_sessions with only a valid user id', () => {
  assert.deepEqual(normalizeAdminRequest({
    action: 'revoke_sessions',
    userId: USER_ID
  }), {
    action: 'revoke_sessions',
    userId: USER_ID
  });
  assert.throws(() => normalizeAdminRequest({
    action: 'revoke_sessions',
    userId: ''
  }), /userId|UUID/i);
});

test('normalizes a nonblank create_team name without rewriting display text', () => {
  assert.deepEqual(normalizeAdminRequest({
    action: 'create_team',
    teamName: '  MASTER&ORDER ALLOCATION  '
  }), {
    action: 'create_team',
    teamName: 'MASTER&ORDER ALLOCATION'
  });
  assert.throws(() => normalizeAdminRequest({
    action: 'create_team',
    teamName: '   '
  }), /team name/i);
});

test('normalizes update_team rename, ordering, and active-state fields', () => {
  assert.deepEqual(normalizeAdminRequest({
    action: 'update_team',
    teamName: ' DATA&REPORT ',
    newTeamName: ' DATA & REPORT ',
    sortOrder: 15,
    isActive: true
  }), {
    action: 'update_team',
    teamName: 'DATA&REPORT',
    newTeamName: 'DATA & REPORT',
    sortOrder: 15,
    isActive: true
  });

  assert.throws(() => normalizeAdminRequest({
    action: 'update_team',
    teamName: 'DATA&REPORT'
  }), /at least one update/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'update_team',
    teamName: 'DATA&REPORT',
    newTeamName: '   '
  }), /team name/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'update_team',
    teamName: 'DATA&REPORT',
    sortOrder: 1.5
  }), /integer/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'update_team',
    teamName: 'DATA&REPORT',
    sortOrder: 2147483648
  }), /32-bit integer/i);
  assert.throws(() => normalizeAdminRequest({
    action: 'update_team',
    teamName: 'DATA&REPORT',
    isActive: 1
  }), /boolean/i);
});

test('rejects unsupported actions and action-specific unknown fields', () => {
  assert.throws(
    () => normalizeAdminRequest({ action: 'delete_everything' }),
    /unsupported admin action/i
  );
  assert.throws(
    () => normalizeAdminRequest({
      action: 'revoke_sessions',
      userId: USER_ID,
      authority: 'admin'
    }),
    error => error.message === 'Unknown field for admin action.'
  );
});

test('documents that auth-core must load before validation.js', () => {
  const authSource = fs.readFileSync(
    require.resolve('../auth-core.js'),
    'utf8'
  );
  const validationSource = fs.readFileSync(
    require.resolve('../supabase/functions/admin-users/validation.js'),
    'utf8'
  );

  const correctOrder = {};
  vm.createContext(correctOrder);
  vm.runInContext(authSource, correctOrder, { filename: 'auth-core.js' });
  vm.runInContext(validationSource, correctOrder, { filename: 'validation.js' });
  const normalized = correctOrder.SmartKpiAdminValidation.normalizeAdminRequest({
    action: 'create_user',
    username: 'ordered.load',
    password: SYNTHETIC_PASSWORD,
    authority: 'admin',
    teams: []
  });
  assert.equal(normalized.username, 'ordered.load');

  const reverseOrder = {};
  vm.createContext(reverseOrder);
  vm.runInContext(validationSource, reverseOrder, { filename: 'validation.js' });
  vm.runInContext(authSource, reverseOrder, { filename: 'auth-core.js' });
  assert.throws(() => reverseOrder.SmartKpiAdminValidation.normalizeAdminRequest({
    action: 'create_user',
    username: 'reverse.load',
    password: SYNTHETIC_PASSWORD,
    authority: 'admin',
    teams: []
  }), /authentication validation is unavailable/i);
});
