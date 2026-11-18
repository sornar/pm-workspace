-- Additive private control-plane hardening. Existing audit payloads remain immutable.
alter table pm_workspace.activity_events add column detail_en text not null default '';
grant update(detail_en) on pm_workspace.activity_events to pm_workspace_writer;
create index activity_events_page on pm_workspace.activity_events(scope,created_at desc,id desc) where action<>'LOGIN_SUCCESS';
create index activity_events_actor_page on pm_workspace.activity_events(scope,actor_id,created_at desc,id desc) where action<>'LOGIN_SUCCESS';
create index activity_events_action_page on pm_workspace.activity_events(scope,action,created_at desc,id desc);
create table pm_workspace.login_buckets (
 bucket text not null check(bucket ~ '^[a-f0-9]{64}$'),
 minute_bucket bigint not null,
 hits bigint not null check(hits>0),
 primary key(bucket,minute_bucket)
);
create index login_buckets_expiry on pm_workspace.login_buckets(minute_bucket);
alter table pm_workspace.login_buckets enable row level security;
revoke all on pm_workspace.login_buckets from public,anon,authenticated;
grant select,insert,update,delete on pm_workspace.login_buckets to pm_workspace_writer;
create policy writer_login_buckets on pm_workspace.login_buckets to pm_workspace_writer using(true) with check(true);
comment on column pm_workspace.activity_events.detail_en is 'Derived English search text only; original audit payload remains immutable.';
comment on table pm_workspace.login_buckets is 'HMAC keyed login attempt counters, shared across application instances. Old buckets expire after ten minutes.';
