const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../supabase/migrations/20260711010450_admin_mutation_rpcs.sql'), 'utf8');
const names = ['admin_create_app_user', 'admin_update_user_access', 'admin_set_user_active', 'admin_create_team', 'admin_update_team'];

test('defines collision-safe fixed-search-path service-only security definer RPCs', () => {
  for (const name of names) {
    assert.match(source, new RegExp(`function public\\.${name}\\(`));
  }
  assert.equal((source.match(/create or replace function/gi) || []).length, 1);
  assert.match(source, /create or replace function public\.admin_revoke_user_sessions\(p_actor_id uuid, p_user_id uuid\)/i);
  assert.equal((source.match(/security definer/g) || []).length >= 6, true);
  assert.equal((source.match(/set search_path = ''/g) || []).length >= 6, true);
  for (const name of names) {
    assert.match(source, new RegExp(`revoke all on function public\\.${name}[\\s\\S]*?from public, anon, authenticated, service_role`));
    assert.match(source, new RegExp(`grant execute on function public\\.${name}[\\s\\S]*?to service_role`));
  }
});

test('all mutation RPCs share the advisory lock and actor guard', () => {
  assert.equal((source.match(/pg_advisory_xact_lock/g) || []).length, 6);
  assert.equal((source.match(/private\.admin_assert_actor\(p_actor_id\)/g) || []).length, 6);
});

test('RPC source contains last-admin, active-team, distinct-array, session and FK-cascade invariants', () => {
  assert.match(source, /cardinality\(v_teams\)[\s\S]*count\(distinct/i);
  assert.match(source, /authority = 'admin'[\s\S]*is_active/i);
  assert.match(source, /delete from auth\.sessions/i);
  assert.match(source, /only active team/i);
  assert.match(source, /update public\.teams[\s\S]*team_name = v_new_name/i);
  assert.match(source, /p_authority is null or p_authority not in/i);
  assert.match(source, /p_is_active and v_target\.authority <> 'admin'[\s\S]*user_team_access/i);
  assert.match(source, /v_target\.username = 'arsa\.sor'[\s\S]*root administrator/i);
  assert.match(source, /returns jsonb[\s\S]*p_new_name is null[\s\S]*jsonb_build_object/i);
  assert.match(source, /errcode = 'SK40[0349]'/i);
  assert.match(source, /admin_revoke_user_sessions[\s\S]*for update[\s\S]*username = 'arsa\.sor'[\s\S]*delete from auth\.sessions/i);
  for (const name of ['admin_assert_actor', ...names, 'admin_revoke_user_sessions']) {
    assert.match(source, new RegExp(`alter function (?:private|public)\\.${name}\\([\\s\\S]*? owner to postgres`, 'i'));
  }
});
