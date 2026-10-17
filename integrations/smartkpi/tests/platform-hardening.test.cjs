const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Edge Function prefers current publishable and secret key dictionaries with legacy fallback', () => {
  const source = read('supabase/functions/admin-users/index.ts');
  assert.match(source, /SUPABASE_PUBLISHABLE_KEYS/);
  assert.match(source, /SUPABASE_SECRET_KEYS/);
  assert.match(source, /SUPABASE_ANON_KEY/);
  assert.match(source, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(source, /readNamedKey/);
});

test('database hardening migration fixes mutable search_path and public SECURITY DEFINER execution', () => {
  const migrationPath = path.join(root, 'supabase/migrations/20260711065541_security_and_audit_hardening.sql');
  assert.equal(fs.existsSync(migrationPath), true, 'hardening migration is required');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /set search_path\s*=\s*''/i);
  assert.match(sql, /new\.created_at\s*:=\s*old\.created_at/i);
  assert.match(sql, /new\.updated_at\s*:=\s*now\(\)/i);
  assert.match(sql, /revoke execute on function public\.rls_auto_enable\(\)\s+from public, anon, authenticated/i);
});

test('PM serves only the new session adapter with same-origin connections', () => {
 const assets=fs.readFileSync(path.resolve(root,'../../server/kpi-assets.ts'),'utf8');
 assert.match(assets,/pm-auth.js/);assert.match(assets,/connect-src 'self';/);
 assert.doesNotMatch(assets,/publishableKey|supabase.co|auth-client.js/);
});

test('static deployment contains no orphan Next.js entry points', () => {
  assert.equal(fs.existsSync(path.join(root, 'middleware.ts')), false);
  assert.equal(fs.existsSync(path.join(root, 'page.tsx')), false);
});

test('migration versions are unique and preserve dependency order for fresh and linked deployments', () => {
  const migrationDir = path.join(root, 'supabase/migrations');
  const files = fs.readdirSync(migrationDir).filter(file => file.endsWith('.sql')).sort();
  const versions = files.map(file => file.split('_', 1)[0]);
  assert.equal(new Set(versions).size, versions.length, 'every migration requires a unique version prefix');

  const expected = [
    '20260711000445_authenticated_team_editing.sql',
    '20260711000904_add_user_team_access_team_index.sql',
    '20260711010450_admin_mutation_rpcs.sql',
    '20260711065541_security_and_audit_hardening.sql',
    '20260924130000_data_api_privilege_hardening.sql',
  ];
  assert.deepEqual(files, expected);
});

test('Supabase configuration keeps the privileged admin function on handler-owned authentication', () => {
  const configPath = path.join(root, 'supabase/config.toml');
  assert.equal(fs.existsSync(configPath), true, 'supabase/config.toml is required');
  const config = fs.readFileSync(configPath, 'utf8');
  assert.match(config, /\[functions\.admin-users\][\s\S]*verify_jwt\s*=\s*false/i);
});
