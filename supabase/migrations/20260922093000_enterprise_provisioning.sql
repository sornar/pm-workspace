-- PM Workspace 2.0 enterprise provisioning foundation.
-- Additive only: MANUAL remains authoritative until an administrator explicitly selects another source.

create table pm_workspace.pm_provisioning_config (
 scope text primary key,
 mode text not null check(mode in ('MANUAL','SCIM','GOOGLE_GROUP')),
 version integer not null check(version > 0),
 updated_at timestamptz not null,
 updated_by text not null,
 foreign key(scope,updated_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);

create table pm_workspace.pm_provisioning_assignments (
 scope text not null,
 external_id text not null check(length(external_id) between 1 and 128),
 member_id text not null,
 team_id text null references public.teams(team_id) on update restrict on delete restrict,
 role text not null check(role in ('WORKSPACE_ADMIN','TEAM_PM','TEAM_MEMBER')),
 source text not null check(source in ('SCIM','GOOGLE_GROUP')),
 primary key(scope,source,external_id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check((role='WORKSPACE_ADMIN' and team_id is null) or (role in ('TEAM_PM','TEAM_MEMBER') and team_id is not null))
);
create index pm_provisioning_assignments_member on pm_workspace.pm_provisioning_assignments(scope,member_id,source);

create table pm_workspace.pm_deprovision_requests (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 member_id text not null,
 source text not null check(source in ('SCIM','GOOGLE_GROUP')),
 desired_active boolean not null,
 status text not null check(status in ('PENDING','BLOCKED','COMPLETED')),
 blockers jsonb not null default '[]'::jsonb,
 version integer not null check(version > 0),
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(jsonb_typeof(blockers)='array'),
 check(updated_at >= created_at)
);
create index pm_deprovision_requests_member_status on pm_workspace.pm_deprovision_requests(scope,member_id,status);

alter table pm_workspace.pm_provisioning_config enable row level security;
alter table pm_workspace.pm_provisioning_assignments enable row level security;
alter table pm_workspace.pm_deprovision_requests enable row level security;

revoke all on pm_workspace.pm_provisioning_config from public,anon,authenticated;
revoke all on pm_workspace.pm_provisioning_assignments from public,anon,authenticated;
revoke all on pm_workspace.pm_deprovision_requests from public,anon,authenticated;

grant select,insert,update on pm_workspace.pm_provisioning_config to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_provisioning_assignments to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_deprovision_requests to pm_workspace_writer;

create policy pm_provisioning_config_runtime on pm_workspace.pm_provisioning_config to pm_workspace_writer using(true) with check(true);
create policy pm_provisioning_assignments_runtime on pm_workspace.pm_provisioning_assignments to pm_workspace_writer using(true) with check(true);
create policy pm_deprovision_requests_runtime on pm_workspace.pm_deprovision_requests to pm_workspace_writer using(true) with check(true);

-- Existing workspaces remain manual by default. The updater is the first active Workspace Admin compatibility row.
insert into pm_workspace.pm_provisioning_config(scope,mode,version,updated_at,updated_by)
select s.scope,'MANUAL',1,now(),wr.member_id
from pm_workspace.pm_storage s
join lateral (
 select r.member_id from pm_workspace.pm_workspace_roles r
 join pm_workspace.pm_members m on m.scope=r.scope and m.id=r.member_id and m.active=true
 where r.scope=s.scope and r.role='WORKSPACE_ADMIN'
 order by r.member_id limit 1
) wr on true;
