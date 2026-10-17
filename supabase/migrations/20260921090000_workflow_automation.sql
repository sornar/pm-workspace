-- PM Workspace 1.5 Workflow Automation: private server-owned runtime state.
-- All rows are workspace scoped; browser roles receive no direct table privileges.

create table pm_workspace.pm_automation_rules (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 name text not null check(char_length(name) between 1 and 100),
 enabled boolean not null default false,
 condition jsonb not null,
 effects jsonb not null,
 version integer not null check(version > 0),
 created_by text not null,
 created_at timestamptz not null,
 updated_at timestamptz not null,
 deleted_at timestamptz,
 primary key(scope,id),
 foreign key(scope,created_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(updated_at >= created_at)
);

create table pm_workspace.pm_automation_occurrences (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 rule_id text not null,
 rule_version integer not null check(rule_version > 0),
 subject_key text not null check(char_length(subject_key) between 1 and 512),
 source_key text not null check(char_length(source_key) between 1 and 512),
 condition_key text not null check(char_length(condition_key) between 1 and 512),
 matched_at timestamptz not null,
 last_matched_at timestamptz not null,
 resolved_at timestamptz,
 notification_ids jsonb not null default '[]'::jsonb,
 outbox_ids jsonb not null default '[]'::jsonb,
 primary key(scope,id),
 unique(scope,rule_id,subject_key,condition_key),
 foreign key(scope,rule_id) references pm_workspace.pm_automation_rules(scope,id) deferrable initially deferred,
 check(last_matched_at >= matched_at)
);

create table pm_workspace.pm_notifications (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 recipient_id text not null,
 rule_id text not null,
 occurrence_id text not null,
 subject_key text not null check(char_length(subject_key) between 1 and 512),
 title text not null check(char_length(title) between 1 and 500),
 summary text not null check(char_length(summary) <= 2000),
 href text not null check(char_length(href) between 1 and 2048),
 severity text not null check(severity in ('REMINDER','ESCALATION')),
 created_at timestamptz not null,
 read_at timestamptz,
 version integer not null check(version > 0),
 primary key(scope,id),
 foreign key(scope,recipient_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 foreign key(scope,rule_id) references pm_workspace.pm_automation_rules(scope,id) deferrable initially deferred,
 foreign key(scope,occurrence_id) references pm_workspace.pm_automation_occurrences(scope,id) deferrable initially deferred
);
create index pm_notifications_recipient on pm_workspace.pm_notifications(scope,recipient_id,read_at,created_at desc,id);

create table pm_workspace.pm_integration_endpoints (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 name text not null check(char_length(name) between 1 and 100),
 url text not null check(char_length(url) between 1 and 2048),
 encrypted_secret text not null,
 active boolean not null default true,
 version integer not null check(version > 0),
 created_by text not null,
 created_at timestamptz not null,
 updated_at timestamptz not null,
 deleted_at timestamptz,
 primary key(scope,id),
 foreign key(scope,created_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(updated_at >= created_at)
);

create table pm_workspace.pm_webhook_outbox (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 endpoint_id text not null,
 occurrence_id text not null,
 effect_index integer not null check(effect_index >= 0 and effect_index < 5),
 event_type text not null check(char_length(event_type) between 1 and 128),
 payload jsonb not null,
 status text not null check(status in ('PENDING','DELIVERED','DEAD')),
 attempts integer not null check(attempts between 0 and 5),
 next_attempt_at timestamptz not null,
 lease_token text,
 lease_expires_at timestamptz,
 last_status integer,
 last_error_code text,
 created_at timestamptz not null,
 delivered_at timestamptz,
 primary key(scope,id),
 unique(scope,occurrence_id,effect_index),
 foreign key(scope,endpoint_id) references pm_workspace.pm_integration_endpoints(scope,id) deferrable initially deferred,
 foreign key(scope,occurrence_id) references pm_workspace.pm_automation_occurrences(scope,id) deferrable initially deferred
);
create index pm_webhook_outbox_due on pm_workspace.pm_webhook_outbox(scope,status,next_attempt_at,id);

create table pm_workspace.pm_automation_runs (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 started_at timestamptz not null,
 finished_at timestamptz not null,
 rules_evaluated integer not null check(rules_evaluated >= 0),
 subjects_matched integer not null check(subjects_matched >= 0),
 occurrences_created integer not null check(occurrences_created >= 0),
 notifications_created integer not null check(notifications_created >= 0),
 outbox_created integer not null check(outbox_created >= 0),
 resolved integer not null check(resolved >= 0),
 status text not null check(status in ('COMPLETED','FAILED')),
 error_code text,
 primary key(scope,id),
 check(finished_at >= started_at)
);
create index pm_automation_runs_recent on pm_workspace.pm_automation_runs(scope,started_at desc,id);

alter table pm_workspace.pm_automation_rules enable row level security;
alter table pm_workspace.pm_automation_occurrences enable row level security;
alter table pm_workspace.pm_notifications enable row level security;
alter table pm_workspace.pm_integration_endpoints enable row level security;
alter table pm_workspace.pm_webhook_outbox enable row level security;
alter table pm_workspace.pm_automation_runs enable row level security;

revoke all on pm_workspace.pm_automation_rules from public,anon,authenticated;
revoke all on pm_workspace.pm_automation_occurrences from public,anon,authenticated;
revoke all on pm_workspace.pm_notifications from public,anon,authenticated;
revoke all on pm_workspace.pm_integration_endpoints from public,anon,authenticated;
revoke all on pm_workspace.pm_webhook_outbox from public,anon,authenticated;
revoke all on pm_workspace.pm_automation_runs from public,anon,authenticated;

grant select,insert,update on pm_workspace.pm_automation_rules to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_automation_occurrences to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_notifications to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_integration_endpoints to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_webhook_outbox to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_automation_runs to pm_workspace_writer;

create policy pm_automation_rules_runtime on pm_workspace.pm_automation_rules to pm_workspace_writer using(true) with check(true);
create policy pm_automation_occurrences_runtime on pm_workspace.pm_automation_occurrences to pm_workspace_writer using(true) with check(true);
create policy pm_notifications_runtime on pm_workspace.pm_notifications to pm_workspace_writer using(true) with check(true);
create policy pm_integration_endpoints_runtime on pm_workspace.pm_integration_endpoints to pm_workspace_writer using(true) with check(true);
create policy pm_webhook_outbox_runtime on pm_workspace.pm_webhook_outbox to pm_workspace_writer using(true) with check(true);
create policy pm_automation_runs_runtime on pm_workspace.pm_automation_runs to pm_workspace_writer using(true) with check(true);
