-- PM Workspace 2.0 Multi-team Platform: additive Team-scoped access model.
-- Applying this migration alone MUST preserve 1.x access. Enforcement remains COMPATIBILITY until an explicit later cutover command.

create table pm_workspace.pm_workspace_roles (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 member_id text not null,
 role text not null check(role in ('WORKSPACE_ADMIN','USER')),
 version integer not null check(version > 0),
 created_at timestamptz not null,
 updated_at timestamptz not null,
 primary key(scope,id),
 unique(scope,member_id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(updated_at >= created_at)
);
create index pm_workspace_roles_member on pm_workspace.pm_workspace_roles(scope,member_id);

create table pm_workspace.pm_team_memberships (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 member_id text not null,
 team_id text not null references public.teams(team_id) on update restrict on delete restrict,
 role text not null check(role in ('TEAM_PM','TEAM_MEMBER')),
 active boolean not null,
 version integer not null check(version > 0),
 created_at timestamptz not null,
 updated_at timestamptz not null,
 source text not null check(source in ('MANUAL','SCIM','GOOGLE_GROUP')),
 primary key(scope,id),
 unique(scope,member_id,team_id),
 foreign key(scope,member_id) references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check(updated_at >= created_at)
);
create index pm_team_memberships_member_team on pm_workspace.pm_team_memberships(scope,member_id,team_id) where active=true;
create index pm_team_memberships_team_member on pm_workspace.pm_team_memberships(scope,team_id,member_id) where active=true;

create table pm_workspace.pm_project_teams (
 scope text not null,
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 project_id text not null,
 team_id text not null references public.teams(team_id) on update restrict on delete restrict,
 version integer not null check(version > 0),
 created_at timestamptz not null,
 primary key(scope,id),
 unique(scope,project_id,team_id),
 foreign key(scope,project_id) references pm_workspace.pm_projects(scope,id) deferrable initially deferred
);
create index pm_project_teams_project_team on pm_workspace.pm_project_teams(scope,project_id,team_id);
create index pm_project_teams_team_project on pm_workspace.pm_project_teams(scope,team_id,project_id);

create table pm_workspace.pm_access_cutover (
 scope text primary key,
 mode text not null check(mode in ('COMPATIBILITY','ENFORCED')),
 version integer not null check(version > 0),
 updated_at timestamptz not null,
 updated_by text not null,
 foreign key(scope,updated_by) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);

alter table pm_workspace.pm_workspace_roles enable row level security;
alter table pm_workspace.pm_team_memberships enable row level security;
alter table pm_workspace.pm_project_teams enable row level security;
alter table pm_workspace.pm_access_cutover enable row level security;

revoke all on pm_workspace.pm_workspace_roles from public,anon,authenticated;
revoke all on pm_workspace.pm_team_memberships from public,anon,authenticated;
revoke all on pm_workspace.pm_project_teams from public,anon,authenticated;
revoke all on pm_workspace.pm_access_cutover from public,anon,authenticated;

grant select,insert,update on pm_workspace.pm_workspace_roles to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_team_memberships to pm_workspace_writer;
grant select,insert,update,delete on pm_workspace.pm_project_teams to pm_workspace_writer;
grant select,insert,update on pm_workspace.pm_access_cutover to pm_workspace_writer;

create policy pm_workspace_roles_runtime on pm_workspace.pm_workspace_roles to pm_workspace_writer using(true) with check(true);
create policy pm_team_memberships_runtime on pm_workspace.pm_team_memberships to pm_workspace_writer using(true) with check(true);
create policy pm_project_teams_runtime on pm_workspace.pm_project_teams to pm_workspace_writer using(true) with check(true);
create policy pm_access_cutover_runtime on pm_workspace.pm_access_cutover to pm_workspace_writer using(true) with check(true);

-- Compatibility backfill: active legacy PMs become Workspace Admins.
insert into pm_workspace.pm_workspace_roles(scope,id,member_id,role,version,created_at,updated_at)
select m.scope,'wr_'||substr(md5(m.scope||':'||m."id"),1,32),m."id",'WORKSPACE_ADMIN',1,now(),now()
from pm_workspace.pm_members m
where m."active"=true and m."role"='PM';

-- Compatibility backfill: every active member can see every active Team until administrators narrow assignments.
insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source)
select m.scope,'tm_'||substr(md5(m.scope||':'||m."id"||':'||t.team_id),1,32),m."id",t.team_id,'TEAM_MEMBER',true,1,now(),now(),'MANUAL'
from pm_workspace.pm_members m
cross join public.teams t
where m."active"=true and t.is_active=true;

-- Compatibility backfill: every active Project initially spans every active Team.
insert into pm_workspace.pm_project_teams(scope,id,project_id,team_id,version,created_at)
select p.scope,'pt_'||substr(md5(p.scope||':'||p."id"||':'||t.team_id),1,32),p."id",t.team_id,1,now()
from pm_workspace.pm_projects p
cross join public.teams t
where p."archived"=false and t.is_active=true;

-- Compatibility is the only safe initial mode. The updater is the first active legacy PM for the scope.
insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by)
select s.scope,'COMPATIBILITY',1,now(),admin."id"
from pm_workspace.pm_storage s
join lateral (
 select m."id" from pm_workspace.pm_members m
 where m.scope=s.scope and m."active"=true and m."role"='PM'
 order by m.position,m."id" limit 1
) admin on true;
