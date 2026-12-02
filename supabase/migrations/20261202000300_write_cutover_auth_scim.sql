-- Add authenticated internal Workspace writers without admitting unrelated jobs.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

DO $phase$
DECLARE current_phase text;
BEGIN
  SELECT phase INTO STRICT current_phase FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF current_phase = 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before adding auth and SCIM';
  END IF;
END;
$phase$;

ALTER TABLE pm_cutover.admission DROP CONSTRAINT admission_lane_check,
  ADD CONSTRAINT admission_lane_check CHECK (lane IN ('classic', 'period', 'workspace', 'bau', 'auth', 'scim', 'limiter')),
  ADD COLUMN limiter_consumed boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT limiter_consumed OR (lane = 'limiter' AND claim_xid IS NOT NULL));
ALTER TABLE pm_cutover.inherited_hold DROP CONSTRAINT inherited_hold_lane_check,
  ADD CONSTRAINT inherited_hold_lane_check CHECK (lane IN ('classic', 'period', 'workspace', 'bau', 'auth', 'scim', 'limiter'));

INSERT INTO pm_cutover.inherited_hold (scope, lane)
  SELECT '*', x.lane FROM (VALUES ('auth'), ('scim'), ('limiter')) AS x(lane)
  WHERE EXISTS (SELECT FROM pm_cutover.state WHERE singleton AND phase = 'closed')
  ON CONFLICT (scope, lane) DO NOTHING;

-- Legacy login_buckets intentionally remains untouched. Its opaque keys
-- cannot be attributed to a Workspace. An enrolled limiter uses this private
-- relation through an exact-claim entry point and has no table grants.
CREATE TABLE pm_cutover.limiter_buckets (
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 250 AND scope <> '*'),
  bucket text NOT NULL CHECK (bucket ~ '^[a-f0-9]{64}$'),
  minute_bucket bigint NOT NULL,
  hits bigint NOT NULL CHECK (hits > 0),
  PRIMARY KEY (scope, bucket, minute_bucket)
);
CREATE INDEX cutover_limiter_expiry ON pm_cutover.limiter_buckets (scope, minute_bucket);

CREATE OR REPLACE FUNCTION pm_cutover.store_for_lane(p_lane text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_lane IN ('classic', 'period') THEN 'kpi'
    WHEN p_lane IN ('workspace', 'bau', 'auth', 'scim', 'limiter') THEN 'workspace'
  END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.scope_held(p_scope text, p_lane text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM pm_cutover.inherited_hold AS h
    WHERE h.lane = p_lane AND h.released_at IS NULL
      AND (h.scope IN (p_scope, '*') OR p_lane = 'classic')
  ) OR EXISTS (
    SELECT FROM pm_cutover.admission AS a
    WHERE a.lane = p_lane AND a.status = 'quarantined'
      AND (a.scope = p_scope OR p_lane = 'classic')
  ) OR (
    p_lane = 'limiter' AND NOT EXISTS (
      SELECT FROM pm_cutover.cutoff AS c WHERE c.epoch = 0
        AND floor(extract(epoch FROM statement_timestamp()) / 60) > floor(extract(epoch FROM c.closed_at) / 60)
    )
  );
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
        ('*', 'auth'), ('*', 'scim'), ('*', 'limiter')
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

CREATE FUNCTION pm_cutover.internal_target_lanes()
RETURNS TABLE (table_name text, lane text)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  VALUES
    ('pm_members', 'auth'), ('pm_registrations', 'auth'), ('pm_member_logins', 'auth'),
    ('activity_events', 'auth'), ('pm_event_requests', 'auth'),
    ('pm_members', 'scim'), ('pm_workspace_roles', 'scim'), ('pm_team_memberships', 'scim'),
    ('pm_provisioning_group_mappings', 'scim'), ('pm_provisioning_assignments', 'scim'),
    ('pm_deprovision_requests', 'scim'), ('pm_provisioning_users', 'scim');
$$;

CREATE OR REPLACE FUNCTION pm_cutover.guard_workspace_effect()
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
  IF TG_OP = 'TRUNCATE' OR route.phase IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Workspace write held';
  END IF;
  writer_oid := pm_cutover.session_writer(route, 'workspace');
  SELECT a.lane, a.status INTO admitted_lane, admitted_status FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
      AND a.scope = route.scope AND a.epoch = route.epoch AND a.status IN ('reserved', 'committed');
  IF admitted_lane IS NULL OR NOT (
    admitted_lane = allowed_lane
    OR (allowed_lane = 'shared' AND admitted_lane IN ('workspace', 'bau'))
    OR (TG_TABLE_SCHEMA = 'pm_workspace' AND EXISTS (
      SELECT FROM pm_cutover.internal_target_lanes() AS t WHERE t.table_name = TG_TABLE_NAME AND t.lane = admitted_lane
    ))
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

-- AFTER triggers distinguish real inserts from INSERT ... ON CONFLICT UPDATE.
-- A mismatch raises inside the same transaction and leaves no native effect.
CREATE FUNCTION pm_cutover.guard_internal_delta()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  admitted_lane text;
  before_row jsonb;
  after_row jsonb;
  valid boolean := false;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN RETURN NULL; END IF;
  SELECT a.lane INTO admitted_lane FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned()
      AND a.claim_login = pm_cutover.session_writer(route, 'workspace')
      AND a.scope = route.scope AND a.epoch = route.epoch AND a.status IN ('reserved', 'committed');
  IF admitted_lane IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'internal effect has no matching transaction claim';
  END IF;
  IF admitted_lane NOT IN ('auth', 'scim') THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;

  IF admitted_lane = 'auth' THEN
    CASE TG_TABLE_NAME
      WHEN 'pm_members' THEN
        IF TG_OP = 'INSERT' THEN
          valid := after_row->>'id' ~ '^usr_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
            AND after_row->>'role' = 'MEMBER' AND after_row->'active' = 'false'::jsonb
            AND after_row->'version' = '1'::jsonb AND after_row->>'googleSub' <> '';
        ELSIF TG_OP = 'UPDATE' THEN
          valid := before_row->'active' = 'true'::jsonb AND before_row->>'googleSub' = '' AND after_row->>'googleSub' <> ''
            AND (after_row->>'version')::bigint = (before_row->>'version')::bigint + 1
            AND (after_row - ARRAY['googleSub', 'version']) = (before_row - ARRAY['googleSub', 'version']);
        END IF;
      WHEN 'pm_registrations' THEN
        valid := TG_OP = 'INSERT' AND after_row->>'status' = 'pending' AND after_row->>'id' ~ '^usr_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
      WHEN 'pm_member_logins' THEN
        valid := TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (after_row - 'at') = (before_row - 'at'));
      WHEN 'activity_events' THEN
        valid := (
          after_row->>'action' IN ('LOGIN_SUCCESS', 'BIND_GOOGLE_ACCOUNT', 'REQUEST_GOOGLE_ACCESS')
          AND after_row->>'actor_id' = after_row->>'entity_id'
          AND after_row->'changes' = CASE WHEN after_row->>'action' = 'BIND_GOOGLE_ACCOUNT'
            THEN '{"bound":true}'::jsonb ELSE '{}'::jsonb END
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (after_row - 'detail_en') = (before_row - 'detail_en')))
        );
      WHEN 'pm_event_requests' THEN
        valid := TG_OP = 'INSERT' AND after_row->>'request_id' = '' AND after_row->>'request_hash' = '';
      ELSE NULL;
    END CASE;
  ELSE
    CASE TG_TABLE_NAME
      WHEN 'pm_members' THEN
        IF TG_OP = 'INSERT' THEN
          valid := after_row->>'id' ~ '^scim_usr_[0-9a-f]{24}$'
            AND after_row->>'role' = 'MEMBER' AND after_row->>'googleSub' = '' AND after_row->'version' = '1'::jsonb;
        ELSIF TG_OP = 'UPDATE' THEN
          valid := before_row->>'id' ~ '^scim_usr_[0-9a-f]{24}$'
            AND (after_row->>'version')::bigint = (before_row->>'version')::bigint + 1
            AND (after_row - ARRAY['name', 'email', 'active', 'version'])
              = (before_row - ARRAY['name', 'email', 'active', 'version']);
        END IF;
      WHEN 'pm_workspace_roles' THEN
        valid := after_row->>'id' ~ '^wr_scim_[0-9a-f]{20}$'
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (after_row - ARRAY['role', 'version', 'updated_at'])
            = (before_row - ARRAY['role', 'version', 'updated_at'])));
      WHEN 'pm_team_memberships' THEN
        valid := after_row->>'source' = 'SCIM'
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (after_row - ARRAY['role', 'active', 'version', 'updated_at'])
            = (before_row - ARRAY['role', 'active', 'version', 'updated_at'])));
      WHEN 'pm_provisioning_group_mappings' THEN
        valid := TG_OP = 'UPDATE' AND before_row->>'source' = 'SCIM'
          AND (after_row - ARRAY['display_name', 'version', 'updated_at'])
            = (before_row - ARRAY['display_name', 'version', 'updated_at']);
      WHEN 'pm_provisioning_assignments' THEN
        valid := (TG_OP = 'INSERT' OR before_row->>'source' = 'SCIM')
          AND (TG_OP = 'DELETE' OR after_row->>'source' = 'SCIM');
      WHEN 'pm_deprovision_requests' THEN
        valid := after_row->>'source' = 'SCIM' AND after_row->'desired_active' = 'false'::jsonb
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (after_row - ARRAY['desired_active', 'status', 'blockers', 'version', 'updated_at'])
            = (before_row - ARRAY['desired_active', 'status', 'blockers', 'version', 'updated_at'])));
      WHEN 'pm_provisioning_users' THEN
        valid := after_row->>'source' = 'SCIM'
          AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (after_row - ARRAY['user_name', 'display_name', 'active', 'version', 'updated_at'])
            = (before_row - ARRAY['user_name', 'display_name', 'active', 'version', 'updated_at'])));
      ELSE NULL;
    END CASE;
  END IF;
  IF valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'internal write exceeds its native effect';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION pm_cutover.complete_internal(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; writer_oid oid;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope OR writer_oid IS NULL
    OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest)
    OR p_lane NOT IN ('auth', 'scim', 'limiter') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'internal completion held';
  END IF;
  UPDATE pm_cutover.admission AS a SET status = 'committed', completed_at = clock_timestamp()
    WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
      AND a.scope = p_scope AND a.epoch = route.epoch AND a.lane = p_lane AND a.status = 'reserved'
      AND a.actor = p_actor AND a.request = p_request AND a.digest = p_digest
      AND (p_lane <> 'limiter' OR a.limiter_consumed);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'internal completion requires a matching transaction claim';
  END IF;
END;
$$;

CREATE FUNCTION pm_cutover.consume_limiter(p_scope text, p_buckets jsonb)
RETURNS TABLE (bucket text, hits bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; writer_oid oid; current_minute bigint;
BEGIN
  IF jsonb_typeof(p_buckets) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid limiter buckets';
  END IF;
  IF jsonb_array_length(p_buckets) NOT BETWEEN 1 AND 10 OR EXISTS (
    SELECT FROM jsonb_array_elements(p_buckets) AS item
    WHERE jsonb_typeof(item) <> 'object' OR NOT coalesce(item->>'key' ~ '^[a-f0-9]{64}$', false)
  ) OR (SELECT count(DISTINCT item->>'key') FROM jsonb_array_elements(p_buckets) AS item)
    <> jsonb_array_length(p_buckets) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid limiter buckets';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR writer_oid IS NULL OR pm_cutover.scope_held(p_scope, 'limiter') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'limiter write held';
  END IF;
  UPDATE pm_cutover.admission AS a SET limiter_consumed = true
    WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
      AND a.scope = p_scope AND a.epoch = route.epoch AND a.lane = 'limiter' AND a.status = 'reserved'
      AND NOT a.limiter_consumed;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'limiter write requires an unused transaction claim';
  END IF;
  current_minute := floor(extract(epoch FROM statement_timestamp()) / 60)::bigint;
  RETURN QUERY INSERT INTO pm_cutover.limiter_buckets AS tally (scope, bucket, minute_bucket, hits)
    SELECT p_scope, item->>'key', current_minute, 1 FROM jsonb_array_elements(p_buckets) AS item ORDER BY 2
    ON CONFLICT ON CONSTRAINT limiter_buckets_pkey DO UPDATE SET hits = tally.hits + 1
    RETURNING tally.bucket, tally.hits;
  DELETE FROM pm_cutover.limiter_buckets AS tally
    WHERE tally.scope = p_scope AND tally.minute_bucket < current_minute - 10;
END;
$$;

DO $triggers$
DECLARE target text;
BEGIN
  FOR target IN SELECT DISTINCT t.table_name FROM pm_cutover.internal_target_lanes() AS t
  LOOP
    EXECUTE format('CREATE TRIGGER pm_cutover_internal_delta AFTER INSERT OR UPDATE OR DELETE ON pm_workspace.%I
      FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_internal_delta()', target);
    EXECUTE format('ALTER TABLE pm_workspace.%I ENABLE ALWAYS TRIGGER pm_cutover_internal_delta', target);
  END LOOP;
END;
$triggers$;

REVOKE ALL ON TABLE pm_cutover.limiter_buckets
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer;
REVOKE ALL ON FUNCTION pm_cutover.internal_target_lanes(), pm_cutover.guard_internal_delta(),
  pm_cutover.complete_internal(text, text, text, text, text), pm_cutover.consume_limiter(text, jsonb)
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON TABLE pm_cutover.limiter_buckets FROM service_role;
    REVOKE ALL ON FUNCTION pm_cutover.internal_target_lanes(), pm_cutover.guard_internal_delta(),
      pm_cutover.complete_internal(text, text, text, text, text), pm_cutover.consume_limiter(text, jsonb)
      FROM service_role;
  END IF;
END;
$acl$;
ALTER TABLE pm_cutover.limiter_buckets OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.internal_target_lanes() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.guard_internal_delta() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.complete_internal(text, text, text, text, text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.consume_limiter(text, jsonb) OWNER TO pm_cutover_owner;
GRANT EXECUTE ON FUNCTION pm_cutover.complete_internal(text, text, text, text, text),
  pm_cutover.consume_limiter(text, jsonb) TO pm_workspace_writer;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
COMMIT;
