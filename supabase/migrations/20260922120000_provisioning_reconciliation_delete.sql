-- PM Workspace 2.0 provisioning reconciliation requires removal of stale source assignments.
-- The runtime role remains least-privilege: DELETE is granted only on the assignment table.

grant delete on pm_workspace.pm_provisioning_assignments to pm_workspace_writer;
