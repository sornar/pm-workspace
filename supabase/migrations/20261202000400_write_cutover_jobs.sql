-- Admit Google reconciliation and automation evaluation. Webhook delivery
-- remains unadmitted, including lease acquisition and finalization.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

DO $phase$
DECLARE current_phase text;
BEGIN
  SELECT phase INTO STRICT current_phase FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF current_phase = 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before adding job lanes';
  END IF;
END;
$phase$;

ALTER TABLE pm_cutover.admission DROP CONSTRAINT admission_lane_check,
  ADD CONSTRAINT admission_lane_check CHECK (
    lane IN ('classic', 'period', 'workspace', 'bau', 'auth', 'scim', 'limiter', 'google_groups', 'automation')
  ),
  ADD COLUMN automation_anchored boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT automation_anchored OR (lane = 'automation' AND claim_xid IS NOT NULL)),
  ADD CHECK (lane <> 'automation' OR status <> 'committed' OR automation_anchored);
ALTER TABLE pm_cutover.inherited_hold DROP CONSTRAINT inherited_hold_lane_check,
  ADD CONSTRAINT inherited_hold_lane_check CHECK (
    lane IN ('classic', 'period', 'workspace', 'bau', 'auth', 'scim', 'limiter', 'google_groups', 'automation')
  );

INSERT INTO pm_cutover.inherited_hold (scope, lane)
  SELECT '*', x.lane FROM (VALUES ('google_groups'), ('automation')) AS x(lane)
  WHERE EXISTS (SELECT FROM pm_cutover.state WHERE singleton AND phase = 'closed')
  ON CONFLICT (scope, lane) DO NOTHING;

CREATE OR REPLACE FUNCTION pm_cutover.store_for_lane(p_lane text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_lane IN ('classic', 'period') THEN 'kpi'
    WHEN p_lane IN ('workspace', 'bau', 'auth', 'scim', 'limiter', 'google_groups', 'automation') THEN 'workspace'
  END;
$$;

CREATE FUNCTION pm_cutover.automation_run_id(p_request text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_request ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.]tick$'
    THEN 'run_' || split_part(p_request, '.', 1) END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.valid_key(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(length(p_scope) BETWEEN 1 AND 250 AND p_scope <> '*'
    AND pm_cutover.store_for_lane(p_lane) IS NOT NULL AND length(p_actor) BETWEEN 1 AND 250
    AND length(p_request) BETWEEN 1 AND 250 AND p_digest ~ '^[0-9a-f]{64}$'
    AND (p_lane <> 'automation' OR pm_cutover.automation_run_id(p_request) IS NOT NULL), false);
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
      VALUES ('*', 'classic'), ('*', 'period'), ('*', 'workspace'), ('*', 'bau'),
        ('*', 'auth'), ('*', 'scim'), ('*', 'limiter'), ('*', 'google_groups'), ('*', 'automation')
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

CREATE OR REPLACE FUNCTION pm_cutover.internal_target_lanes()
RETURNS TABLE (table_name text, lane text)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  VALUES
    ('pm_members', 'auth'), ('pm_registrations', 'auth'), ('pm_member_logins', 'auth'),
    ('activity_events', 'auth'), ('pm_event_requests', 'auth'),
    ('pm_members', 'scim'), ('pm_workspace_roles', 'scim'), ('pm_team_memberships', 'scim'),
    ('pm_provisioning_group_mappings', 'scim'), ('pm_provisioning_assignments', 'scim'),
    ('pm_deprovision_requests', 'scim'), ('pm_provisioning_users', 'scim'),
    ('pm_provisioning_assignments', 'google_groups'), ('pm_team_memberships', 'google_groups'),
    ('pm_workspace_roles', 'google_groups'),
    ('pm_automation_occurrences', 'automation'), ('pm_notifications', 'automation'),
    ('pm_webhook_outbox', 'automation'), ('pm_automation_runs', 'automation');
$$;

CREATE FUNCTION pm_cutover.guard_job_delta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  claimed pm_cutover.admission%ROWTYPE;
  before_row jsonb;
  after_row jsonb;
  valid boolean := false;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN RETURN NULL; END IF;
  SELECT a.* INTO claimed FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned()
      AND a.claim_login = pm_cutover.session_writer(route, 'workspace')
      AND a.scope = route.scope AND a.epoch = route.epoch AND a.status IN ('reserved', 'committed');
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'job effect has no matching transaction claim';
  END IF;
  IF claimed.lane NOT IN ('google_groups', 'automation') THEN RETURN NULL; END IF;
  IF claimed.status <> 'reserved' OR claimed.automation_anchored THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'job effects are closed for this transaction';
  END IF;
  IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;

  IF claimed.lane = 'google_groups' THEN
    CASE TG_TABLE_NAME
      WHEN 'pm_provisioning_assignments' THEN
        valid := (TG_OP = 'INSERT' OR before_row->>'source' = 'GOOGLE_GROUP')
          AND (TG_OP = 'DELETE' OR after_row->>'source' = 'GOOGLE_GROUP');
      WHEN 'pm_team_memberships' THEN
        valid := after_row->>'source' = 'GOOGLE_GROUP'
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND
            (after_row - ARRAY['role', 'active', 'version', 'updated_at'])
              = (before_row - ARRAY['role', 'active', 'version', 'updated_at'])));
      WHEN 'pm_workspace_roles' THEN
        valid := after_row->>'id' ~ '^wr_google_group_[0-9a-f]{20}$'
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND
            (after_row - ARRAY['role', 'version', 'updated_at'])
              = (before_row - ARRAY['role', 'version', 'updated_at'])));
      ELSE NULL;
    END CASE;
  ELSE
    CASE TG_TABLE_NAME
      WHEN 'pm_automation_occurrences' THEN
        IF TG_OP = 'INSERT' THEN
          valid := after_row->>'id' ~ '^occ_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
            AND after_row->>'source_key' = after_row->>'subject_key'
            AND after_row->'matched_at' = after_row->'last_matched_at'
            AND after_row->'resolved_at' = 'null'::jsonb
            AND jsonb_typeof(after_row->'notification_ids') = 'array'
            AND jsonb_typeof(after_row->'outbox_ids') = 'array';
        ELSIF TG_OP = 'UPDATE' THEN
          valid := before_row->'resolved_at' = 'null'::jsonb
            AND (after_row->'resolved_at' = 'null'::jsonb OR after_row->'last_matched_at' = before_row->'last_matched_at')
            AND (after_row - ARRAY['last_matched_at', 'resolved_at'])
              = (before_row - ARRAY['last_matched_at', 'resolved_at']);
        END IF;
      WHEN 'pm_notifications' THEN
        valid := TG_OP = 'INSERT' AND after_row->>'id' ~ '^note_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
          AND after_row->'read_at' = 'null'::jsonb AND after_row->'version' = '1'::jsonb;
      WHEN 'pm_webhook_outbox' THEN
        valid := TG_OP = 'INSERT' AND after_row->>'id' ~ '^out_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
          AND after_row->>'event_type' = 'pm.automation.matched'
          AND after_row->'payload'->>'type' = after_row->>'event_type'
          AND after_row->>'status' = 'PENDING' AND after_row->'attempts' = '0'::jsonb
          AND after_row->'next_attempt_at' = after_row->'created_at'
          AND after_row->'lease_token' = 'null'::jsonb AND after_row->'lease_expires_at' = 'null'::jsonb
          AND after_row->'last_status' = 'null'::jsonb AND after_row->'last_error_code' = 'null'::jsonb
          AND after_row->'delivered_at' = 'null'::jsonb;
      WHEN 'pm_automation_runs' THEN
        valid := TG_OP = 'INSERT' AND after_row->>'id' = pm_cutover.automation_run_id(claimed.request)
          AND after_row->>'status' = 'COMPLETED' AND after_row->'error_code' = 'null'::jsonb
          AND after_row->'started_at' = after_row->'finished_at';
      ELSE NULL;
    END CASE;
  END IF;
  IF valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'job write exceeds its native effect';
  END IF;
  IF claimed.lane = 'automation' AND TG_TABLE_NAME = 'pm_automation_runs' THEN
    UPDATE pm_cutover.admission AS a SET automation_anchored = true
      WHERE a.ordinal = claimed.ordinal AND a.claim_xid = pg_current_xact_id_if_assigned()
        AND a.claim_login = claimed.claim_login AND a.status = 'reserved' AND NOT a.automation_anchored;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'automation run does not match its transaction claim';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.complete_internal(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; writer_oid oid;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope OR writer_oid IS NULL
    OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest)
    OR p_lane NOT IN ('auth', 'scim', 'limiter', 'google_groups', 'automation') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'internal completion held';
  END IF;
  UPDATE pm_cutover.admission AS a SET status = 'committed', completed_at = clock_timestamp()
    WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
      AND a.scope = p_scope AND a.epoch = route.epoch AND a.lane = p_lane AND a.status = 'reserved'
      AND a.actor = p_actor AND a.request = p_request AND a.digest = p_digest
      AND (p_lane <> 'limiter' OR a.limiter_consumed)
      AND (p_lane <> 'automation' OR a.automation_anchored);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'internal completion requires a matching transaction claim';
  END IF;
END;
$$;

DO $triggers$
DECLARE target text;
BEGIN
  FOR target IN SELECT DISTINCT t.table_name FROM pm_cutover.internal_target_lanes() AS t
    WHERE t.lane IN ('google_groups', 'automation')
  LOOP
    EXECUTE format('CREATE TRIGGER pm_cutover_job_delta AFTER INSERT OR UPDATE OR DELETE ON pm_workspace.%I
      FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_job_delta()', target);
    EXECUTE format('ALTER TABLE pm_workspace.%I ENABLE ALWAYS TRIGGER pm_cutover_job_delta', target);
  END LOOP;
END;
$triggers$;

REVOKE ALL ON FUNCTION pm_cutover.automation_run_id(text), pm_cutover.guard_job_delta()
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION pm_cutover.automation_run_id(text), pm_cutover.guard_job_delta() FROM service_role;
  END IF;
END;
$acl$;
ALTER FUNCTION pm_cutover.automation_run_id(text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.guard_job_delta() OWNER TO pm_cutover_owner;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
COMMIT;
