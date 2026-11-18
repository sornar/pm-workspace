-- PRE-MIGRATION RED EVIDENCE (documentation only; do not run after migration)
--
-- begin;
-- set local role anon;
-- select count(*) as visible_rows_before_auth_migration from public.kpis;
-- rollback;
--
-- Captured result on 2026-07-11: 0 visible rows. An anon INSERT failed
-- with SQLSTATE 42501. The executable checks below are post-migration probes.

-- POST-MIGRATION: anon must have no table privileges. Both statements must
-- therefore raise SQLSTATE 42501; catching that exact state makes the script
-- fail if either operation unexpectedly succeeds.
begin;
set local role anon;
do $anon_select_probe$
begin
  begin
    perform count(*) from public.kpis;
    raise exception 'anon SELECT unexpectedly succeeded';
  exception
    when sqlstate '42501' then
      raise notice 'PASS: anon SELECT rejected with SQLSTATE 42501';
  end;
end;
$anon_select_probe$;
rollback;

begin;
set local role anon;
do $anon_insert_probe$
begin
  begin
    insert into public.kpis (
      id,
      name,
      owner,
      team,
      target,
      actual,
      unit,
      start_date,
      end_date,
      smart,
      sort_order,
      rating_grade,
      midyear_comment,
      yearend_comment,
      rating_criteria,
      rating_justification
    )
    values (
      -9223372036854775808,
      'RLS probe',
      'probe',
      'MASTER&ORDER ALLOCATION',
      1,
      0,
      'count',
      current_date,
      current_date,
      '{}'::json,
      0,
      3,
      '',
      '',
      '{"rating2Min":70,"rating3Min":100,"rating4Min":110,"rating5Min":125}'::json,
      ''
    );

    raise exception 'anon INSERT unexpectedly succeeded';
  exception
    when sqlstate '42501' then
      raise notice 'PASS: anon INSERT rejected with SQLSTATE 42501';
  end;
end;
$anon_insert_probe$;
rollback;

-- POST-MIGRATION: executable schema, data, grant, policy, trigger, and FK
-- assertions. Run with the migration-owner/database-administration role.
-- The transaction is read-only in effect and always rolls back.
begin;
do $assert$
declare
  actual_ids bigint[];
  mismatch_count integer;
begin
  if to_regclass('public.teams') is null
     or to_regclass('public.app_users') is null
     or to_regclass('public.user_team_access') is null
     or to_regclass('public.kpis') is null then
    raise exception 'Schema assertion failed: required table is missing';
  end if;

  if (select count(*) from public.kpis) <> 20 then
    raise exception 'KPI count assertion failed: expected 20';
  end if;

  if (select count(*) from public.kpis
      where team = 'MASTER&ORDER ALLOCATION') <> 20
     or (select count(*) from public.kpis
         where team = 'Order Management') <> 0
     or exists (
       select 1
       from public.kpis
       where team <> 'MASTER&ORDER ALLOCATION'
     ) then
    raise exception 'KPI team distribution assertion failed';
  end if;

  select array_agg(id order by id)
  into actual_ids
  from public.kpis;

  if actual_ids is distinct from array[
    1774095467573,
    1774095467574,
    1774095467575,
    1774095467576,
    1774095467577,
    1774095467578,
    1774095467579,
    1774095467580,
    1774095467581,
    1774095467582,
    1774095467583,
    1774095467584,
    1774095467585,
    1774095467586,
    1774095467587,
    1774095467588,
    1774095467589,
    1774095467590,
    1774095467591,
    1774095467592
  ]::bigint[] then
    raise exception 'KPI ID preservation assertion failed';
  end if;

  if (
    select count(*)
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('teams', 'app_users', 'user_team_access', 'kpis')
      and c.relrowsecurity
  ) <> 4 then
    raise exception 'RLS assertion failed: all four tables must have RLS enabled';
  end if;

  if exists (
    select 1
    from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('teams', 'app_users', 'user_team_access', 'kpis')
      and grantee = 'anon'
  ) then
    raise exception 'Grant assertion failed: anon has an unexpected table grant';
  end if;

  with expected(table_name, grantee, privilege_type) as (
    values
      ('app_users', 'authenticated', 'SELECT'),
      ('teams', 'authenticated', 'SELECT'),
      ('user_team_access', 'authenticated', 'SELECT'),
      ('kpis', 'authenticated', 'DELETE'),
      ('kpis', 'authenticated', 'INSERT'),
      ('kpis', 'authenticated', 'SELECT'),
      ('kpis', 'authenticated', 'UPDATE'),
      ('app_users', 'service_role', 'DELETE'),
      ('app_users', 'service_role', 'INSERT'),
      ('app_users', 'service_role', 'SELECT'),
      ('app_users', 'service_role', 'UPDATE'),
      ('teams', 'service_role', 'DELETE'),
      ('teams', 'service_role', 'INSERT'),
      ('teams', 'service_role', 'SELECT'),
      ('teams', 'service_role', 'UPDATE'),
      ('user_team_access', 'service_role', 'DELETE'),
      ('user_team_access', 'service_role', 'INSERT'),
      ('user_team_access', 'service_role', 'SELECT'),
      ('user_team_access', 'service_role', 'UPDATE'),
      ('kpis', 'service_role', 'DELETE'),
      ('kpis', 'service_role', 'INSERT'),
      ('kpis', 'service_role', 'SELECT'),
      ('kpis', 'service_role', 'UPDATE')
  ),
  actual as (
    select table_name, grantee, privilege_type
    from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('teams', 'app_users', 'user_team_access', 'kpis')
      and grantee in ('authenticated', 'service_role')
  )
  select count(*)
  into mismatch_count
  from (
    (select * from actual except select * from expected)
    union all
    (select * from expected except select * from actual)
  ) differences;

  if mismatch_count <> 0 then
    raise exception 'Grant assertion failed: authenticated/service_role grants differ from the exact contract';
  end if;

  with expected(policyname, cmd, roles) as (
    values
      ('kpis_select_authorized', 'SELECT', array['authenticated']::text[]),
      ('kpis_insert_authorized', 'INSERT', array['authenticated']::text[]),
      ('kpis_update_authorized', 'UPDATE', array['authenticated']::text[]),
      ('kpis_delete_authorized', 'DELETE', array['authenticated']::text[])
  ),
  actual as (
    select policyname, cmd, roles::text[]
    from pg_policies
    where schemaname = 'public'
      and tablename = 'kpis'
  )
  select count(*)
  into mismatch_count
  from (
    (select * from actual except select * from expected)
    union all
    (select * from expected except select * from actual)
  ) differences;

  if mismatch_count <> 0 then
    raise exception 'Policy assertion failed: KPI policies differ from the exact four-policy contract';
  end if;

  if not exists (
    select 1
    from pg_constraint c
    where c.conname = 'kpis_team_fkey'
      and c.contype = 'f'
      and c.conrelid = 'public.kpis'::regclass
      and c.confrelid = 'public.teams'::regclass
      and c.conkey = array[
        (
          select attnum::smallint
          from pg_attribute
          where attrelid = 'public.kpis'::regclass
            and attname = 'team'
        )
      ]::smallint[]
      and c.confkey = array[
        (
          select attnum::smallint
          from pg_attribute
          where attrelid = 'public.teams'::regclass
            and attname = 'team_name'
        )
      ]::smallint[]
      and c.confupdtype = 'c'
      and c.confdeltype = 'r'
  ) then
    raise exception 'Foreign-key assertion failed: kpis.team contract is missing or incorrect';
  end if;

  if not exists (
    select 1
    from pg_index i
    join pg_class idx on idx.oid = i.indexrelid
    join pg_namespace idx_ns on idx_ns.oid = idx.relnamespace
    join pg_am am on am.oid = idx.relam
    join pg_attribute a
      on a.attrelid = i.indrelid
     and a.attname = 'team_name'
     and not a.attisdropped
    where idx_ns.nspname = 'public'
      and idx.relname = 'user_team_access_team_idx'
      and i.indrelid = 'public.user_team_access'::regclass
      and i.indisvalid
      and i.indisready
      and i.indislive
      and not i.indisunique
      and i.indnatts = 1
      and i.indnkeyatts = 1
      and i.indkey[0] = a.attnum
      and i.indexprs is null
      and i.indpred is null
      and am.amname = 'btree'
  ) then
    raise exception 'Index assertion failed: valid team-first user_team_access index is missing or incorrect';
  end if;

  if (
    select count(*)
    from pg_trigger t
    where not t.tgisinternal
      and (
        (t.tgname = 'teams_set_updated_at'
         and t.tgrelid = 'public.teams'::regclass)
        or
        (t.tgname = 'app_users_set_updated_at'
         and t.tgrelid = 'public.app_users'::regclass)
      )
  ) <> 2 then
    raise exception 'Trigger assertion failed: managed updated_at triggers are missing';
  end if;

  if not has_function_privilege(
       'service_role',
       'private.set_managed_updated_at()',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'private.set_managed_updated_at()',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'private.set_managed_updated_at()',
       'EXECUTE'
     ) then
    raise exception 'Trigger-function assertion failed: execute grants are unsafe';
  end if;

  if not has_function_privilege(
       'authenticated',
       'private.is_active_session()',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'private.is_active_session()',
       'EXECUTE'
     ) then
    raise exception 'Session-helper assertion failed: execute grants are unsafe';
  end if;

  if not has_function_privilege(
       'service_role',
       'public.admin_revoke_user_sessions(uuid,uuid)',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'public.admin_revoke_user_sessions(uuid,uuid)',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'public.admin_revoke_user_sessions(uuid,uuid)',
       'EXECUTE'
     ) then
    raise exception 'RPC assertion failed: session revocation execute grants are unsafe';
  end if;
end;
$assert$;
rollback;

-- Authenticated behavior is deliberately not simulated here. A trustworthy
-- GREEN test requires real Supabase Auth access tokens whose session_id claims
-- map to live auth.sessions rows, plus bootstrapped admin/editor/viewer users.
-- Run the API integration stage after bootstrap to cover: admin history access,
-- editor/viewer permissions, cross-team denial, inactive users/teams, team moves,
-- and a genuinely revoked session. Do not substitute fabricated JWT claims.
