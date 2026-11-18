const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const helpers = require('../supabase/functions/admin-users/handler-helpers.js');

test('allows only the production origin and explicit http loopback ports', () => {
  for (const origin of [
    'https://sornar.github.io',
    'https://smartkpi.vercel.app',
    'http://localhost:3000',
    'http://127.0.0.1:54321'
  ]) assert.equal(helpers.isAllowedOrigin(origin), true, origin);

  for (const origin of [
    '',
    'https://sornar.github.io.evil.example',
    'https://user@sornar.github.io',
    'https://smartkpi.vercel.app.evil.example',
    'https://preview-smartkpi.vercel.app',
    'https://localhost:3000',
    'http://localhost',
    'http://localhost:0',
    'http://localhost:65536',
    'http://127.0.0.1:3000.evil.example'
  ]) assert.equal(helpers.isAllowedOrigin(origin), false, origin);
});

test('extracts only a strict bearer token', () => {
  assert.equal(helpers.extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(helpers.extractBearerToken('bearer token'), 'token');
  for (const value of ['', 'Basic token', 'Bearer', 'Bearer a b', ' Bearer token']) {
    assert.equal(helpers.extractBearerToken(value), '');
  }
});

test('sanitizes list output to the documented public fields', () => {
  assert.deepEqual(helpers.toPublicUser({
    user_id: 'user-id',
    username: 'test.user',
    authority: 'editor',
    is_active: true,
    created_at: '2026-07-11T00:00:00Z',
    email: 'must-not-leak@example.invalid',
    encrypted_password: 'must-not-leak',
    raw_app_meta_data: { role: 'admin' }
  }, ['DATA&REPORT'], '2026-07-11T01:00:00Z'), {
    userId: 'user-id',
    username: 'test.user',
    authority: 'editor',
    isActive: true,
    teams: ['DATA&REPORT'],
    createdAt: '2026-07-11T00:00:00Z',
    lastSignInAt: '2026-07-11T01:00:00Z'
  });
});

test('shared auth-core is byte-for-byte synchronized with browser auth-core', () => {
  const root = fs.readFileSync(path.join(__dirname, '..', 'auth-core.js'), 'utf8');
  const shared = fs.readFileSync(
    path.join(__dirname, '..', 'supabase', 'functions', '_shared', 'auth-core.js'),
    'utf8'
  );
  assert.equal(shared, root);
});

test('edge function source pins dependencies and contains no unsafe logging or wildcard CORS', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'supabase', 'functions', 'admin-users', 'index.ts'),
    'utf8'
  );
  assert.match(source, /npm:\@supabase\/supabase-js@2\.110\.1/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn|error)\s*\(\s*(?:req|body|token|authorization|email|password)/i);
  assert.doesNotMatch(source, /['"]Access-Control-Allow-Origin['"]\s*:\s*['"]\*['"]/);
  assert.doesNotMatch(source, /SUPABASE_SERVICE_ROLE_KEY[^\n]*(?:Response|console)/);
  assert.match(source, /auth\.getUser\((?:token|value)\)/);
  assert.match(source, /authorizeCaller/);
});

test('edge function uses caller RLS authorization and RPC-only protected mutations', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'supabase', 'functions', 'admin-users', 'index.ts'),
    'utf8'
  );
  assert.match(source, /global:\s*\{\s*headers:\s*\{\s*Authorization:/);
  assert.match(source, /callerClient[\s\S]*\.from\('app_users'\)/);
  assert.match(source, /\.range\(from, to\)/);
  assert.match(source, /const PAGE_SIZE = 500/);
  assert.match(source, /'username', 'user_id'/);
  assert.match(source, /'user_id', 'team_name'/);
  assert.doesNotMatch(source, /admin[\s\S]{0,80}\.from\('app_users'\)[\s\S]{0,120}Administrator access/);
  assert.match(source, /createOperations/);
});

test('deployment contract requires handler-owned JWT verification', () => {
  const contract = fs.readFileSync(
    path.join(__dirname, 'edge-function-contract.md'), 'utf8'
  );
  assert.match(contract, /verify_jwt:\s*false/);
  assert.doesNotMatch(contract, /verify_jwt:\s*true/);
});
