-- Private, workspace-scoped per-member saved-view preferences.
-- Domain validation owns document semantics; the existing writer transaction
-- persists these rows with command receipts and optimistic document versions.
create table pm_workspace.pm_user_preferences (
 scope text not null,
 position integer not null check(position >= 0),
 id text not null check(length(id) between 1 and 128),
 document jsonb not null check(jsonb_typeof(document) = 'object'),
 primary key(scope,id),
 foreign key(scope,id) references pm_workspace.pm_members(scope,id) deferrable initially deferred
);
alter table pm_workspace.pm_user_preferences enable row level security;
revoke all on pm_workspace.pm_user_preferences from public,anon,authenticated;
grant select,insert,update on pm_workspace.pm_user_preferences to pm_workspace_writer;
create policy pm_user_preferences_runtime on pm_workspace.pm_user_preferences
 to pm_workspace_writer using(true) with check(true);
