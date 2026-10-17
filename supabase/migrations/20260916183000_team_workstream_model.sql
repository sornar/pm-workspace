-- Canonical Team -> Workstream hierarchy shared by PM Workspace and KPI.
-- Additive migration: existing KPIs remain Team-wide (workstream_id is null).

create function pm_workspace.team_id_for_name(value text) returns text
language sql immutable strict set search_path='' as $$
 select case value
  when 'DATA&REPORT' then 'DATA_REPORT'
  when 'DEMAND&SUPPLY' then 'DEMAND_SUPPLY'
  when 'MASTER&ORDER ALLOCATION' then 'MASTER_ORDER_ALLOCATION'
  else 'TEAM_'||upper(substr(md5(value),1,16))
 end
$$;
revoke all on function pm_workspace.team_id_for_name(text) from public,anon,authenticated;

alter table public.teams add column team_id text;
update public.teams set team_id=pm_workspace.team_id_for_name(team_name) where team_id is null;
alter table public.teams alter column team_id set not null;
alter table public.teams add constraint teams_team_id_not_blank check (btrim(team_id)<>''),add constraint teams_team_id_unique unique(team_id);

create function pm_workspace.guard_team_id() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.team_id is null or btrim(new.team_id)='' then new.team_id:=pm_workspace.team_id_for_name(new.team_name); end if;
 elsif new.team_id is distinct from old.team_id then
  raise exception using errcode='23514',constraint='team_id_immutable',message='Team ID is immutable.';
 end if;
 return new;
end
$$;
revoke all on function pm_workspace.guard_team_id() from public,anon,authenticated;
create trigger pm_team_id_guard before insert or update on public.teams for each row execute function pm_workspace.guard_team_id();

-- Keep the legacy/display KPI team text synchronized while stable team_id owns identity.
-- This runs AFTER the Team row changes so the KPI integrity trigger can resolve the new display name.
create function pm_workspace.sync_kpi_team_name() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.team_name is distinct from old.team_name then
  update public.kpis set team=new.team_name where team_id=old.team_id and team is distinct from new.team_name;
 end if;
 return new;
end
$$;
revoke all on function pm_workspace.sync_kpi_team_name() from public,anon,authenticated;
create trigger pm_team_name_sync after update of team_name on public.teams for each row execute function pm_workspace.sync_kpi_team_name();

alter table pm_workspace.pm_workstreams add column "teamId" text;
update pm_workspace.pm_workstreams w
set "teamId"=t.team_id
from public.teams t
where w."teamId" is null and t.team_name='MASTER&ORDER ALLOCATION';
do $$ begin
 if exists(select 1 from pm_workspace.pm_workstreams where "teamId" is null) then
  raise exception 'MASTER&ORDER ALLOCATION Team is required before migrating existing PM Workstreams';
 end if;
end $$;
alter table pm_workspace.pm_workstreams alter column "teamId" set not null;
alter table pm_workspace.pm_workstreams add constraint pm_workstreams_team_fkey foreign key("teamId") references public.teams(team_id) on update restrict on delete restrict deferrable initially deferred;
create index pm_workstreams_team on pm_workspace.pm_workstreams(scope,"teamId");
grant select on pm_workspace.pm_workstreams to pm_kpi_server;
create policy pm_workstreams_kpi_runtime on pm_workspace.pm_workstreams for select to pm_kpi_server using(true);

alter table public.kpis add column team_id text,add column workstream_scope text,add column workstream_id text;
update public.kpis k set team_id=t.team_id from public.teams t where k.team=t.team_name and k.team_id is null;
do $$ begin
 if exists(select 1 from public.kpis where team_id is null) then raise exception 'Every KPI Team must resolve to a canonical Team ID'; end if;
end $$;
alter table public.kpis alter column team_id set not null;
alter table public.kpis add constraint kpis_team_id_fkey foreign key(team_id) references public.teams(team_id) on update restrict on delete restrict;
alter table public.kpis add constraint kpis_workstream_fkey foreign key(workstream_scope,workstream_id) references pm_workspace.pm_workstreams(scope,id) match full on update restrict on delete restrict deferrable initially deferred;
create index kpis_team_id_idx on public.kpis(team_id);
create index kpis_workstream_idx on public.kpis(workstream_scope,workstream_id) where workstream_id is not null;

create or replace function pm_workspace.enforce_kpi_active_team() returns trigger
language plpgsql security definer set search_path='' as $$
declare active boolean;
begin
 select t.is_active into active from public.teams t where t.team_id=new.team_id and t.team_name=new.team for share;
 if active is distinct from true then
  raise exception using errcode='23514',constraint='kpi_active_team',message='Choose an active KPI team.';
 end if;
 if (new.workstream_scope is null) <> (new.workstream_id is null) then
  raise exception using errcode='23514',constraint='kpi_workstream_team',message='Workstream scope and ID must be supplied together.';
 end if;
 if new.workstream_id is not null then
  active:=null;
  select coalesce(w.active,true) into active
  from pm_workspace.pm_workstreams w
  where w.scope=new.workstream_scope and w.id=new.workstream_id and w."teamId"=new.team_id
  for share;
  if active is distinct from true then
   raise exception using errcode='23514',constraint='kpi_workstream_team',message='Choose an active Workstream from the same Team.';
  end if;
 end if;
 return new;
end
$$;
revoke all on function pm_workspace.enforce_kpi_active_team() from public,anon,authenticated;
drop trigger if exists pm_kpi_active_team on public.kpis;
create trigger pm_kpi_active_team before insert or update on public.kpis for each row execute function pm_workspace.enforce_kpi_active_team();
