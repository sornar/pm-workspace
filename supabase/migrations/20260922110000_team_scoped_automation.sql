-- PM Workspace 2.0: scope 1.5 automation rules by Team without narrowing existing rules.
-- Existing rows remain NULL, which means workspace-level and Workspace Admin-only.

alter table pm_workspace.pm_automation_rules
 add column team_id text references public.teams(team_id) on update restrict on delete restrict;

create index pm_automation_rules_team
 on pm_workspace.pm_automation_rules(scope,team_id,id)
 where deleted_at is null;
