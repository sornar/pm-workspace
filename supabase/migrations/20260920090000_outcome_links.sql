-- Explicit PM-owned relationships. KPI records may use a separate connection,
-- so no cross-store foreign key or copied KPI payload is introduced.
create table pm_workspace.pm_outcome_links (
 scope text not null,
 position integer not null check(position >= 0),
 id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
 "kpiId" bigint not null check("kpiId" between 1 and 9007199254740991),
 "targetKind" text not null check("targetKind" in ('project','task')),
 "targetId" text not null check("targetId" ~ '^[A-Za-z0-9_-]{1,128}$'),
 version integer not null check(version > 0),
 "createdBy" text not null,
 "createdAt" timestamptz not null,
 "updatedAt" timestamptz not null,
 primary key(scope,id),
 unique(scope,"kpiId","targetKind","targetId"),
 foreign key(scope,"createdBy") references pm_workspace.pm_members(scope,id) deferrable initially deferred,
 check("updatedAt" >= "createdAt")
);
create index pm_outcome_links_target on pm_workspace.pm_outcome_links(scope,"targetKind","targetId","kpiId");
alter table pm_workspace.pm_outcome_links enable row level security;
revoke all on pm_workspace.pm_outcome_links from public,anon,authenticated;
-- Explicit unlink removes only the relationship; immutable PM audit/receipts remain.
grant select,insert,update,delete on pm_workspace.pm_outcome_links to pm_workspace_writer;
create policy pm_outcome_links_runtime on pm_workspace.pm_outcome_links
 to pm_workspace_writer using(true) with check(true);
