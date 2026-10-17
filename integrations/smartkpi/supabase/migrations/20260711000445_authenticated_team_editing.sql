begin;

create table public.teams (
  team_name text primary key,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint teams_name_not_blank check (btrim(team_name) <> '')
);

create table public.app_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  authority text not null default 'editor',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint app_users_username_format check (
    username = lower(btrim(username))
    and username ~ '^[a-z0-9._-]{3,64}$'
  ),
  constraint app_users_authority check (
    authority in ('admin', 'editor', 'viewer')
  )
);

create unique index app_users_username_lower_uidx
  on public.app_users (lower(username));

create table public.user_team_access (
  user_id uuid not null references public.app_users(user_id) on delete cascade,
  team_name text not null references public.teams(team_name)
    on update cascade on delete restrict,
  created_at timestamptz not null default now(),
  primary key (user_id, team_name)
);

insert into public.teams (team_name, sort_order)
values
  ('DATA&REPORT', 10),
  ('DEMAND&SUPPLY', 20),
  ('MASTER&ORDER ALLOCATION', 30);

update public.kpis
set team = 'MASTER&ORDER ALLOCATION'
where team = 'Order Management';

alter table public.kpis
  add constraint kpis_team_fkey
  foreign key (team)
  references public.teams(team_name)
  on update cascade
  on delete restrict;

create index if not exists kpis_team_idx on public.kpis(team);
create index user_team_access_team_idx
  on public.user_team_access(team_name);

alter table public.teams enable row level security;
alter table public.app_users enable row level security;
alter table public.user_team_access enable row level security;
alter table public.kpis enable row level security;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated, service_role;
grant usage on schema private to authenticated, service_role;

create or replace function private.set_managed_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.set_managed_updated_at()
  from public, anon, authenticated, service_role;
grant execute on function private.set_managed_updated_at()
  to service_role;

create trigger teams_set_updated_at
before update on public.teams
for each row execute function private.set_managed_updated_at();

create trigger app_users_set_updated_at
before update on public.app_users
for each row execute function private.set_managed_updated_at();

create or replace function private.is_active_session()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select auth.uid()) is not null
    and exists (
      select 1
      from auth.sessions s
      where s.id = ((select auth.jwt()) ->> 'session_id')::uuid
        and s.user_id = (select auth.uid())
    );
$$;

revoke all on function private.is_active_session()
  from public, anon, authenticated, service_role;
grant execute on function private.is_active_session() to authenticated;

create or replace function public.admin_revoke_user_sessions(
  p_actor_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select auth.jwt()) ->> 'role', '') <> 'service_role' then
    raise exception 'service role required';
  end if;

  if not exists (
    select 1
    from public.app_users au
    where au.user_id = p_actor_id
      and au.is_active
      and au.authority = 'admin'
  ) then
    raise exception 'active administrator required';
  end if;

  delete from auth.sessions where user_id = p_user_id;
end;
$$;

revoke all on function public.admin_revoke_user_sessions(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_revoke_user_sessions(uuid, uuid)
  to service_role;

-- Supabase projects may have broad default grants. Reset all target-table
-- privileges first so the grants below are the complete access contract.
revoke all privileges
  on public.teams, public.app_users, public.user_team_access, public.kpis
  from public, anon, authenticated, service_role;

grant select on public.teams, public.app_users, public.user_team_access
  to authenticated;
grant select, insert, update, delete on public.kpis
  to authenticated;
grant select, insert, update, delete
  on public.teams, public.app_users, public.user_team_access, public.kpis
  to service_role;

create policy app_users_select_self
on public.app_users for select to authenticated
using (
  (select private.is_active_session())
  and user_id = (select auth.uid())
);

create policy user_team_access_select_self
on public.user_team_access for select to authenticated
using (
  (select private.is_active_session())
  and user_id = (select auth.uid())
);

create policy teams_select_authorized
on public.teams for select to authenticated
using (
  (select private.is_active_session())
  and exists (
    select 1
    from public.app_users au
    where au.user_id = (select auth.uid())
      and au.is_active
      and (
        au.authority = 'admin'
        or (
          teams.is_active
          and exists (
            select 1
            from public.user_team_access uta
            where uta.user_id = au.user_id
              and uta.team_name = teams.team_name
          )
        )
      )
  )
);

create policy kpis_select_authorized
on public.kpis for select to authenticated
using (
  (select private.is_active_session())
  and exists (
    select 1
    from public.app_users au
    where au.user_id = (select auth.uid())
      and au.is_active
      and (
        au.authority = 'admin'
        or (
          exists (
            select 1
            from public.teams t
            where t.team_name = kpis.team
              and t.is_active
          )
          and exists (
            select 1
            from public.user_team_access uta
            where uta.user_id = au.user_id
              and uta.team_name = kpis.team
          )
        )
      )
  )
);

create policy kpis_insert_authorized
on public.kpis for insert to authenticated
with check (
  (select private.is_active_session())
  and exists (
    select 1
    from public.app_users au
    where au.user_id = (select auth.uid())
      and au.is_active
      and au.authority in ('admin', 'editor')
      and exists (
        select 1
        from public.teams t
        where t.team_name = kpis.team
          and t.is_active
      )
      and (
        au.authority = 'admin'
        or exists (
          select 1
          from public.user_team_access uta
          where uta.user_id = au.user_id
            and uta.team_name = kpis.team
        )
      )
  )
);

create policy kpis_update_authorized
on public.kpis for update to authenticated
using (
  (select private.is_active_session())
  and exists (
    select 1
    from public.app_users au
    where au.user_id = (select auth.uid())
      and au.is_active
      and au.authority in ('admin', 'editor')
      and exists (
        select 1
        from public.teams t
        where t.team_name = kpis.team
          and t.is_active
      )
      and (
        au.authority = 'admin'
        or exists (
          select 1
          from public.user_team_access uta
          where uta.user_id = au.user_id
            and uta.team_name = kpis.team
        )
      )
  )
)
with check (
  (select private.is_active_session())
  and exists (
    select 1
    from public.app_users au
    where au.user_id = (select auth.uid())
      and au.is_active
      and au.authority in ('admin', 'editor')
      and exists (
        select 1
        from public.teams t
        where t.team_name = kpis.team
          and t.is_active
      )
      and (
        au.authority = 'admin'
        or exists (
          select 1
          from public.user_team_access uta
          where uta.user_id = au.user_id
            and uta.team_name = kpis.team
        )
      )
  )
);

create policy kpis_delete_authorized
on public.kpis for delete to authenticated
using (
  (select private.is_active_session())
  and exists (
    select 1
    from public.app_users au
    where au.user_id = (select auth.uid())
      and au.is_active
      and au.authority in ('admin', 'editor')
      and exists (
        select 1
        from public.teams t
        where t.team_name = kpis.team
          and t.is_active
      )
      and (
        au.authority = 'admin'
        or exists (
          select 1
          from public.user_team_access uta
          where uta.user_id = au.user_id
            and uta.team_name = kpis.team
        )
      )
  )
);

commit;
