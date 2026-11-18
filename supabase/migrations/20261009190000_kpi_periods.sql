-- KP1 private period-ledger sidecar. Additive only; do not deploy without separate approval.
begin;
create table pm_workspace.kpi_period_cycles(
 scope text not null,
 id text not null check(length(id) between 1 and 128),
 team_id text not null,
 period_scheme_id text not null,
 month text not null check(month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 version integer not null check(version>0),
 body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,id),
 unique(scope,team_id,period_scheme_id,month)
);
create index kpi_period_cycles_by_team on pm_workspace.kpi_period_cycles(scope,team_id,month desc,id);
create table pm_workspace.kpi_period_measurements(
 scope text not null,cycle_id text not null,kpi_id bigint not null,input_key text not null,
 revision integer not null check(revision>0),body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,cycle_id,kpi_id,input_key,revision),
 foreign key(scope,cycle_id) references pm_workspace.kpi_period_cycles(scope,id)
);
create table pm_workspace.kpi_period_publications(
 scope text not null,cycle_id text not null,revision integer not null check(revision>0),
 body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,cycle_id,revision),
 foreign key(scope,cycle_id) references pm_workspace.kpi_period_cycles(scope,id)
);
create table pm_workspace.kpi_period_receipts(
 scope text not null,actor_id text not null,request_id text not null,
 body jsonb not null check(jsonb_typeof(body)='object'),created_at timestamptz not null default now(),
 primary key(scope,actor_id,request_id)
);
create table pm_workspace.kpi_period_audit(
 scope text not null,actor_id text not null,request_id text not null,
 cycle_id text not null,body jsonb not null check(jsonb_typeof(body)='object'),
 created_at timestamptz not null default now(),primary key(scope,actor_id,request_id)
);
create index kpi_period_audit_history on pm_workspace.kpi_period_audit(scope,cycle_id,created_at desc);

alter table pm_workspace.kpi_period_cycles enable row level security;
alter table pm_workspace.kpi_period_measurements enable row level security;
alter table pm_workspace.kpi_period_publications enable row level security;
alter table pm_workspace.kpi_period_receipts enable row level security;
alter table pm_workspace.kpi_period_audit enable row level security;
revoke all on pm_workspace.kpi_period_cycles,pm_workspace.kpi_period_measurements,
 pm_workspace.kpi_period_publications,pm_workspace.kpi_period_receipts,
 pm_workspace.kpi_period_audit from public,anon,authenticated;
grant select,insert,update on pm_workspace.kpi_period_cycles to pm_kpi_server;
grant select,insert on pm_workspace.kpi_period_measurements,pm_workspace.kpi_period_publications,
 pm_workspace.kpi_period_receipts,pm_workspace.kpi_period_audit to pm_kpi_server;
create policy kpi_period_cycles_private on pm_workspace.kpi_period_cycles to pm_kpi_server using(true) with check(true);
create policy kpi_period_measurements_private on pm_workspace.kpi_period_measurements to pm_kpi_server using(true) with check(true);
create policy kpi_period_publications_private on pm_workspace.kpi_period_publications to pm_kpi_server using(true) with check(true);
create policy kpi_period_receipts_private on pm_workspace.kpi_period_receipts to pm_kpi_server using(true) with check(true);
create policy kpi_period_audit_private on pm_workspace.kpi_period_audit to pm_kpi_server using(true) with check(true);

-- Read-only authority lookups: current actor, all candidate editors, and Team cutover.
grant select on pm_workspace.pm_members,pm_workspace.pm_workspace_roles,
 pm_workspace.pm_team_memberships,pm_workspace.pm_project_teams,pm_workspace.pm_access_cutover to pm_kpi_server;
create policy kpi_period_members_read on pm_workspace.pm_members for select to pm_kpi_server using(true);
create policy kpi_period_workspace_roles_read on pm_workspace.pm_workspace_roles for select to pm_kpi_server using(true);
create policy kpi_period_team_memberships_read on pm_workspace.pm_team_memberships for select to pm_kpi_server using(true);
create policy kpi_period_project_teams_read on pm_workspace.pm_project_teams for select to pm_kpi_server using(true);
create policy kpi_period_access_cutover_read on pm_workspace.pm_access_cutover for select to pm_kpi_server using(true);
comment on table pm_workspace.kpi_period_cycles is 'KP1 private cycle state: append-only history is separately protected; not part of legacy aggregate writer.';
comment on table pm_workspace.kpi_period_receipts is 'Keep immutable per-actor durable receipts for unknown-write recovery; scope/authorization checked before read.';
commit;
