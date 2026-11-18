const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getCapabilities,
  canAccessTeam,
  canWriteTeam
} = require('../permissions.js');

test('admin can read and write every team', () => {
  const context = getCapabilities(
    { username: 'example.admin', authority: 'admin', is_active: true },
    []
  );
  assert.equal(canAccessTeam(context, 'DATA&REPORT'), true);
  assert.equal(canWriteTeam(context, 'DEMAND&SUPPLY'), true);
  assert.equal(context.canManageUsers, true);
});

test('editor is restricted to assigned teams', () => {
  const context = getCapabilities(
    { username: 'editor', authority: 'editor', is_active: true },
    ['DATA&REPORT']
  );
  assert.equal(canAccessTeam(context, 'DATA&REPORT'), true);
  assert.equal(canWriteTeam(context, 'DATA&REPORT'), true);
  assert.equal(canAccessTeam(context, 'DEMAND&SUPPLY'), false);
});

test('editor cannot move a KPI to an unassigned team', () => {
  const context = getCapabilities(
    { username: 'editor', authority: 'editor', is_active: true },
    ['DATA&REPORT']
  );
  assert.equal(canWriteTeam(context, 'MASTER&ORDER ALLOCATION'), false);
});

test('viewer cannot write and inactive user has no access', () => {
  const viewer = getCapabilities(
    { username: 'viewer', authority: 'viewer', is_active: true },
    ['DATA&REPORT']
  );
  const inactive = getCapabilities(
    { username: 'disabled', authority: 'editor', is_active: false },
    ['DATA&REPORT']
  );
  assert.equal(canAccessTeam(viewer, 'DATA&REPORT'), true);
  assert.equal(canWriteTeam(viewer, 'DATA&REPORT'), false);
  assert.equal(canAccessTeam(inactive, 'DATA&REPORT'), false);
});

test('unknown active authority has no access', () => {
  const context = getCapabilities(
    { username: 'intruder', authority: 'owner', is_active: true },
    ['DATA&REPORT']
  );
  assert.equal(context.active, false);
  assert.equal(context.authority, 'none');
  assert.equal(canAccessTeam(context, 'DATA&REPORT'), false);
  assert.equal(canWriteTeam(context, 'DATA&REPORT'), false);
});

test('assigned teams cannot be mutated through capability context', () => {
  const context = getCapabilities(
    { username: 'viewer', authority: 'viewer', is_active: true },
    ['DATA&REPORT']
  );
  assert.deepEqual(context.teams, ['DATA&REPORT']);
  assert.equal(Object.isFrozen(context.teams), true);
  assert.throws(() => context.teams.push('DEMAND&SUPPLY'), TypeError);
  assert.equal(canAccessTeam(context, 'DEMAND&SUPPLY'), false);
});
