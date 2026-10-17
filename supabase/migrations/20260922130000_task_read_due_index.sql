-- PM Workspace 2.0 hardening: keep paginated Task reads ordered without sorting the full workspace set.
-- PostgreSQL B-tree ASC order places NULL due dates last, matching Task List semantics.

create index pm_tasks_scope_due_position
 on pm_workspace.pm_tasks(scope,"dueDate",position);
