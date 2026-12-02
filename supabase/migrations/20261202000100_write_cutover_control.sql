-- Additive Classic and KPI Period cutover control. Compatibility is the initial
-- phase. Keep enforcement local until all other writer lanes are covered.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pm_cutover_owner') THEN
    CREATE ROLE pm_cutover_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pm_cutover_ingress') THEN
    CREATE ROLE pm_cutover_ingress NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('pm_cutover_owner', 'pm_cutover_ingress')
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'unexpected cutover capability role';
  END IF;
END;
$roles$;

-- The migration installer is an operator. Inherit ownership only during DDL.
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
CREATE SCHEMA pm_cutover AUTHORIZATION pm_cutover_owner;

CREATE TABLE pm_cutover.writer (
  login_oid oid PRIMARY KEY,
  login_name name UNIQUE NOT NULL,
  store text NOT NULL CHECK (store IN ('ingress', 'kpi')),
  scope text NOT NULL CHECK (length(scope) BETWEEN 1 AND 250 AND scope <> '*'),
  deployment text NOT NULL CHECK (length(deployment) BETWEEN 1 AND 160),
  activated_epoch bigint CHECK (activated_epoch > 0),
  UNIQUE (deployment, scope, store)
);

CREATE TABLE pm_cutover.state (
  singleton boolean PRIMARY KEY CHECK (singleton),
  phase text NOT NULL CHECK (phase IN ('compatibility', 'closed', 'open')),
  epoch bigint NOT NULL CHECK (epoch >= 0),
  scope text,
  deployment text,
  CHECK ((phase = 'open' AND scope IS NOT NULL AND deployment IS NOT NULL)
    OR (phase <> 'open' AND scope IS NULL AND deployment IS NULL))
);
INSERT INTO pm_cutover.state VALUES (true, 'compatibility', 0, NULL, NULL);

CREATE TABLE pm_cutover.admission (
  ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  scope text NOT NULL,
  lane text NOT NULL CHECK (lane IN ('classic', 'period')),
  actor text NOT NULL,
  request text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  epoch bigint NOT NULL CHECK (epoch > 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'rejected', 'quarantined')),
  claim_xid xid8 UNIQUE,
  claim_login oid REFERENCES pm_cutover.writer(login_oid),
  completed_at timestamptz,
  CHECK ((claim_xid IS NULL) = (claim_login IS NULL)),
  CHECK ((status IN ('committed', 'rejected')) = (completed_at IS NOT NULL)),
  CHECK (status <> 'committed' OR claim_xid IS NOT NULL),
  CHECK (status <> 'rejected' OR claim_xid IS NULL),
  PRIMARY KEY (scope, lane, actor, request)
);
CREATE INDEX cutover_unresolved_admission ON pm_cutover.admission (scope, lane) WHERE status = 'quarantined';
CREATE INDEX cutover_epoch_reservation ON pm_cutover.admission (epoch) WHERE status = 'reserved';

CREATE TABLE pm_cutover.cutoff (
  epoch bigint PRIMARY KEY,
  high_water bigint NOT NULL,
  quarantined_count bigint NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE pm_cutover.inherited_hold (
  scope text NOT NULL,
  lane text NOT NULL CHECK (lane IN ('classic', 'period')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  resolution_ref text,
  CHECK ((released_at IS NULL) = (resolution_ref IS NULL)),
  PRIMARY KEY (scope, lane)
);

CREATE FUNCTION pm_cutover.eligible_writer(p_oid oid, p_login name, p_store text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM pg_roles AS r
    WHERE r.oid = p_oid AND r.rolname = p_login AND r.rolcanlogin
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT pg_has_role(r.oid, 'pm_cutover_owner'::regrole, 'MEMBER')
      AND NOT pg_has_role(r.oid, 'pm_workspace_writer'::regrole, 'MEMBER')
      AND NOT pg_has_role(r.oid, 'pg_database_owner'::regrole, 'MEMBER')
      AND NOT pg_has_role(r.oid, 'pg_write_all_data'::regrole, 'MEMBER')
      AND NOT EXISTS (
        SELECT FROM pg_class AS guarded_table
        JOIN pg_namespace AS business_schema ON business_schema.oid = guarded_table.relnamespace
        WHERE (business_schema.nspname, guarded_table.relname) IN (
          ('public', 'teams'), ('public', 'kpis'),
          ('pm_workspace', 'kpi_documents'), ('pm_workspace', 'kpi_audit'),
          ('pm_workspace', 'kpi_receipts'), ('pm_workspace', 'kpi_period_cycles'),
          ('pm_workspace', 'kpi_period_measurements'), ('pm_workspace', 'kpi_period_publications'),
          ('pm_workspace', 'kpi_period_receipts'), ('pm_workspace', 'kpi_period_audit')
        )
          AND pg_has_role(r.oid, guarded_table.relowner, 'MEMBER')
      )
      AND CASE p_store
        WHEN 'ingress' THEN pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'MEMBER')
        WHEN 'kpi' THEN pg_has_role(r.oid, 'pm_kpi_server'::regrole, 'USAGE')
          AND NOT pg_has_role(r.oid, 'pm_cutover_ingress'::regrole, 'MEMBER')
        ELSE false
      END
  );
$$;

CREATE FUNCTION pm_cutover.session_writer(p_route pm_cutover.state, p_store text)
RETURNS oid LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT w.login_oid FROM pm_cutover.writer AS w
  JOIN pg_roles AS r ON r.oid = w.login_oid AND r.rolname = w.login_name
  WHERE (p_route).phase = 'open' AND r.rolname = session_user AND w.store = p_store
    AND w.scope = (p_route).scope AND w.deployment = (p_route).deployment
    AND w.activated_epoch = (p_route).epoch
    AND pm_cutover.eligible_writer(w.login_oid, w.login_name, w.store);
$$;

CREATE FUNCTION pm_cutover.scope_held(p_scope text, p_lane text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM pm_cutover.inherited_hold AS h
    WHERE h.lane = p_lane AND h.released_at IS NULL
      AND (h.scope IN (p_scope, '*') OR p_lane = 'classic')
  ) OR EXISTS (
    SELECT FROM pm_cutover.admission AS a
    WHERE a.lane = p_lane AND a.status = 'quarantined'
      AND (a.scope = p_scope OR p_lane = 'classic')
  );
$$;

CREATE FUNCTION pm_cutover.valid_key(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(length(p_scope) BETWEEN 1 AND 250 AND p_scope <> '*'
    AND p_lane IN ('classic', 'period') AND length(p_actor) BETWEEN 1 AND 250
    AND length(p_request) BETWEEN 1 AND 250 AND p_digest ~ '^[0-9a-f]{64}$', false);
$$;

CREATE FUNCTION pm_cutover.reserve(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  prior pm_cutover.admission%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest) THEN
    RETURN 'held';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR pm_cutover.session_writer(route, 'ingress') IS NULL
    OR pm_cutover.scope_held(p_scope, p_lane) THEN
    RETURN 'held';
  END IF;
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

CREATE FUNCTION pm_cutover.claim(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  writer_oid oid;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  writer_oid := pm_cutover.session_writer(route, 'kpi');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR writer_oid IS NULL OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest)
    OR pm_cutover.scope_held(p_scope, p_lane) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI admission held';
  END IF;
  UPDATE pm_cutover.admission AS a SET claim_xid = pg_current_xact_id(), claim_login = writer_oid
    WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
      AND a.digest = p_digest AND a.epoch = route.epoch AND a.status = 'reserved' AND a.claim_xid IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI reservation held';
  END IF;
END;
$$;

-- The ingress calls this only after independently observing the writer roll
-- back before any COMMIT. Ambiguous outcomes remain reserved for cutoff.
CREATE FUNCTION pm_cutover.reject(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR pm_cutover.session_writer(route, 'ingress') IS NULL
    OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI rejection held';
  END IF;
  UPDATE pm_cutover.admission AS a SET status = 'rejected', completed_at = clock_timestamp()
    WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
      AND a.digest = p_digest AND a.epoch = route.epoch AND a.status = 'reserved' AND a.claim_xid IS NULL;
END;
$$;

CREATE FUNCTION pm_cutover.missing_outcome_held(p_scope text, p_lane text, p_actor text, p_request text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE;
BEGIN
  IF p_scope IS NULL OR p_scope IN ('', '*') OR p_lane IS NULL OR p_lane NOT IN ('classic', 'period')
    OR p_actor IS NULL OR p_actor = '' OR p_request IS NULL OR p_request = '' THEN
    RETURN true;
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  RETURN route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR pm_cutover.session_writer(route, 'kpi') IS NULL OR pm_cutover.scope_held(p_scope, p_lane)
    OR EXISTS (SELECT FROM pm_cutover.admission AS a
      WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request);
END;
$$;

CREATE FUNCTION pm_cutover.guard_effect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  writer_oid oid;
  v_lane text := TG_ARGV[0];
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

CREATE FUNCTION pm_cutover.complete_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  writer_oid oid;
  v_lane text := TG_ARGV[0];
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN RETURN NULL; END IF;
  writer_oid := pm_cutover.session_writer(route, 'kpi');
  IF v_lane = 'classic' THEN
    UPDATE pm_cutover.admission AS a SET status = 'committed', completed_at = clock_timestamp()
      WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
        AND a.epoch = route.epoch AND a.scope = route.scope AND a.lane = v_lane AND a.status = 'reserved'
        AND (a.actor || ':' || a.request) = NEW.id AND a.digest = NEW.body->>'hash';
  ELSE
    UPDATE pm_cutover.admission AS a SET status = 'committed', completed_at = clock_timestamp()
      WHERE a.claim_xid = pg_current_xact_id_if_assigned() AND a.claim_login = writer_oid
        AND a.epoch = route.epoch AND a.scope = route.scope AND a.lane = v_lane AND a.status = 'reserved'
        AND a.scope = NEW.scope AND a.actor = NEW.actor_id AND a.request = NEW.request_id
        AND a.digest = NEW.body->>'hash';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI receipt does not match the claimed request';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION pm_cutover.require_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.claim_xid IS NOT NULL AND EXISTS (
    SELECT FROM pm_cutover.admission AS a WHERE a.ordinal = NEW.ordinal AND a.status <> 'committed'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI claim requires a receipt in the same transaction';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER pm_cutover_require_receipt AFTER UPDATE ON pm_cutover.admission
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pm_cutover.require_receipt();

CREATE FUNCTION pm_cutover.register_writer(p_login name, p_store text, p_scope text, p_deployment text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE login_oid oid;
BEGIN
  SELECT oid INTO login_oid FROM pg_roles WHERE rolname = p_login;
  IF NOT pm_cutover.eligible_writer(login_oid, p_login, p_store) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'cutover writer is not an eligible startup login';
  END IF;
  INSERT INTO pm_cutover.writer (login_oid, login_name, store, scope, deployment)
    VALUES (login_oid, p_login, p_store, p_scope, p_deployment);
END;
$$;

CREATE FUNCTION pm_cutover.close_generation()
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  water bigint;
  unknowns bigint;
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
    INSERT INTO pm_cutover.inherited_hold (scope, lane) VALUES ('*', 'classic'), ('*', 'period')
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

CREATE FUNCTION pm_cutover.reopen(p_deployment text, p_scope text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  next_epoch bigint;
  bindings integer;
BEGIN
  SELECT epoch + 1 INTO next_epoch FROM pm_cutover.state WHERE singleton AND phase = 'closed' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close KPI admission before reopening';
  END IF;
  UPDATE pm_cutover.writer AS w SET activated_epoch = next_epoch
    WHERE w.deployment = p_deployment AND w.scope = p_scope AND w.activated_epoch IS NULL
      AND pm_cutover.eligible_writer(w.login_oid, w.login_name, w.store);
  GET DIAGNOSTICS bindings = ROW_COUNT;
  IF bindings <> 2 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'fresh ingress and KPI startup logins are required';
  END IF;
  UPDATE pm_cutover.state SET phase = 'open', epoch = next_epoch, scope = p_scope, deployment = p_deployment
    WHERE singleton;
  RETURN next_epoch;
END;
$$;

CREATE FUNCTION pm_cutover.hold_scope(p_scope text, p_lane text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_scope IS NULL OR length(p_scope) NOT BETWEEN 1 AND 250
    OR p_lane IS NULL OR p_lane NOT IN ('classic', 'period') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid KPI hold scope';
  END IF;
  PERFORM 1 FROM pm_cutover.state WHERE singleton FOR UPDATE;
  INSERT INTO pm_cutover.inherited_hold (scope, lane) VALUES (p_scope, p_lane)
    ON CONFLICT (scope, lane) DO UPDATE
    SET recorded_at = clock_timestamp(), released_at = NULL, resolution_ref = NULL;
  UPDATE pm_cutover.admission AS a SET status = 'quarantined'
    WHERE (p_scope = '*' OR a.scope = p_scope) AND a.lane = p_lane AND a.status = 'reserved';
END;
$$;

-- Only a separately verified operator may clear an inherited hold. This never
-- changes an actual quarantined admission or its separate scope-wide block.
CREATE FUNCTION pm_cutover.resolve_inherited_hold(p_scope text, p_lane text, p_evidence_ref text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_evidence_ref IS NULL OR length(p_evidence_ref) NOT BETWEEN 1 AND 250 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cutover evidence reference required';
  END IF;
  PERFORM 1 FROM pm_cutover.state WHERE singleton AND phase = 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close KPI admission first'; END IF;
  UPDATE pm_cutover.inherited_hold AS h SET released_at = clock_timestamp(), resolution_ref = p_evidence_ref
    WHERE h.scope = p_scope AND h.lane = p_lane AND h.released_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'inherited hold unavailable'; END IF;
END;
$$;

DO $triggers$
DECLARE target record;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('public', 'teams', 'team'), ('public', 'kpis', 'classic'),
      ('pm_workspace', 'kpi_documents', 'classic'), ('pm_workspace', 'kpi_audit', 'classic'),
      ('pm_workspace', 'kpi_receipts', 'classic'), ('pm_workspace', 'kpi_period_cycles', 'period'),
      ('pm_workspace', 'kpi_period_measurements', 'period'), ('pm_workspace', 'kpi_period_publications', 'period'),
      ('pm_workspace', 'kpi_period_receipts', 'period'), ('pm_workspace', 'kpi_period_audit', 'period')
    ) AS relation(schema_name, table_name, lane)
  LOOP
    EXECUTE format('CREATE TRIGGER pm_cutover_effect BEFORE INSERT OR UPDATE OR DELETE ON %I.%I
      FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_effect(%L)', target.schema_name, target.table_name, target.lane);
    EXECUTE format('CREATE TRIGGER pm_cutover_truncate BEFORE TRUNCATE ON %I.%I
      FOR EACH STATEMENT EXECUTE FUNCTION pm_cutover.guard_effect(%L)', target.schema_name, target.table_name, target.lane);
    EXECUTE format('ALTER TABLE %I.%I ENABLE ALWAYS TRIGGER pm_cutover_effect', target.schema_name, target.table_name);
    EXECUTE format('ALTER TABLE %I.%I ENABLE ALWAYS TRIGGER pm_cutover_truncate', target.schema_name, target.table_name);
  END LOOP;
END;
$triggers$;

CREATE TRIGGER pm_cutover_receipt AFTER INSERT ON pm_workspace.kpi_receipts
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.complete_receipt('classic');
CREATE TRIGGER pm_cutover_receipt AFTER INSERT ON pm_workspace.kpi_period_receipts
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.complete_receipt('period');
ALTER TABLE pm_workspace.kpi_receipts ENABLE ALWAYS TRIGGER pm_cutover_receipt;
ALTER TABLE pm_workspace.kpi_period_receipts ENABLE ALWAYS TRIGGER pm_cutover_receipt;

REVOKE ALL ON SCHEMA pm_cutover FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA pm_cutover FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA pm_cutover FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pm_cutover FROM PUBLIC, anon, authenticated;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON SCHEMA pm_cutover FROM service_role;
    REVOKE ALL ON ALL TABLES IN SCHEMA pm_cutover FROM service_role;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA pm_cutover FROM service_role;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pm_cutover FROM service_role;
  END IF;
END;
$acl$;

GRANT USAGE ON SCHEMA pm_cutover TO pm_cutover_ingress, pm_kpi_server;
GRANT EXECUTE ON FUNCTION pm_cutover.reserve(text, text, text, text, text),
  pm_cutover.reject(text, text, text, text, text) TO pm_cutover_ingress;
GRANT EXECUTE ON FUNCTION pm_cutover.claim(text, text, text, text, text),
  pm_cutover.missing_outcome_held(text, text, text, text) TO pm_kpi_server;

DO $ownership$
DECLARE object_name text;
BEGIN
  FOR object_name IN SELECT c.oid::regclass::text FROM pg_class AS c
    WHERE c.relnamespace = 'pm_cutover'::regnamespace AND c.relkind = 'r'
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO pm_cutover_owner', object_name);
  END LOOP;
  FOR object_name IN SELECT p.oid::regprocedure::text FROM pg_proc AS p
    WHERE p.pronamespace = 'pm_cutover'::regnamespace
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO pm_cutover_owner', object_name);
  END LOOP;
END;
$ownership$;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;

COMMIT;
