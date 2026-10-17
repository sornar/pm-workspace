begin;

create function private.admin_assert_actor(p_actor_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select auth.jwt()) ->> 'role', '') <> 'service_role' then
    raise exception using errcode = 'SK403', message = 'service role required';
  end if;
  if not exists (
    select 1 from public.app_users au
    where au.user_id = p_actor_id and au.is_active and au.authority = 'admin'
  ) then
    raise exception using errcode = 'SK403', message = 'active administrator required';
  end if;
end;
$$;

revoke all on function private.admin_assert_actor(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.admin_assert_actor(uuid) to service_role;

create or replace function public.admin_revoke_user_sessions(p_actor_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_username text;
begin
  perform pg_advisory_xact_lock(hashtextextended('smartkpi-admin-mutations', 0));
  perform private.admin_assert_actor(p_actor_id);
  select username into v_username from public.app_users
  where user_id = p_user_id for update;
  if not found then
    raise exception using errcode = 'SK404', message = 'user not found';
  end if;
  if v_username = 'arsa.sor' and p_actor_id <> p_user_id then
    raise exception using errcode = 'SK403', message = 'root administrator sessions are self-managed';
  end if;
  delete from auth.sessions where user_id = p_user_id;
end;
$$;

create function public.admin_create_app_user(
  p_actor_id uuid, p_user_id uuid, p_username text,
  p_authority text, p_teams text[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teams text[] := coalesce(p_teams, '{}'::text[]);
begin
  perform pg_advisory_xact_lock(hashtextextended('smartkpi-admin-mutations', 0));
  perform private.admin_assert_actor(p_actor_id);
  if p_authority is null or p_authority not in ('admin', 'editor', 'viewer') then
    raise exception using errcode = 'SK400', message = 'invalid authority';
  end if;
  if p_username is null or p_username <> lower(btrim(p_username))
     or p_username !~ '^[a-z0-9._-]{3,64}$' then raise exception using errcode = 'SK400', message = 'invalid username'; end if;
  if exists (select 1 from unnest(v_teams) t where btrim(t) = '') then
    raise exception using errcode = 'SK400', message = 'team array contains nonblank violation';
  end if;
  if cardinality(v_teams) <> (select count(distinct t) from unnest(v_teams) t) then
    raise exception using errcode = 'SK400', message = 'team array must contain distinct values';
  end if;
  if p_authority <> 'admin' and cardinality(v_teams) = 0 then
    raise exception using errcode = 'SK400', message = 'non-admin requires assigned team';
  end if;
  if (select count(*) from public.teams t where t.team_name = any(v_teams) and t.is_active)
     <> cardinality(v_teams) then raise exception using errcode = 'SK400', message = 'every assigned team must be active'; end if;

  insert into public.app_users(user_id, username, authority, is_active)
  values (p_user_id, p_username, p_authority, true);
  insert into public.user_team_access(user_id, team_name)
  select p_user_id, team_name from unnest(v_teams) team_name;
end;
$$;

create function public.admin_update_user_access(
  p_actor_id uuid, p_user_id uuid, p_authority text, p_teams text[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.app_users%rowtype;
  v_teams text[] := coalesce(p_teams, '{}'::text[]);
begin
  perform pg_advisory_xact_lock(hashtextextended('smartkpi-admin-mutations', 0));
  perform private.admin_assert_actor(p_actor_id);
  select * into v_target from public.app_users where user_id = p_user_id for update;
  if not found then raise exception using errcode = 'SK404', message = 'user not found'; end if;
  if p_authority is null or p_authority not in ('admin', 'editor', 'viewer') then
    raise exception using errcode = 'SK400', message = 'invalid authority';
  end if;
  if exists (select 1 from unnest(v_teams) t where btrim(t) = '') then
    raise exception using errcode = 'SK400', message = 'team array contains nonblank violation';
  end if;
  if cardinality(v_teams) <> (select count(distinct t) from unnest(v_teams) t) then
    raise exception using errcode = 'SK400', message = 'team array must contain distinct values';
  end if;
  if p_authority <> 'admin' and cardinality(v_teams) = 0 then
    raise exception using errcode = 'SK400', message = 'non-admin requires assigned team';
  end if;
  if (select count(*) from public.teams t where t.team_name = any(v_teams) and t.is_active)
     <> cardinality(v_teams) then raise exception using errcode = 'SK400', message = 'every assigned team must be active'; end if;
  if v_target.is_active and v_target.authority = 'admin' and p_authority <> 'admin'
     and (select count(*) from public.app_users where authority = 'admin' and is_active) <= 1 then
    raise exception using errcode = 'SK409', message = 'last active administrator cannot be demoted';
  end if;
  if v_target.username = 'arsa.sor' and p_authority <> 'admin' then
    raise exception using errcode = 'SK409', message = 'root administrator cannot be demoted';
  end if;

  update public.app_users set authority = p_authority where user_id = p_user_id;
  delete from public.user_team_access where user_id = p_user_id;
  insert into public.user_team_access(user_id, team_name)
  select p_user_id, team_name from unnest(v_teams) team_name;
end;
$$;

create function public.admin_set_user_active(
  p_actor_id uuid, p_user_id uuid, p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_target public.app_users%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('smartkpi-admin-mutations', 0));
  perform private.admin_assert_actor(p_actor_id);
  if p_is_active is null then raise exception using errcode = 'SK400', message = 'active state is required'; end if;
  select * into v_target from public.app_users where user_id = p_user_id for update;
  if not found then raise exception using errcode = 'SK404', message = 'user not found'; end if;
  if v_target.username = 'arsa.sor' and not p_is_active then
    raise exception using errcode = 'SK409', message = 'root administrator cannot be deactivated';
  end if;
  if not p_is_active and v_target.is_active and v_target.authority = 'admin'
     and (select count(*) from public.app_users where authority = 'admin' and is_active) <= 1 then
    raise exception using errcode = 'SK409', message = 'last active administrator cannot be deactivated';
  end if;
  if p_is_active and v_target.authority <> 'admin' and not exists (
    select 1 from public.user_team_access uta
    join public.teams t on t.team_name = uta.team_name and t.is_active
    where uta.user_id = p_user_id
  ) then raise exception using errcode = 'SK409', message = 'non-admin requires assigned active team'; end if;
  update public.app_users set is_active = p_is_active where user_id = p_user_id;
  if not p_is_active then
    delete from auth.sessions where user_id = p_user_id;
  end if;
end;
$$;

create function public.admin_create_team(p_actor_id uuid, p_team_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('smartkpi-admin-mutations', 0));
  perform private.admin_assert_actor(p_actor_id);
  if p_team_name is null or btrim(p_team_name) = '' or p_team_name <> btrim(p_team_name) then
    raise exception using errcode = 'SK400', message = 'team name must be an exact nonblank value';
  end if;
  if exists (select 1 from public.teams where team_name = p_team_name) then
    raise exception using errcode = 'SK409', message = 'team already exists';
  end if;
  insert into public.teams(team_name, is_active) values (p_team_name, true);
end;
$$;

create function public.admin_update_team(
  p_actor_id uuid, p_current_name text, p_new_name text,
  p_sort_order integer, p_is_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current public.teams%rowtype;
  v_new_name text;
  v_sort_order integer;
  v_is_active boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('smartkpi-admin-mutations', 0));
  perform private.admin_assert_actor(p_actor_id);
  if p_current_name is null or btrim(p_current_name) = '' then
    raise exception using errcode = 'SK400', message = 'current team is required';
  end if;
  if p_new_name is null and p_sort_order is null and p_is_active is null then
    raise exception using errcode = 'SK400', message = 'at least one team patch is required';
  end if;
  select * into v_current from public.teams
  where team_name = p_current_name for update;
  if not found then raise exception using errcode = 'SK404', message = 'team not found'; end if;
  v_new_name := coalesce(p_new_name, v_current.team_name);
  v_sort_order := coalesce(p_sort_order, v_current.sort_order);
  v_is_active := coalesce(p_is_active, v_current.is_active);
  if btrim(v_new_name) = '' or v_new_name <> btrim(v_new_name) then
    raise exception using errcode = 'SK400', message = 'team name must be exact and nonblank';
  end if;
  -- Reject deactivation when this is an active non-admin user's only active team.
  if v_current.is_active and not v_is_active and exists (
    select 1 from public.app_users au
    join public.user_team_access uta on uta.user_id = au.user_id
    where au.is_active and au.authority <> 'admin' and uta.team_name = p_current_name
      and not exists (
        select 1 from public.user_team_access uta2
        join public.teams t2 on t2.team_name = uta2.team_name and t2.is_active
        where uta2.user_id = au.user_id and uta2.team_name <> p_current_name
      )
  ) then raise exception using errcode = 'SK409', message = 'only active team cannot be deactivated'; end if;

  update public.teams
  set team_name = v_new_name, sort_order = v_sort_order, is_active = v_is_active
  where team_name = p_current_name;
  return jsonb_build_object('teamName', v_new_name, 'sortOrder', v_sort_order, 'isActive', v_is_active);
end;
$$;

alter function private.admin_assert_actor(uuid) owner to postgres;
alter function public.admin_create_app_user(uuid,uuid,text,text,text[]) owner to postgres;
alter function public.admin_update_user_access(uuid,uuid,text,text[]) owner to postgres;
alter function public.admin_set_user_active(uuid,uuid,boolean) owner to postgres;
alter function public.admin_create_team(uuid,text) owner to postgres;
alter function public.admin_update_team(uuid,text,text,integer,boolean) owner to postgres;
alter function public.admin_revoke_user_sessions(uuid,uuid) owner to postgres;

revoke all on function private.admin_assert_actor(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.admin_assert_actor(uuid) to service_role;

revoke all on function public.admin_create_app_user(uuid,uuid,text,text,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.admin_create_app_user(uuid,uuid,text,text,text[]) to service_role;
revoke all on function public.admin_update_user_access(uuid,uuid,text,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.admin_update_user_access(uuid,uuid,text,text[]) to service_role;
revoke all on function public.admin_set_user_active(uuid,uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_user_active(uuid,uuid,boolean) to service_role;
revoke all on function public.admin_create_team(uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_create_team(uuid,text) to service_role;
revoke all on function public.admin_update_team(uuid,text,text,integer,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_update_team(uuid,text,text,integer,boolean) to service_role;
revoke all on function public.admin_revoke_user_sessions(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_revoke_user_sessions(uuid,uuid) to service_role;

commit;
