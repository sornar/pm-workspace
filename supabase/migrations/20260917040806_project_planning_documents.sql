-- Private, workspace-scoped templates, project plans and calendar configuration.
-- Domain validation owns versioned document semantics; the existing writer transaction
-- commits these rows with ordinary projects/tasks/FTE allocations and durable receipts.
create table pm_workspace.pm_planning_documents (
 scope text not null,
 position integer not null check(position >= 0),
 id text not null check(length(id) between 1 and 128),
 document jsonb not null check(jsonb_typeof(document) = 'object'),
 primary key(scope,id)
);
alter table pm_workspace.pm_planning_documents enable row level security;
revoke all on pm_workspace.pm_planning_documents from public,anon,authenticated;
grant select,insert,update on pm_workspace.pm_planning_documents to pm_workspace_writer;
create policy pm_planning_documents_runtime on pm_workspace.pm_planning_documents
 to pm_workspace_writer using(true) with check(true);
