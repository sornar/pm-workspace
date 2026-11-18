-- BA1 recurring schedules, version snapshots, generated Task mapping and receipts.
-- Additive/private; no production deployment without separate authorization.
begin;
create table pm_workspace.bau_schedules(
 scope text not null,id text not null,team_id text not null,version integer not null check(version>0),
 status text not null check(status in ('DRAFT','ACTIVE','PAUSED','ARCHIVED')),
 body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,id)
);
create index bau_schedules_team on pm_workspace.bau_schedules(scope,team_id,id);
create table pm_workspace.bau_schedule_versions(
 scope text not null,schedule_id text not null,version integer not null check(version>0),
 body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,schedule_id,version),
 foreign key(scope,schedule_id) references pm_workspace.bau_schedules(scope,id)
);
create table pm_workspace.bau_occurrences(
 scope text not null,schedule_id text not null,original_recurrence_id date not null,
 task_id text not null,body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,schedule_id,original_recurrence_id),
 unique(scope,task_id),
 foreign key(scope,schedule_id) references pm_workspace.bau_schedules(scope,id),
 foreign key(scope,task_id) references pm_workspace.pm_tasks(scope,id)
   deferrable initially deferred
);
create table pm_workspace.bau_receipts(
 scope text not null,actor_id text not null,request_id text not null,
 body jsonb not null check(jsonb_typeof(body)='object'),
 primary key(scope,actor_id,request_id)
);
alter table pm_workspace.bau_schedules enable row level security;
alter table pm_workspace.bau_schedule_versions enable row level security;
alter table pm_workspace.bau_occurrences enable row level security;
alter table pm_workspace.bau_receipts enable row level security;
revoke all on pm_workspace.bau_schedules,pm_workspace.bau_schedule_versions,
 pm_workspace.bau_occurrences,pm_workspace.bau_receipts from public,anon,authenticated;
grant select,insert,update on pm_workspace.bau_schedules to pm_workspace_writer;
grant select,insert on pm_workspace.bau_schedule_versions,pm_workspace.bau_occurrences,
 pm_workspace.bau_receipts to pm_workspace_writer;
create policy bau_schedules_writer on pm_workspace.bau_schedules to pm_workspace_writer using(true) with check(true);
create policy bau_versions_writer on pm_workspace.bau_schedule_versions to pm_workspace_writer using(true) with check(true);
create policy bau_occurrences_writer on pm_workspace.bau_occurrences to pm_workspace_writer using(true) with check(true);
create policy bau_receipts_writer on pm_workspace.bau_receipts to pm_workspace_writer using(true) with check(true);
comment on table pm_workspace.bau_occurrences is
 'Task mapping cannot be deleted/recreated by application writer; unique original nominal date is the identity even after cancel.';
commit;
