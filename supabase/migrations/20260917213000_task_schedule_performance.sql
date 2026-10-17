-- Task schedule performance: explicit planned start plus private per-task schedule history.
alter table pm_workspace.pm_tasks
 add column "plannedStartDate" date;

alter table pm_workspace.pm_tasks
 add constraint pm_tasks_schedule_dates
 check("plannedStartDate" is null or "dueDate" is null or "plannedStartDate" <= "dueDate");

create table pm_workspace.pm_schedule_documents (
 scope text not null,
 position integer not null check(position >= 0),
 id text not null check(length(id) between 1 and 128),
 document jsonb not null check(jsonb_typeof(document) = 'object'),
 primary key(scope,id),
 foreign key(scope,id) references pm_workspace.pm_tasks(scope,id) deferrable initially deferred
);
alter table pm_workspace.pm_schedule_documents enable row level security;
revoke all on pm_workspace.pm_schedule_documents from public,anon,authenticated;
grant select,insert,update on pm_workspace.pm_schedule_documents to pm_workspace_writer;
create policy pm_schedule_documents_runtime on pm_workspace.pm_schedule_documents
 to pm_workspace_writer using(true) with check(true);
