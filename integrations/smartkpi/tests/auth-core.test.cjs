const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeUsername,
  usernameToAuthEmail,
  validatePassword,
  toPublicAuthError
} = require('../auth-core.js');

test('normalizes the approved username format', () => {
  assert.equal(normalizeUsername('  Example.Member  '), 'example.member');
  assert.throws(() => normalizeUsername('ab'), /3 to 64/);
  assert.throws(() => normalizeUsername('example member'), /letters, numbers/);
});

test('maps username to the CPF authentication email', () => {
  assert.equal(
    usernameToAuthEmail('example.member'),
    'example.member@cpf.co.th'
  );
});

test('requires a strong initial or reset password', () => {
  assert.deepEqual(validatePassword('short'), {
    valid: false,
    message: 'Password must contain at least 12 characters.'
  });
  assert.deepEqual(validatePassword('LongEnoughPassword1!'), {
    valid: true,
    message: ''
  });
});

test('returns one generic sign-in message for account and credential failures', () => {
  const genericMessage = 'Sign-in failed. Check your username and password.';

  assert.equal(toPublicAuthError(new Error('Invalid login credentials')), genericMessage);
  assert.equal(toPublicAuthError(new Error('User not found')), genericMessage);
  assert.equal(toPublicAuthError(new Error('Email not confirmed')), genericMessage);
});

test('returns a retry message for network failures without leaking backend details', () => {
  assert.equal(
    toPublicAuthError(new TypeError('Failed to fetch https://internal.example/auth')),
    'Unable to reach the sign-in service. Try again.'
  );
});
