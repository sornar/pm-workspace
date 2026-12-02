-- Extend the private cutover protocol to native Workspace and BAU commands.
-- Compatibility still permits existing writes until the owner closes admission.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

DO $phase$
DECLARE current_phase text;
BEGIN
  SELECT phase INTO STRICT current_phase FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF current_phase = 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before adding Workspace and BAU';
  END IF;
END;
$phase$;

ALTER TABLE pm_cutover.writer DROP CONSTRAINT writer_store_check,
  ADD CONSTRAINT writer_store_check CHECK (store IN ('ingress', 'kpi', 'workspace'));
ALTER TABLE pm_cutover.admission DROP CONSTRAINT admission_lane_check,
  ADD CONSTRAINT admission_lane_check CHECK (lane IN ('classic', 'period', 'workspace', 'bau'));
ALTER TABLE pm_cutover.inherited_hold DROP CONSTRAINT inherited_hold_lane_check,
  ADD CONSTRAINT inherited_hold_lane_check CHECK (lane IN ('classic', 'period', 'workspace', 'bau'));

-- A closed KPI-only generation never recorded legacy Workspace or BAU work.
INSERT INTO pm_cutover.inherited_hold (scope, lane)
  SELECT '*', x.lane FROM (VALUES ('workspace'), ('bau')) AS x(lane)
  WHERE EXISTS (SELECT FROM pm_cutover.state WHERE singleton AND phase = 'closed')
  ON CONFLICT (scope, lane) DO NOTHING;

CREATE FUNCTION pm_cutover.store_for_lane(p_lane text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_lane
    WHEN 'classic' THEN 'kpi'
    WHEN 'period' THEN 'kpi'
    WHEN 'workspace' THEN 'workspace'
    WHEN 'bau' THEN 'workspace'
  END;
$$;

-- Every pinned pm_workspace table has an explicit classification. The
-- existing KPI triggers stay in place. Operational-only paths stay held.
CREATE FUNCTION pm_cutover.native_target_lanes()
RETURNS TABLE (target regclass, lane_mode text)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT c.oid::regclass, expected.lane_mode
  FROM (VALUES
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

CREATE OR REPLACE FUNCTION pm_cutover.eligible_writer(p_oid oid, p_login name, p_store text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM pg_roles AS r
    WHERE r.oid = p_oid AND r.rolname = p_login AND r.rolcanlogin
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT pg_has_role(r.oid, 'pm_cutover_owner'::regrole, 'MEMBER')
      AND NOT pg_has_role(r.oid, 'pg_database_owner'::regrole, 'MEMBER')
      AND NOT pg_has_role(r.oid, 'pg_write_all_data'::regrole, 'MEMBER')
      AND NOT EXISTS (
        SELECT FROM pm_cutover.native_target_lanes() AS t
        LEFT JOIN pg_class AS c ON c.oid = t.target
        WHERE c.oid IS NULL OR pg_has_role(r.oid, c.relowner, 'MEMBER')
      )
      AND CASE p_store
        WHEN 'ingress' THEN pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'MEMBER')
        WHEN 'kpi' THEN pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'MEMBER')
        WHEN 'workspace' THEN pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'MEMBER')
        ELSE false
      END
  );
$$;

CREATE OR REPLACE FUNCTION pm_cutover.valid_key(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(length(p_scope) BETWEEN 1 AND 250 AND p_scope <> '*'
    AND pm_cutover.store_for_lane(p_lane) IS NOT NULL AND length(p_actor) BETWEEN 1 AND 250
    AND length(p_request) BETWEEN 1 AND 250 AND p_digest ~ '^[0-9a-f]{64}$', false);
$$;

-- reserve and reject share valid_key, so both inherit this lane validation.
CREATE OR REPLACE FUNCTION pm_cutover.claim(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; writer_oid oid;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  writer_oid := pm_cutover.session_writer(route, pm_cutover.store_for_lane(p_lane));
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR writer_oid IS NULL OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest)
    OR pm_cutover.scope_held(p_scope, p_lane) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'write admission held';
  END IF;
  UPDATE pm_cutover.admission AS a SET claim_xid = pg_current_xact_id(), claim_login = writer_oid
    WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
      AND a.digest = p_digest AND a.epoch = route.epoch AND a.status = 'reserved' AND a.claim_xid IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'write reservation held';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.missing_outcome_held(p_scope text, p_lane text, p_actor text, p_request text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE;
BEGIN
  IF NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, repeat('0', 64)) THEN RETURN true; END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  RETURN route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR pm_cutover.session_writer(route, pm_cutover.store_for_lane(p_lane)) IS NULL
    OR pm_cutover.scope_held(p_scope, p_lane)
    OR EXISTS (SELECT FROM pm_cutover.admission AS a
      WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request);
END;
$$;

CREATE FUNCTION pm_cutover.guard_workspace_effect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  writer_oid oid;
  admitted_lane text;
  admitted_status text;
  allowed_lane text := TG_ARGV[0];
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF TG_OP = 'TRUNCATE' THEN RETURN NULL; END IF;
    RETURN NEW;
  END IF;
  IF allowed_lane = 'blocked' OR TG_OP = 'TRUNCATE' OR route.phase IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace write held';
  END IF;
  writer_oid := pm_cutover.session_writer(route, 'workspace');
  -- Workspace inserts its receipt before its audit. A committed marker may
  -- already be visible to later statements of the same uncommitted transaction.
  SELECT a.lane, a.status INTO admitted_lane, admitted_status FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
      AND a.scope = route.scope AND a.epoch = route.epoch AND a.status IN ('reserved', 'committed');
  IF admitted_lane IS NULL OR NOT (
    admitted_lane = allowed_lane OR (allowed_lane = 'shared' AND admitted_lane IN ('workspace', 'bau'))
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace write requires a matching lane claim';
  END IF;
  IF admitted_status = 'committed' AND (
    admitted_lane <> 'workspace' OR TG_TABLE_NAME NOT IN ('activity_events', 'pm_event_requests')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'only Workspace audit may follow its receipt';
  END IF;
  IF (TG_OP <> 'INSERT' AND OLD.scope IS DISTINCT FROM route.scope)
    OR (TG_OP <> 'DELETE' AND NEW.scope IS DISTINCT FROM route.scope) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace write scope held';
  END IF;
  IF TG_TABLE_NAME IN ('request_receipts', 'bau_receipts') AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace and BAU receipts are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION pm_cutover.complete_workspace_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  claimed pm_cutover.admission%ROWTYPE;
  receipt_lane text := TG_ARGV[0];
  receipt_digest text;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN RETURN NULL; END IF;
  SELECT a.* INTO claimed FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned()
      AND a.claim_login = pm_cutover.session_writer(route, 'workspace')
      AND a.scope = route.scope AND a.epoch = route.epoch AND a.status = 'reserved';
  IF NOT FOUND OR claimed.scope IS DISTINCT FROM NEW.scope OR claimed.actor IS DISTINCT FROM NEW.actor_id THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace receipt has no matching claim';
  END IF;
  IF receipt_lane = 'workspace' AND claimed.lane = 'bau' THEN
    -- BAU confirms create native Task receipts with derived IDs. Only the
    -- outer BAU receipt completes the admitted request.
    IF NEW.request_id !~ '^bau_[0-9a-f]{38}$' OR NEW.request_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'BAU Task receipt identity held';
    END IF;
    RETURN NULL;
  END IF;
  IF receipt_lane = 'workspace' THEN receipt_digest := NEW.request_hash;
  ELSE receipt_digest := NEW.body->>'hash';
  END IF;
  IF claimed.lane IS DISTINCT FROM receipt_lane OR claimed.request IS DISTINCT FROM NEW.request_id
    OR claimed.digest IS DISTINCT FROM receipt_digest THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace receipt does not match the claimed request';
  END IF;
  UPDATE pm_cutover.admission AS a SET status = 'committed', completed_at = clock_timestamp()
    WHERE a.ordinal = claimed.ordinal;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.close_generation()
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; water bigint; unknowns bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'cutoff requires read committed';
  END IF;
  SELECT * INTO STRICT route FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF route.phase = 'closed' THEN
    SELECT high_water INTO STRICT water FROM pm_cutover.cutoff WHERE epoch = route.epoch;
    RETURN water;
  END IF;
  IF route.phase = 'compatibility' THEN
    INSERT INTO pm_cutover.inherited_hold (scope, lane)
      VALUES ('*', 'classic'), ('*', 'period'), ('*', 'workspace'), ('*', 'bau')
      ON CONFLICT (scope, lane) DO UPDATE
      SET recorded_at = clock_timestamp(), released_at = NULL, resolution_ref = NULL;
  END IF;
  SELECT coalesce(max(ordinal), 0) INTO water FROM pm_cutover.admission;
  UPDATE pm_cutover.admission SET status = 'quarantined'
    WHERE epoch = route.epoch AND status = 'reserved';
  GET DIAGNOSTICS unknowns = ROW_COUNT;
  INSERT INTO pm_cutover.cutoff (epoch, high_water, quarantined_count) VALUES (route.epoch, water, unknowns);
  UPDATE pm_cutover.state SET phase = 'closed', scope = NULL, deployment = NULL WHERE singleton;
  RETURN water;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.reopen(p_deployment text, p_scope text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE next_epoch bigint; bindings integer;
BEGIN
  SELECT epoch + 1 INTO next_epoch FROM pm_cutover.state WHERE singleton AND phase = 'closed' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before reopening';
  END IF;
  UPDATE pm_cutover.writer AS w SET activated_epoch = next_epoch
    WHERE w.deployment = p_deployment AND w.scope = p_scope AND w.activated_epoch IS NULL
      AND pm_cutover.eligible_writer(w.login_oid, w.login_name, w.store);
  GET DIAGNOSTICS bindings = ROW_COUNT;
  IF bindings <> 3 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'fresh ingress, KPI and Workspace startup logins are required';
  END IF;
  UPDATE pm_cutover.state SET phase = 'open', epoch = next_epoch, scope = p_scope, deployment = p_deployment
    WHERE singleton;
  RETURN next_epoch;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.hold_scope(p_scope text, p_lane text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_scope IS NULL OR length(p_scope) NOT BETWEEN 1 AND 250 OR pm_cutover.store_for_lane(p_lane) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid write hold scope';
  END IF;
  PERFORM 1 FROM pm_cutover.state WHERE singleton FOR UPDATE;
  INSERT INTO pm_cutover.inherited_hold (scope, lane) VALUES (p_scope, p_lane)
    ON CONFLICT (scope, lane) DO UPDATE
    SET recorded_at = clock_timestamp(), released_at = NULL, resolution_ref = NULL;
  UPDATE pm_cutover.admission AS a SET status = 'quarantined'
    WHERE (p_scope = '*' OR a.scope = p_scope) AND a.lane = p_lane AND a.status = 'reserved';
END;
$$;

DO $triggers$
DECLARE entry record;
BEGIN
  IF EXISTS (SELECT FROM pm_cutover.native_target_lanes() AS t WHERE t.target IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'missing classified native table';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class AS c
    WHERE c.relnamespace = 'pm_workspace'::regnamespace AND c.relkind IN ('r', 'p')
      AND NOT EXISTS (SELECT FROM pm_cutover.native_target_lanes() AS t WHERE t.target = c.oid)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'unclassified native Workspace table';
  END IF;
  FOR entry IN SELECT * FROM pm_cutover.native_target_lanes() WHERE lane_mode <> 'existing'
  LOOP
    EXECUTE format('CREATE TRIGGER pm_cutover_effect BEFORE INSERT OR UPDATE OR DELETE ON %s
      FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_workspace_effect(%L)', entry.target, entry.lane_mode);
    EXECUTE format('CREATE TRIGGER pm_cutover_truncate BEFORE TRUNCATE ON %s
      FOR EACH STATEMENT EXECUTE FUNCTION pm_cutover.guard_workspace_effect(%L)', entry.target, entry.lane_mode);
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER pm_cutover_effect', entry.target);
    EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER pm_cutover_truncate', entry.target);
  END LOOP;
END;
$triggers$;

CREATE TRIGGER pm_cutover_receipt AFTER INSERT ON pm_workspace.request_receipts
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.complete_workspace_receipt('workspace');
CREATE TRIGGER pm_cutover_receipt AFTER INSERT ON pm_workspace.bau_receipts
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.complete_workspace_receipt('bau');
ALTER TABLE pm_workspace.request_receipts ENABLE ALWAYS TRIGGER pm_cutover_receipt;
ALTER TABLE pm_workspace.bau_receipts ENABLE ALWAYS TRIGGER pm_cutover_receipt;

REVOKE ALL ON FUNCTION pm_cutover.store_for_lane(text), pm_cutover.native_target_lanes(),
  pm_cutover.guard_workspace_effect(), pm_cutover.complete_workspace_receipt() FROM PUBLIC, anon, authenticated;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION pm_cutover.store_for_lane(text), pm_cutover.native_target_lanes(),
      pm_cutover.guard_workspace_effect(), pm_cutover.complete_workspace_receipt() FROM service_role;
  END IF;
END;
$acl$;
ALTER FUNCTION pm_cutover.store_for_lane(text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.native_target_lanes() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.guard_workspace_effect() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.complete_workspace_receipt() OWNER TO pm_cutover_owner;
GRANT USAGE ON SCHEMA pm_cutover TO pm_workspace_writer;
GRANT EXECUTE ON FUNCTION pm_cutover.claim(text, text, text, text, text),
  pm_cutover.missing_outcome_held(text, text, text, text) TO pm_workspace_writer;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
COMMIT;
