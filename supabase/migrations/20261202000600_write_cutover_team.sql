-- A typed Team rename may invoke native cascades. Retired SQL remains held.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

DO $prerequisites$
DECLARE current_phase text;
BEGIN
  SELECT phase INTO STRICT current_phase FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF current_phase = 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before adding Team operations';
  END IF;
  IF to_regclass('public.app_users') IS NULL OR EXISTS (
    SELECT FROM (VALUES ('kpis', 'team'), ('user_team_access', 'team_name')) AS expected(relation_name, column_name)
    WHERE NOT EXISTS (
      SELECT FROM pg_constraint AS f
      JOIN pg_attribute AS child ON child.attrelid = f.conrelid AND child.attname = expected.column_name
      JOIN pg_attribute AS parent ON parent.attrelid = f.confrelid AND parent.attname = 'team_name'
      WHERE f.contype = 'f' AND f.convalidated AND f.confupdtype = 'c' AND f.confdeltype = 'r'
        AND f.conrelid = to_regclass('public.' || expected.relation_name) AND f.confrelid = 'public.teams'::regclass
        AND f.conkey = ARRAY[child.attnum] AND f.confkey = ARRAY[parent.attnum]
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'native Team display-name cascades are required';
  END IF;
  IF EXISTS (
    SELECT FROM (VALUES
      ('teams', 'pm_team_id_guard', 'pm_workspace', 'guard_team_id'),
      ('teams', 'pm_team_name_sync', 'pm_workspace', 'sync_kpi_team_name'),
      ('teams', 'teams_set_updated_at', 'private', 'set_managed_updated_at'),
      ('kpis', 'pm_kpi_active_team', 'pm_workspace', 'enforce_kpi_active_team'),
      ('kpis', 'pm_kpi_revision', 'pm_workspace', 'bump_kpi_revision'),
      ('kpis', 'set_kpis_updated_at', 'public', 'set_kpis_updated_at')
    ) AS expected(relation_name, trigger_name, handler_schema, handler_name)
    WHERE NOT EXISTS (
      SELECT FROM pg_trigger AS t JOIN pg_proc AS p ON p.oid = t.tgfoid
      JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE t.tgrelid = to_regclass('public.' || expected.relation_name) AND t.tgname = expected.trigger_name
        AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
        AND n.nspname = expected.handler_schema AND p.proname = expected.handler_name
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'native Team and KPI triggers are required';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pm_cutover_team_operator') THEN
    CREATE ROLE pm_cutover_team_operator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'pm_cutover_team_operator'
    AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'unexpected Team capability role';
  END IF;
END;
$prerequisites$;

ALTER TABLE pm_cutover.writer DROP CONSTRAINT writer_store_check,
  ADD CONSTRAINT writer_store_check CHECK (store IN ('ingress', 'kpi', 'workspace', 'team'));
ALTER TABLE pm_cutover.admission DROP CONSTRAINT admission_lane_check,
  ADD CONSTRAINT admission_lane_check CHECK (
    lane IN ('classic', 'period', 'workspace', 'bau', 'auth', 'scim', 'limiter', 'google_groups', 'automation', 'team')
  );
ALTER TABLE pm_cutover.inherited_hold DROP CONSTRAINT inherited_hold_lane_check,
  ADD CONSTRAINT inherited_hold_lane_check CHECK (
    lane IN ('classic', 'period', 'workspace', 'bau', 'auth', 'scim', 'limiter', 'google_groups', 'automation', 'team')
  );
INSERT INTO pm_cutover.inherited_hold (scope, lane)
  SELECT '*', 'team' WHERE EXISTS (SELECT FROM pm_cutover.state WHERE singleton AND phase = 'closed')
  ON CONFLICT (scope, lane) DO NOTHING;

CREATE TABLE pm_cutover.team_rename_permit (
  claim_xid xid8 PRIMARY KEY,
  admission_ordinal bigint UNIQUE NOT NULL REFERENCES pm_cutover.admission(ordinal),
  operator_oid oid NOT NULL REFERENCES pm_cutover.writer(login_oid),
  scope text NOT NULL,
  epoch bigint NOT NULL,
  team_id text NOT NULL,
  old_name text NOT NULL,
  new_name text NOT NULL,
  parent_written boolean NOT NULL DEFAULT false
);
CREATE TABLE pm_cutover.team_rename_receipt (
  admission_ordinal bigint PRIMARY KEY REFERENCES pm_cutover.admission(ordinal),
  result jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION pm_cutover.store_for_lane(p_lane text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_lane IN ('classic', 'period') THEN 'kpi'
    WHEN p_lane IN ('workspace', 'bau', 'auth', 'scim', 'limiter', 'google_groups', 'automation') THEN 'workspace'
    WHEN p_lane = 'team' THEN 'team'
  END;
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
      AND NOT EXISTS (
        SELECT FROM (VALUES ('app_users'), ('user_team_access')) AS expected(relation_name)
        LEFT JOIN pg_namespace AS n ON n.nspname = 'public'
        LEFT JOIN pg_class AS c ON c.relnamespace = n.oid AND c.relname = expected.relation_name AND c.relkind = 'r'
        WHERE c.oid IS NULL OR pg_has_role(r.oid, c.relowner, 'MEMBER')
      )
      AND CASE p_store
        WHEN 'ingress' THEN pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_cutover_team_operator'::regrole, 'MEMBER')
        WHEN 'kpi' THEN pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_cutover_team_operator'::regrole, 'MEMBER')
        WHEN 'workspace' THEN pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_cutover_team_operator'::regrole, 'MEMBER')
        WHEN 'team' THEN pg_has_role(r.oid, 'pm_cutover_team_operator'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'MEMBER')
          AND NOT pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'MEMBER')
        ELSE false
      END
  );
$$;

CREATE OR REPLACE FUNCTION pm_cutover.scope_held(p_scope text, p_lane text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM pm_cutover.inherited_hold AS h
    WHERE h.released_at IS NULL
      AND ((p_lane IN ('classic', 'team') AND h.lane IN ('classic', 'team'))
        OR (h.lane = p_lane AND h.scope IN (p_scope, '*')))
  ) OR EXISTS (
    SELECT FROM pm_cutover.admission AS a
    WHERE a.status = 'quarantined'
      AND ((p_lane IN ('classic', 'team') AND a.lane IN ('classic', 'team'))
        OR (a.lane = p_lane AND a.scope = p_scope))
  ) OR (
    p_lane = 'limiter' AND NOT EXISTS (
      SELECT FROM pm_cutover.cutoff AS c WHERE c.epoch = 0
        AND floor(extract(epoch FROM statement_timestamp()) / 60) > floor(extract(epoch FROM c.closed_at) / 60)
    )
  );
$$;

CREATE OR REPLACE FUNCTION pm_cutover.reserve(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; prior pm_cutover.admission%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest) THEN
    RETURN 'held';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR pm_cutover.session_writer(route, 'ingress') IS NULL
    OR (p_lane = 'team' AND NOT EXISTS (
      SELECT FROM pm_cutover.writer AS w
      WHERE w.scope = route.scope AND w.deployment = route.deployment AND w.store = 'team'
        AND w.activated_epoch = route.epoch AND pm_cutover.eligible_writer(w.login_oid, w.login_name, w.store)
    )) THEN
    RETURN 'held';
  END IF;
  IF p_lane = 'team' THEN
    SELECT * INTO prior FROM pm_cutover.admission AS a
      WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
        AND a.status = 'committed';
    IF FOUND THEN
      RETURN CASE WHEN prior.digest = p_digest THEN 'committed' ELSE 'conflict' END;
    END IF;
  END IF;
  IF pm_cutover.scope_held(p_scope, p_lane) THEN RETURN 'held'; END IF;
  INSERT INTO pm_cutover.admission (scope, lane, actor, request, digest, epoch)
    VALUES (p_scope, p_lane, p_actor, p_request, p_digest, route.epoch)
    ON CONFLICT (scope, lane, actor, request) DO NOTHING;
  IF FOUND THEN RETURN 'reserved'; END IF;
  SELECT * INTO STRICT prior FROM pm_cutover.admission AS a
    WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request;
  IF prior.digest <> p_digest THEN RETURN 'conflict'; END IF;
  RETURN CASE WHEN prior.status = 'committed' THEN 'committed' ELSE 'held' END;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.reopen(p_deployment text, p_scope text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE next_epoch bigint;
BEGIN
  SELECT epoch + 1 INTO next_epoch FROM pm_cutover.state WHERE singleton AND phase = 'closed' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before reopening';
  END IF;
  UPDATE pm_cutover.writer AS w SET activated_epoch = next_epoch
    WHERE w.deployment = p_deployment AND w.scope = p_scope AND w.activated_epoch IS NULL
      AND pm_cutover.eligible_writer(w.login_oid, w.login_name, w.store);
  IF (SELECT count(*) FROM pm_cutover.writer AS w
    WHERE w.deployment = p_deployment AND w.scope = p_scope AND w.activated_epoch = next_epoch
      AND w.store IN ('ingress', 'kpi', 'workspace')) <> 3 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'fresh ingress, KPI and Workspace startup logins are required';
  END IF;
  UPDATE pm_cutover.state SET phase = 'open', epoch = next_epoch, scope = p_scope, deployment = p_deployment
    WHERE singleton;
  RETURN next_epoch;
END;
$$;

CREATE FUNCTION pm_cutover.team_rename_digest(p_team_id text, p_old_name text, p_new_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array('team.rename', p_team_id, p_old_name, p_new_name)::text, 'UTF8')), 'hex');
$$;

CREATE FUNCTION pm_cutover.active_team_rename(p_route pm_cutover.state)
RETURNS pm_cutover.team_rename_permit LANGUAGE sql VOLATILE SET search_path = pg_catalog AS $$
  SELECT p FROM pm_cutover.team_rename_permit AS p
  JOIN pm_cutover.admission AS a ON a.ordinal = p.admission_ordinal
  WHERE p.claim_xid = pg_current_xact_id_if_assigned()
    AND p.operator_oid = pm_cutover.session_writer(p_route, 'team')
    AND p.scope = (p_route).scope AND p.epoch = (p_route).epoch
    AND a.lane = 'team' AND a.scope = p.scope AND a.epoch = p.epoch
    AND a.claim_xid = p.claim_xid AND a.claim_login = p.operator_oid AND a.status = 'reserved';
$$;

CREATE FUNCTION pm_cutover.team_kpi_delta_allowed(
  p_permit pm_cutover.team_rename_permit, p_before jsonb, p_after jsonb, p_final boolean
)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT coalesce((p_permit).parent_written AND p_before->>'team_id' = (p_permit).team_id
    AND p_before->>'team' = (p_permit).old_name AND p_after->>'team' = (p_permit).new_name
    AND CASE WHEN p_final THEN
      (p_after - ARRAY['team', 'updated_at', 'pm_revision']) = (p_before - ARRAY['team', 'updated_at', 'pm_revision'])
      AND (p_after->>'pm_revision')::bigint = (p_before->>'pm_revision')::bigint + 1
      AND p_after->'updated_at' = to_jsonb(transaction_timestamp())
    ELSE (p_after - 'team') = (p_before - 'team') END, false);
$$;

CREATE OR REPLACE FUNCTION pm_cutover.guard_effect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  writer_oid oid;
  v_lane text := TG_ARGV[0];
  team_permit pm_cutover.team_rename_permit%ROWTYPE;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF TG_OP = 'TRUNCATE' THEN RETURN NULL; END IF;
    RETURN NEW;
  END IF;
  IF v_lane = 'team' OR TG_OP = 'TRUNCATE' OR route.phase IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI write held';
  END IF;
  IF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'kpis' AND TG_OP = 'UPDATE' THEN
    team_permit := pm_cutover.active_team_rename(route);
    IF team_permit.admission_ordinal IS NOT NULL THEN
      IF NOT pm_cutover.team_kpi_delta_allowed(team_permit, to_jsonb(OLD), to_jsonb(NEW), false) THEN
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI cascade exceeds its Team rename';
      END IF;
      RETURN NEW;
    END IF;
  END IF;
  writer_oid := pm_cutover.session_writer(route, 'kpi');
  IF writer_oid IS NULL OR NOT EXISTS (
    SELECT FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
      AND a.scope = route.scope AND a.lane = v_lane AND a.epoch = route.epoch AND a.status = 'reserved'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI write requires a matching claim';
  END IF;
  IF v_lane = 'period' THEN
    IF (TG_OP <> 'INSERT' AND OLD.scope IS DISTINCT FROM route.scope)
      OR (TG_OP <> 'DELETE' AND NEW.scope IS DISTINCT FROM route.scope) THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI write scope held';
    END IF;
  ELSIF TG_TABLE_NAME = 'kpi_documents' THEN
    IF (TG_OP <> 'INSERT' AND OLD.kind = 'system') OR (TG_OP <> 'DELETE' AND NEW.kind = 'system') THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'legacy system document held';
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('kpi_receipts', 'kpi_period_receipts') AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI receipts are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION pm_cutover.guard_team_effect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; team_permit pm_cutover.team_rename_permit%ROWTYPE;
        before_row jsonb; after_row jsonb; valid boolean := false;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN
    IF TG_OP = 'TRUNCATE' OR TG_WHEN = 'AFTER' THEN RETURN NULL; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF route.phase IS DISTINCT FROM 'open' OR TG_OP <> 'UPDATE' OR TG_TABLE_NAME = 'app_users' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'legacy Team write held';
  END IF;
  team_permit := pm_cutover.active_team_rename(route);
  IF team_permit.admission_ordinal IS NULL THEN
    -- Ordinary Classic writes are checked by their existing BEFORE guard.
    IF TG_TABLE_NAME = 'kpis' AND TG_WHEN = 'AFTER' THEN RETURN NULL; END IF;
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team write requires an exact rename claim';
  END IF;
  before_row := to_jsonb(OLD);
  after_row := to_jsonb(NEW);
  CASE TG_TABLE_NAME
    WHEN 'teams' THEN
      valid := before_row->>'team_id' = team_permit.team_id AND before_row->>'team_name' = team_permit.old_name
        AND after_row->>'team_name' = team_permit.new_name
        AND CASE WHEN TG_WHEN = 'BEFORE' THEN NOT team_permit.parent_written
          AND (after_row - 'team_name') = (before_row - 'team_name')
        ELSE team_permit.parent_written
          AND (after_row - ARRAY['team_name', 'updated_at']) = (before_row - ARRAY['team_name', 'updated_at'])
          AND after_row->'updated_at' = to_jsonb(transaction_timestamp()) END;
    WHEN 'kpis' THEN
      valid := pm_cutover.team_kpi_delta_allowed(team_permit, before_row, after_row, true);
    WHEN 'user_team_access' THEN
      valid := team_permit.parent_written AND before_row->>'team_name' = team_permit.old_name
        AND after_row->>'team_name' = team_permit.new_name
        AND (after_row - 'team_name') = (before_row - 'team_name');
    ELSE NULL;
  END CASE;
  IF valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'native write exceeds the admitted Team rename';
  END IF;
  IF TG_TABLE_NAME = 'teams' AND TG_WHEN = 'BEFORE' THEN
    UPDATE pm_cutover.team_rename_permit AS p SET parent_written = true
      WHERE p.claim_xid = pg_current_xact_id_if_assigned() AND p.admission_ordinal = team_permit.admission_ordinal
        AND NOT p.parent_written;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename already used'; END IF;
  END IF;
  IF TG_WHEN = 'AFTER' THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION pm_cutover.rename_team(
  p_scope text, p_actor text, p_request text, p_team_id text, p_old_name text, p_new_name text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  active_operator_oid oid;
  admitted pm_cutover.admission%ROWTYPE;
  intent_digest text;
  rename_result jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename requires read committed';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton;
  active_operator_oid := pm_cutover.session_writer(route, 'team');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope OR active_operator_oid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename held';
  END IF;
  IF p_team_id IS NULL OR length(p_team_id) NOT BETWEEN 1 AND 250 OR btrim(p_team_id) <> p_team_id
    OR p_old_name IS NULL OR length(p_old_name) NOT BETWEEN 1 AND 250 OR btrim(p_old_name) <> p_old_name
    OR p_new_name IS NULL OR length(p_new_name) NOT BETWEEN 1 AND 250 OR btrim(p_new_name) <> p_new_name
    OR p_old_name = p_new_name THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid Team rename';
  END IF;
  intent_digest := pm_cutover.team_rename_digest(p_team_id, p_old_name, p_new_name);
  IF NOT pm_cutover.valid_key(p_scope, 'team', p_actor, p_request, intent_digest) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid Team rename intent';
  END IF;
  -- Classic and Period acquire this key before any cutover or native row lock.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('pm_workspace:kpi', 0)) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI writer is busy';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  active_operator_oid := pm_cutover.session_writer(route, 'team');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope OR active_operator_oid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename held';
  END IF;
  SELECT * INTO admitted FROM pm_cutover.admission AS a
    WHERE a.scope = p_scope AND a.lane = 'team' AND a.actor = p_actor AND a.request = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename has no durable reservation'; END IF;
  IF admitted.digest <> intent_digest THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Team rename intent differs from its reservation';
  END IF;
  IF admitted.status = 'committed' THEN
    SELECT r.result INTO rename_result FROM pm_cutover.team_rename_receipt AS r WHERE r.admission_ordinal = admitted.ordinal;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename receipt held'; END IF;
    RETURN rename_result;
  END IF;
  IF admitted.epoch IS DISTINCT FROM route.epoch OR admitted.claim_xid IS NOT NULL
    OR pm_cutover.scope_held(p_scope, 'team') OR admitted.status <> 'reserved' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename reservation held';
  END IF;
  PERFORM pm_cutover.claim(p_scope, 'team', p_actor, p_request, intent_digest);
  INSERT INTO pm_cutover.team_rename_permit
    (claim_xid, admission_ordinal, operator_oid, scope, epoch, team_id, old_name, new_name)
    VALUES (pg_current_xact_id(), admitted.ordinal, active_operator_oid, p_scope, route.epoch, p_team_id, p_old_name, p_new_name);

  UPDATE public.teams AS t SET team_name = p_new_name WHERE t.team_id = p_team_id AND t.team_name = p_old_name;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'expected Team name changed';
  END IF;
  DELETE FROM pm_cutover.team_rename_permit AS p
    WHERE p.admission_ordinal = admitted.ordinal AND p.claim_xid = pg_current_xact_id_if_assigned() AND p.parent_written;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename projection held'; END IF;

  rename_result := jsonb_build_object('teamId', p_team_id, 'oldName', p_old_name, 'newName', p_new_name);
  INSERT INTO pm_cutover.team_rename_receipt (admission_ordinal, result) VALUES (admitted.ordinal, rename_result);
  UPDATE pm_cutover.admission AS a SET status = 'committed', completed_at = clock_timestamp()
    WHERE a.ordinal = admitted.ordinal AND a.claim_xid = pg_current_xact_id_if_assigned()
      AND a.claim_login = active_operator_oid AND a.status = 'reserved';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Team rename completion held'; END IF;
  RETURN rename_result;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.close_generation()
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; water bigint; unknowns bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'cutoff requires read committed';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pm_cutover:outbox_egress', 0));
  SELECT * INTO STRICT route FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF route.phase = 'closed' THEN
    SELECT high_water INTO STRICT water FROM pm_cutover.cutoff WHERE epoch = route.epoch;
    RETURN water;
  END IF;
  IF route.phase = 'compatibility' THEN
    INSERT INTO pm_cutover.inherited_hold (scope, lane)
      VALUES ('*', 'classic'), ('*', 'period'), ('*', 'workspace'), ('*', 'bau'), ('*', 'auth'),
        ('*', 'scim'), ('*', 'limiter'), ('*', 'google_groups'), ('*', 'automation'), ('*', 'team')
      ON CONFLICT (scope, lane) DO UPDATE
      SET recorded_at = clock_timestamp(), released_at = NULL, resolution_ref = NULL;
  END IF;
  SELECT coalesce(max(ordinal), 0) INTO water FROM pm_cutover.admission;
  UPDATE pm_cutover.admission SET status = 'quarantined'
    WHERE epoch = route.epoch AND status = 'reserved';
  GET DIAGNOSTICS unknowns = ROW_COUNT;
  UPDATE pm_cutover.outbox_event SET phase = 'ready', lease_uuid = NULL, lease_xid = NULL,
    lease_epoch = NULL, lease_login = NULL, lease_expires_at = NULL, endpoint_version = NULL, endpoint_fingerprint = NULL
    WHERE lease_epoch = route.epoch AND phase = 'leased';
  UPDATE pm_cutover.outbox_event SET phase = 'unknown', unknown_at = clock_timestamp()
    WHERE lease_epoch = route.epoch AND phase IN ('armed', 'started');
  INSERT INTO pm_cutover.cutoff (epoch, high_water, quarantined_count) VALUES (route.epoch, water, unknowns);
  UPDATE pm_cutover.state SET phase = 'closed', scope = NULL, deployment = NULL WHERE singleton;
  RETURN water;
END;
$$;

DROP TRIGGER pm_cutover_effect ON public.teams;
CREATE TRIGGER pm_cutover_effect BEFORE INSERT OR UPDATE OR DELETE ON public.teams
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.teams ENABLE ALWAYS TRIGGER pm_cutover_effect;
CREATE TRIGGER pm_cutover_team_after AFTER UPDATE ON public.teams
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.teams ENABLE ALWAYS TRIGGER pm_cutover_team_after;
CREATE TRIGGER pm_cutover_team_after AFTER UPDATE ON public.kpis
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.kpis ENABLE ALWAYS TRIGGER pm_cutover_team_after;
CREATE TRIGGER pm_cutover_team_before BEFORE INSERT OR UPDATE OR DELETE ON public.user_team_access
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.user_team_access ENABLE ALWAYS TRIGGER pm_cutover_team_before;
CREATE TRIGGER pm_cutover_team_after AFTER UPDATE ON public.user_team_access
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.user_team_access ENABLE ALWAYS TRIGGER pm_cutover_team_after;
CREATE TRIGGER pm_cutover_team_truncate BEFORE TRUNCATE ON public.user_team_access
  FOR EACH STATEMENT EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.user_team_access ENABLE ALWAYS TRIGGER pm_cutover_team_truncate;
CREATE TRIGGER pm_cutover_legacy_before BEFORE INSERT OR UPDATE OR DELETE ON public.app_users
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.app_users ENABLE ALWAYS TRIGGER pm_cutover_legacy_before;
CREATE TRIGGER pm_cutover_legacy_truncate BEFORE TRUNCATE ON public.app_users
  FOR EACH STATEMENT EXECUTE FUNCTION pm_cutover.guard_team_effect();
ALTER TABLE public.app_users ENABLE ALWAYS TRIGGER pm_cutover_legacy_truncate;

-- Only the protected definer can read the rename target and write its name.
GRANT USAGE ON SCHEMA public TO pm_cutover_owner;
GRANT SELECT (team_id, team_name), UPDATE (team_name) ON public.teams TO pm_cutover_owner;
CREATE POLICY pm_cutover_team_read ON public.teams FOR SELECT TO pm_cutover_owner USING (true);
CREATE POLICY pm_cutover_team_rename ON public.teams FOR UPDATE TO pm_cutover_owner USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE pm_cutover.team_rename_permit, pm_cutover.team_rename_receipt
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer, pm_cutover_team_operator;
REVOKE ALL ON FUNCTION pm_cutover.team_rename_digest(text, text, text),
  pm_cutover.active_team_rename(pm_cutover.state),
  pm_cutover.team_kpi_delta_allowed(pm_cutover.team_rename_permit, jsonb, jsonb, boolean),
  pm_cutover.guard_team_effect(), pm_cutover.rename_team(text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer, pm_cutover_team_operator;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON TABLE pm_cutover.team_rename_permit, pm_cutover.team_rename_receipt FROM service_role;
    REVOKE ALL ON FUNCTION pm_cutover.team_rename_digest(text, text, text),
      pm_cutover.active_team_rename(pm_cutover.state),
      pm_cutover.team_kpi_delta_allowed(pm_cutover.team_rename_permit, jsonb, jsonb, boolean),
      pm_cutover.guard_team_effect(), pm_cutover.rename_team(text, text, text, text, text, text) FROM service_role;
  END IF;
END;
$acl$;
ALTER TABLE pm_cutover.team_rename_permit OWNER TO pm_cutover_owner;
ALTER TABLE pm_cutover.team_rename_receipt OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.team_rename_digest(text, text, text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.active_team_rename(pm_cutover.state) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.team_kpi_delta_allowed(pm_cutover.team_rename_permit, jsonb, jsonb, boolean) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.guard_team_effect() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.rename_team(text, text, text, text, text, text) OWNER TO pm_cutover_owner;
GRANT USAGE ON SCHEMA pm_cutover TO pm_cutover_team_operator;
GRANT EXECUTE ON FUNCTION pm_cutover.team_rename_digest(text, text, text)
  TO pm_cutover_ingress, pm_cutover_team_operator;
GRANT EXECUTE ON FUNCTION pm_cutover.rename_team(text, text, text, text, text, text) TO pm_cutover_team_operator;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
COMMIT;
