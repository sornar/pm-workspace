-- Enforce the destination team for every write, including non-application DML.
-- FOR SHARE conflicts with non-key is_active updates; KEY SHARE would not.
-- Only the fixed trigger body runs as the migration owner. Application roles
-- retain SELECT-only team access and cannot call this private function directly.
create function pm_workspace.enforce_kpi_active_team() returns trigger
language plpgsql security definer set search_path = '' as $$
declare active boolean;
begin
 select t.is_active into active from public.teams t where t.team_name = new.team for share;
 if active is distinct from true then
  raise exception using errcode = '23514', constraint = 'kpi_active_team', message = 'Choose an active KPI team.';
 end if;
 return new;
end;
$$;
revoke all on function pm_workspace.enforce_kpi_active_team() from public,anon,authenticated,pm_kpi_server,pm_workspace_writer;
create trigger pm_kpi_active_team before insert or update on public.kpis
for each row execute function pm_workspace.enforce_kpi_active_team();
