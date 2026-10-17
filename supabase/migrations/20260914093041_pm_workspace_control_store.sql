-- Private control plane only. No changes to existing Smart KPI objects.
create schema pm_workspace;
revoke all on schema pm_workspace from public, anon, authenticated;
create role pm_workspace_writer nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
grant usage on schema pm_workspace to pm_workspace_writer;

create table pm_workspace.pending_writes (
 scope text primary key,
 id uuid not null unique,
 expected_fingerprint text not null check(expected_fingerprint ~ '^[a-f0-9]{64}$'),
 events jsonb not null check(jsonb_typeof(events)='array'),
 created_at timestamptz not null default now()
);
create table pm_workspace.request_receipts (
 scope text not null, actor_id text not null, request_id text not null,
 request_hash text not null, result jsonb not null,
 created_at timestamptz not null default now(),
 primary key(scope,actor_id,request_id)
);
create table pm_workspace.activity_events (
 scope text not null, id text not null, schema_version smallint not null default 1 check(schema_version=1),
 actor_id text not null, action text not null, entity_id text not null,
 detail text not null, created_at timestamptz not null, changes jsonb not null,
 primary key(scope,id)
);
create index activity_events_entity on pm_workspace.activity_events(scope,entity_id,created_at desc);
alter table pm_workspace.pending_writes enable row level security;
alter table pm_workspace.request_receipts enable row level security;
alter table pm_workspace.activity_events enable row level security;
revoke all on all tables in schema pm_workspace from public,anon,authenticated;
grant select,insert,delete on pm_workspace.pending_writes to pm_workspace_writer;
grant select,insert on pm_workspace.request_receipts,pm_workspace.activity_events to pm_workspace_writer;
create policy writer_pending on pm_workspace.pending_writes to pm_workspace_writer using(true) with check(true);
create policy writer_receipts on pm_workspace.request_receipts to pm_workspace_writer using(true) with check(true);
create policy writer_activity on pm_workspace.activity_events to pm_workspace_writer using(true) with check(true);
comment on table pm_workspace.pending_writes is 'Non-expiring external-write barrier. Never clear based on elapsed time or absence in a Sheets read.';
