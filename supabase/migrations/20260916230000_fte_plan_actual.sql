-- FTE Plan + Actual subsystem. Additive only; no historical effort data is fabricated.

alter table pm_workspace.pm_members add column "defaultWeeklyCapacityHours" numeric;
alter table pm_workspace.pm_members add constraint pm_members_default_weekly_capacity check ("defaultWeeklyCapacityHours" is null or "defaultWeeklyCapacityHours">=0);

alter table pm_workspace.pm_tasks add column "workType" text;
update pm_workspace.pm_tasks set "workType"=case when "projectId" is null then 'BAU' else 'PROJECT' end where "workType" is null;
alter table pm_workspace.pm_tasks alter column "workType" set not null;
alter table pm_workspace.pm_tasks add column "estimatedHours" numeric;
alter table pm_workspace.pm_tasks add constraint pm_tasks_work_type check ("workType" in ('BAU','PROJECT','ADHOC'));
alter table pm_workspace.pm_tasks add constraint pm_tasks_estimated_hours check ("estimatedHours" is null or "estimatedHours">0);
alter table pm_workspace.pm_tasks add constraint pm_tasks_project_work_type check ("workType"<>'PROJECT' or "projectId" is not null);

create table pm_workspace.pm_task_supporters (
 scope text not null,
 task_id text not null,
 member_id text not null,
 active boolean not null,
 version integer not null check(version>0),
 created_by text not null,
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,task_id,member_id),
 foreign key(scope,task_id) references pm_workspace.pm_tasks(scope,id) deferrable initially deferred,
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,created_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
create index pm_task_supporters_member on pm_workspace.pm_task_supporters(scope,member_id);

create table pm_workspace.pm_fte_capacity_overrides (
 scope text not null,
 id text not null,
 member_id text not null,
 week_start date not null check(extract(isodow from week_start)=1),
 capacity_hours numeric not null check(capacity_hours>=0),
 reason_category text not null check(reason_category in ('LEAVE','TRAINING','HOLIDAY','PART_TIME','OTHER')),
 note text not null default '',
 version integer not null check(version>0),
 created_by text not null,
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,id),
 unique(scope,member_id,week_start),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,created_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
create index pm_fte_capacity_overrides_member_week on pm_workspace.pm_fte_capacity_overrides(scope,member_id,week_start);

create table pm_workspace.pm_fte_capacity_requests (
 scope text not null,
 id text not null,
 member_id text not null,
 week_start date not null check(extract(isodow from week_start)=1),
 current_capacity_hours numeric check(current_capacity_hours is null or current_capacity_hours>=0),
 requested_capacity_hours numeric not null check(requested_capacity_hours>=0),
 reason_category text not null check(reason_category in ('LEAVE','TRAINING','HOLIDAY','PART_TIME','OTHER')),
 reason_detail text not null,
 status text not null check(status in ('REQUESTED','APPROVED','REJECTED','CANCELLED')),
 requested_by text not null,
 requested_at timestamptz not null,
 decided_by text,
 decided_at timestamptz,
 decision_note text not null default '',
 version integer not null check(version>0),
 primary key(scope,id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,requested_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,decided_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
create index pm_fte_capacity_requests_member_week on pm_workspace.pm_fte_capacity_requests(scope,member_id,week_start);
create index pm_fte_capacity_requests_status on pm_workspace.pm_fte_capacity_requests(scope,status,week_start);

create table pm_workspace.pm_fte_plan_allocations (
 scope text not null,
 id text not null,
 member_id text not null,
 week_start date not null check(extract(isodow from week_start)=1),
 work_type text not null check(work_type in ('BAU','PROJECT','ADHOC')),
 task_id text,
 planned_hours numeric not null check(planned_hours>0),
 version integer not null check(version>0),
 created_by text not null,
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,task_id) references pm_workspace.pm_tasks(scope,id) deferrable initially deferred,
 foreign key(scope,created_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(work_type<>'PROJECT' or task_id is not null)
);
create unique index pm_fte_plan_task_unique on pm_workspace.pm_fte_plan_allocations(scope,member_id,week_start,task_id) where task_id is not null;
create unique index pm_fte_plan_unallocated_unique on pm_workspace.pm_fte_plan_allocations(scope,member_id,week_start,work_type) where task_id is null;
create index pm_fte_plan_member_week on pm_workspace.pm_fte_plan_allocations(scope,member_id,week_start);
create index pm_fte_plan_task on pm_workspace.pm_fte_plan_allocations(scope,task_id) where task_id is not null;

create table pm_workspace.pm_fte_plan_requests (
 scope text not null,
 id text not null,
 allocation_id text not null,
 member_id text not null,
 task_id text,
 week_start date not null check(extract(isodow from week_start)=1),
 current_hours numeric not null check(current_hours>0),
 requested_hours numeric not null check(requested_hours>0),
 reason text not null,
 status text not null check(status in ('REQUESTED','APPROVED','REJECTED','CANCELLED')),
 requested_by text not null,
 requested_at timestamptz not null,
 decided_by text,
 decided_at timestamptz,
 decision_note text not null default '',
 version integer not null check(version>0),
 primary key(scope,id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,task_id) references pm_workspace.pm_tasks(scope,id) deferrable initially deferred,
 foreign key(scope,requested_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,decided_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
create index pm_fte_plan_requests_member_week on pm_workspace.pm_fte_plan_requests(scope,member_id,week_start);
create index pm_fte_plan_requests_status on pm_workspace.pm_fte_plan_requests(scope,status,week_start);

create table pm_workspace.pm_fte_actual_entries (
 scope text not null,
 id text not null,
 member_id text not null,
 work_date date not null,
 work_type text not null check(work_type in ('BAU','PROJECT','ADHOC')),
 task_id text,
 entry_mode text not null check(entry_mode in ('DURATION','CLOCK')),
 start_time time,
 end_time time,
 elapsed_hours numeric,
 actual_hours numeric not null check(actual_hours>0),
 note text not null default '',
 version integer not null check(version>0),
 created_by text not null,
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,task_id) references pm_workspace.pm_tasks(scope,id) deferrable initially deferred,
 foreign key(scope,created_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check((work_type='ADHOC') or task_id is not null),
 check((entry_mode='DURATION' and start_time is null and end_time is null and elapsed_hours is null)
    or (entry_mode='CLOCK' and start_time is not null and end_time is not null and end_time>start_time and elapsed_hours>0 and actual_hours<=elapsed_hours))
);
create index pm_fte_actual_member_date on pm_workspace.pm_fte_actual_entries(scope,member_id,work_date);
create index pm_fte_actual_task on pm_workspace.pm_fte_actual_entries(scope,task_id) where task_id is not null;

create table pm_workspace.pm_fte_week_sheets (
 scope text not null,
 member_id text not null,
 week_start date not null check(extract(isodow from week_start)=1),
 status text not null check(status in ('OPEN','SUBMITTED','OWNER_REVIEW','RETURNED','READY_FOR_PM','CLOSED','REOPENED')),
 version integer not null check(version>0),
 submitted_at timestamptz,
 closed_at timestamptz,
 closed_by text,
 primary key(scope,member_id,week_start),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,closed_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
create index pm_fte_week_sheets_status on pm_workspace.pm_fte_week_sheets(scope,status,week_start);

create table pm_workspace.pm_fte_owner_reviews (
 scope text not null,
 id text not null,
 member_id text not null,
 week_start date not null check(extract(isodow from week_start)=1),
 task_id text not null,
 owner_id text not null,
 status text not null check(status in ('PENDING','APPROVED','RETURNED','OVERRIDDEN')),
 reviewed_submission_version integer not null check(reviewed_submission_version>0),
 reviewed_actual_hash text not null,
 comment text not null default '',
 decided_at timestamptz,
 version integer not null check(version>0),
 primary key(scope,id),
 unique(scope,member_id,week_start,task_id,owner_id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,task_id) references pm_workspace.pm_tasks(scope,id) deferrable initially deferred,
 foreign key(scope,owner_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
create index pm_fte_owner_reviews_owner_week on pm_workspace.pm_fte_owner_reviews(scope,owner_id,week_start,status);

create table pm_workspace.pm_fte_reopen_windows (
 scope text not null,
 id text not null,
 member_id text not null,
 week_start date not null check(extract(isodow from week_start)=1),
 reason_category text not null check(reason_category in ('SYSTEM_OUTAGE','CONNECTIVITY','EMERGENCY','ACCESS_INTERRUPTION','OTHER')),
 reason_detail text not null,
 opened_by text not null,
 opened_at timestamptz not null,
 expires_at timestamptz not null,
 closed_at timestamptz,
 version integer not null check(version>0),
 primary key(scope,id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,opened_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(expires_at>opened_at)
);
create index pm_fte_reopen_windows_member_week on pm_workspace.pm_fte_reopen_windows(scope,member_id,week_start);

alter table pm_workspace.pm_task_supporters enable row level security;
alter table pm_workspace.pm_fte_capacity_overrides enable row level security;
alter table pm_workspace.pm_fte_capacity_requests enable row level security;
alter table pm_workspace.pm_fte_plan_allocations enable row level security;
alter table pm_workspace.pm_fte_plan_requests enable row level security;
alter table pm_workspace.pm_fte_actual_entries enable row level security;
alter table pm_workspace.pm_fte_week_sheets enable row level security;
alter table pm_workspace.pm_fte_owner_reviews enable row level security;
alter table pm_workspace.pm_fte_reopen_windows enable row level security;

revoke all on pm_workspace.pm_task_supporters,pm_workspace.pm_fte_capacity_overrides,pm_workspace.pm_fte_capacity_requests,pm_workspace.pm_fte_plan_allocations,pm_workspace.pm_fte_plan_requests,pm_workspace.pm_fte_actual_entries,pm_workspace.pm_fte_week_sheets,pm_workspace.pm_fte_owner_reviews,pm_workspace.pm_fte_reopen_windows from public,anon,authenticated;
grant select,insert,update on pm_workspace.pm_task_supporters,pm_workspace.pm_fte_capacity_overrides,pm_workspace.pm_fte_capacity_requests,pm_workspace.pm_fte_plan_requests,pm_workspace.pm_fte_week_sheets,pm_workspace.pm_fte_owner_reviews,pm_workspace.pm_fte_reopen_windows to pm_workspace_writer;
grant select,insert,update,delete on pm_workspace.pm_fte_plan_allocations,pm_workspace.pm_fte_actual_entries to pm_workspace_writer;

create policy pm_task_supporters_runtime on pm_workspace.pm_task_supporters to pm_workspace_writer using(true) with check(true);
create policy pm_fte_capacity_overrides_runtime on pm_workspace.pm_fte_capacity_overrides to pm_workspace_writer using(true) with check(true);
create policy pm_fte_capacity_requests_runtime on pm_workspace.pm_fte_capacity_requests to pm_workspace_writer using(true) with check(true);
create policy pm_fte_plan_allocations_runtime on pm_workspace.pm_fte_plan_allocations to pm_workspace_writer using(true) with check(true);
create policy pm_fte_plan_requests_runtime on pm_workspace.pm_fte_plan_requests to pm_workspace_writer using(true) with check(true);
create policy pm_fte_actual_entries_runtime on pm_workspace.pm_fte_actual_entries to pm_workspace_writer using(true) with check(true);
create policy pm_fte_week_sheets_runtime on pm_workspace.pm_fte_week_sheets to pm_workspace_writer using(true) with check(true);
create policy pm_fte_owner_reviews_runtime on pm_workspace.pm_fte_owner_reviews to pm_workspace_writer using(true) with check(true);
create policy pm_fte_reopen_windows_runtime on pm_workspace.pm_fte_reopen_windows to pm_workspace_writer using(true) with check(true);
