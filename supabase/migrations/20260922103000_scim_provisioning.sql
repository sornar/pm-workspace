-- PM Workspace 2.0 SCIM resource identity and secret-safe source configuration.
-- Additive only. No SCIM authority exists until an administrator selects SCIM mode and stores a token hash.

alter table pm_workspace.pm_provisioning_config
 add column scim_token_hashes jsonb not null default '[]'::jsonb,
 add constraint pm_provisioning_config_scim_token_hashes_array check(jsonb_typeof(scim_token_hashes)='array');

create table pm_workspace.pm_provisioning_users (
 scope text not null,
 external_id text not null check(length(external_id) between 1 and 128),
 member_id text not null,
 user_name text not null check(length(user_name) between 1 and 254),
 display_name text not null check(length(display_name) between 1 and 180),
 source text not null check(source in ('SCIM','GOOGLE_GROUP')),
 active boolean not null,
 version integer not null check(version > 0),
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,source,external_id),
 unique(scope,source,member_id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(updated_at >= created_at)
);
create index pm_provisioning_users_member on pm_workspace.pm_provisioning_users(scope,member_id,source);

create table pm_workspace.pm_provisioning_group_mappings (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 external_id text not null check(length(external_id) between 1 and 128),
 display_name text not null check(length(display_name) between 1 and 180),
 source text not null check(source in ('SCIM','GOOGLE_GROUP')),
 role text not null check(role in ('WORKSPACE_ADMIN','TEAM_PM','TEAM_MEMBER')),
 team_id text null references public.teams(team_id) on update restrict on delete restrict,
 version integer not null check(version > 0),
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,id),
 unique(scope,source,external_id),
 check((role='WORKSPACE_ADMIN' and team_id is null) or (role in ('TEAM_PM','TEAM_MEMBER') and team_id is not null)),
 check(updated_at >= created_at)
);
create index pm_provisioning_group_mappings_source on pm_workspace.pm_provisioning_group_mappings(scope,source,external_id);

alter table pm_workspace.pm_provisioning_users enable row level security;
alter table pm_workspace.pm_provisioning_group_mappings enable row level security;
revoke all on pm_workspace.pm_provisioning_users from public,anon,authenticated;
revoke all on pm_workspace.pm_provisioning_group_mappings from public,anon,authenticated;
grant select,insert,update on pm_workspace.pm_provisioning_users to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_provisioning_group_mappings to pm_workspace_writer;
create policy pm_provisioning_users_runtime on pm_workspace.pm_provisioning_users to pm_workspace_writer using(true) with check(true);
create policy pm_provisioning_group_mappings_runtime on pm_workspace.pm_provisioning_group_mappings to pm_workspace_writer using(true) with check(true);
