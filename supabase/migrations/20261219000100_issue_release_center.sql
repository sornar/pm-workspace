-- Additive private documents. The writer still needs a workspace admission.
-- The previous application's relational projection and audit reader remain valid.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=pg_catalog;
DO $guard$
BEGIN
 IF NOT pg_has_role(current_user,'pm_cutover_owner','SET')
    OR NOT has_schema_privilege(current_user,'pm_workspace','CREATE') THEN
  RAISE EXCEPTION 'Existing migration authority required';
 END IF;
END;
$guard$;
SELECT set_config('pm_issue.executor',current_user,true);
DO $documents$
DECLARE relation_name text;
BEGIN
 FOREACH relation_name IN ARRAY ARRAY[
  'pm_issue_records',
  'pm_issue_comment',
  'pm_issue_attachment',
  'pm_issue_history',
  'pm_issue_relation',
  'pm_issue_watch',
  'pm_issue_rca',
  'pm_issue_sla',
  'pm_issue_config',
  'pm_issue_read',
  'pm_issue_release',
  'pm_issue_reservation'
 ] LOOP
  EXECUTE format('CREATE TABLE pm_workspace.%I (
   scope text NOT NULL, position integer NOT NULL CHECK(position >= 0),
   id text NOT NULL CHECK(length(id) BETWEEN 1 AND 210),
   document jsonb NOT NULL CHECK(jsonb_typeof(document) = ''object''),
   PRIMARY KEY(scope,id))', relation_name);
  EXECUTE format('ALTER TABLE pm_workspace.%I ENABLE ROW LEVEL SECURITY',relation_name);
  EXECUTE format('REVOKE ALL ON pm_workspace.%I FROM PUBLIC,anon,authenticated',relation_name);
  IF to_regrole('service_role') IS NOT NULL THEN
   EXECUTE format('REVOKE ALL ON pm_workspace.%I FROM service_role',relation_name);
  END IF;
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON pm_workspace.%I TO pm_workspace_writer',relation_name);
  EXECUTE format('CREATE POLICY private_runtime ON pm_workspace.%I TO pm_workspace_writer USING (true) WITH CHECK (true)',relation_name);
  -- Only the existing guard owner executes its private trigger function.
  -- This privilege exists solely on the new table inside this transaction.
  EXECUTE format('GRANT TRIGGER ON pm_workspace.%I TO pm_cutover_owner',relation_name);
  SET LOCAL ROLE pm_cutover_owner;
  EXECUTE format('CREATE TRIGGER pm_cutover_effect BEFORE INSERT OR UPDATE OR DELETE ON pm_workspace.%I
    FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_workspace_effect(''workspace'')',relation_name);
  EXECUTE format('CREATE TRIGGER pm_cutover_truncate BEFORE TRUNCATE ON pm_workspace.%I
    FOR EACH STATEMENT EXECUTE FUNCTION pm_cutover.guard_workspace_effect(''workspace'')',relation_name);
  PERFORM set_config('role',current_setting('pm_issue.executor'),true);
  EXECUTE format('REVOKE TRIGGER ON pm_workspace.%I FROM pm_cutover_owner',relation_name);
  EXECUTE format('ALTER TABLE pm_workspace.%I ENABLE ALWAYS TRIGGER pm_cutover_effect',relation_name);
  EXECUTE format('ALTER TABLE pm_workspace.%I ENABLE ALWAYS TRIGGER pm_cutover_truncate',relation_name);
 END LOOP;
END;
$documents$;

-- Extend the explicit native inventory and preserve its owner and grants.
SET LOCAL ROLE pm_cutover_owner;
CREATE OR REPLACE FUNCTION pm_cutover.native_target_lanes()
RETURNS TABLE (target regclass, lane_mode text)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT c.oid::regclass, expected.lane_mode
  FROM (VALUES
      ('pm_workspace', 'pm_issue_records', 'workspace'),
      ('pm_workspace', 'pm_issue_comment', 'workspace'),
      ('pm_workspace', 'pm_issue_attachment', 'workspace'),
      ('pm_workspace', 'pm_issue_history', 'workspace'),
      ('pm_workspace', 'pm_issue_relation', 'workspace'),
      ('pm_workspace', 'pm_issue_watch', 'workspace'),
      ('pm_workspace', 'pm_issue_rca', 'workspace'),
      ('pm_workspace', 'pm_issue_sla', 'workspace'),
      ('pm_workspace', 'pm_issue_config', 'workspace'),
      ('pm_workspace', 'pm_issue_read', 'workspace'),
      ('pm_workspace', 'pm_issue_release', 'workspace'),
      ('pm_workspace', 'pm_issue_reservation', 'workspace'),
      ('public', 'teams', 'existing'), ('public', 'kpis', 'existing'),
      ('pm_workspace', 'kpi_documents', 'existing'), ('pm_workspace', 'kpi_audit', 'existing'),
      ('pm_workspace', 'kpi_receipts', 'existing'), ('pm_workspace', 'kpi_period_cycles', 'existing'),
      ('pm_workspace', 'kpi_period_measurements', 'existing'),
      ('pm_workspace', 'kpi_period_publications', 'existing'),
      ('pm_workspace', 'kpi_period_receipts', 'existing'), ('pm_workspace', 'kpi_period_audit', 'existing'),
      ('pm_workspace', 'pm_tasks', 'shared'), ('pm_workspace', 'activity_events', 'shared'),
      ('pm_workspace', 'pm_event_requests', 'shared'), ('pm_workspace', 'request_receipts', 'shared'),
      ('pm_workspace', 'pm_members', 'workspace'), ('pm_workspace', 'pm_workstreams', 'workspace'),
      ('pm_workspace', 'pm_projects', 'workspace'), ('pm_workspace', 'pm_task_links', 'workspace'),
      ('pm_workspace', 'pm_task_updates', 'workspace'), ('pm_workspace', 'pm_task_hierarchy', 'workspace'),
      ('pm_workspace', 'pm_governance', 'workspace'), ('pm_workspace', 'pm_registrations', 'workspace'),
      ('pm_workspace', 'pm_task_supporters', 'workspace'),
      ('pm_workspace', 'pm_fte_capacity_overrides', 'workspace'),
      ('pm_workspace', 'pm_fte_capacity_requests', 'workspace'),
      ('pm_workspace', 'pm_fte_plan_allocations', 'workspace'),
      ('pm_workspace', 'pm_fte_plan_requests', 'workspace'),
      ('pm_workspace', 'pm_fte_actual_entries', 'workspace'),
      ('pm_workspace', 'pm_fte_week_sheets', 'workspace'),
      ('pm_workspace', 'pm_fte_owner_reviews', 'workspace'),
      ('pm_workspace', 'pm_fte_reopen_windows', 'workspace'),
      ('pm_workspace', 'pm_planning_documents', 'workspace'),
      ('pm_workspace', 'pm_schedule_documents', 'workspace'),
      ('pm_workspace', 'pm_user_preferences', 'workspace'),
      ('pm_workspace', 'pm_outcome_links', 'workspace'),
      ('pm_workspace', 'pm_automation_rules', 'workspace'),
      ('pm_workspace', 'pm_notifications', 'workspace'),
      ('pm_workspace', 'pm_integration_endpoints', 'workspace'),
      ('pm_workspace', 'pm_workspace_roles', 'workspace'),
      ('pm_workspace', 'pm_team_memberships', 'workspace'),
      ('pm_workspace', 'pm_project_teams', 'workspace'), ('pm_workspace', 'pm_access_cutover', 'workspace'),
      ('pm_workspace', 'pm_provisioning_config', 'workspace'),
      ('pm_workspace', 'pm_provisioning_group_mappings', 'workspace'),
      ('pm_workspace', 'bau_schedules', 'bau'), ('pm_workspace', 'bau_schedule_versions', 'bau'),
      ('pm_workspace', 'bau_occurrences', 'bau'), ('pm_workspace', 'bau_receipts', 'bau'),
      ('pm_workspace', 'pending_writes', 'blocked'), ('pm_workspace', 'login_buckets', 'blocked'),
      ('pm_workspace', 'pm_storage', 'blocked'), ('pm_workspace', 'pm_member_logins', 'blocked'),
      ('pm_workspace', 'pm_automation_occurrences', 'blocked'),
      ('pm_workspace', 'pm_webhook_outbox', 'blocked'), ('pm_workspace', 'pm_automation_runs', 'blocked'),
      ('pm_workspace', 'pm_provisioning_assignments', 'blocked'),
      ('pm_workspace', 'pm_deprovision_requests', 'blocked'),
      ('pm_workspace', 'pm_provisioning_users', 'blocked')
  ) AS expected(schema_name, table_name, lane_mode)
  LEFT JOIN pg_namespace AS n ON n.nspname = expected.schema_name
  LEFT JOIN pg_class AS c ON c.relnamespace = n.oid AND c.relname = expected.table_name
    AND c.relkind IN ('r', 'p');
$$;
SELECT set_config('role',current_setting('pm_issue.executor'),true);
COMMIT;
