-- Strict delivery is recorded per event. Compatibility keeps the legacy path.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

DO $phase$
DECLARE current_phase text;
BEGIN
  SELECT phase INTO STRICT current_phase FROM pm_cutover.state WHERE singleton FOR UPDATE;
  IF current_phase = 'open' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'close write admission before adding outbox delivery';
  END IF;
END;
$phase$;

-- No backfill: a legacy row without a transaction-bound parent stays held.
CREATE TABLE pm_cutover.outbox_event (
  scope text NOT NULL,
  event_id text NOT NULL,
  outbox_id text NOT NULL,
  endpoint_id text NOT NULL,
  payload_digest bytea NOT NULL CHECK (octet_length(payload_digest) = 32),
  producer_ordinal bigint NOT NULL REFERENCES pm_cutover.admission(ordinal),
  producer_xid xid8 NOT NULL,
  producer_login oid NOT NULL REFERENCES pm_cutover.writer(login_oid),
  producer_epoch bigint NOT NULL,
  phase text NOT NULL DEFAULT 'ready' CHECK (phase IN ('ready', 'leased', 'armed', 'started', 'unknown', 'delivered', 'dead')),
  lease_uuid uuid UNIQUE,
  lease_xid xid8,
  lease_epoch bigint,
  lease_login oid REFERENCES pm_cutover.writer(login_oid),
  lease_expires_at timestamptz,
  endpoint_version integer,
  endpoint_fingerprint bytea,
  dispatch_uuid uuid UNIQUE,
  armed_xid xid8,
  started_xid xid8,
  started_at timestamptz,
  unknown_at timestamptz,
  PRIMARY KEY (scope, event_id),
  UNIQUE (scope, outbox_id),
  FOREIGN KEY (scope, outbox_id) REFERENCES pm_workspace.pm_webhook_outbox(scope,id),
  CHECK ((lease_uuid IS NULL) = (lease_xid IS NULL)),
  CHECK ((lease_uuid IS NULL) = (lease_epoch IS NULL)),
  CHECK ((lease_uuid IS NULL) = (lease_login IS NULL)),
  CHECK ((lease_uuid IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((endpoint_version IS NULL) = (endpoint_fingerprint IS NULL)),
  CHECK ((dispatch_uuid IS NULL) = (armed_xid IS NULL)),
  CHECK ((started_at IS NULL) = (started_xid IS NULL)),
  CHECK ((phase = 'unknown') = (unknown_at IS NOT NULL)),
  CHECK (phase NOT IN ('armed', 'started', 'unknown', 'delivered') OR dispatch_uuid IS NOT NULL),
  CHECK (phase NOT IN ('started', 'delivered') OR started_xid IS NOT NULL),
  CHECK (phase <> 'ready' OR lease_uuid IS NULL AND dispatch_uuid IS NULL)
);
CREATE INDEX cutover_outbox_active ON pm_cutover.outbox_event (lease_epoch, phase)
  WHERE phase IN ('leased', 'armed', 'started');

CREATE TABLE pm_cutover.outbox_receipt (
  permit_uuid uuid PRIMARY KEY,
  scope text NOT NULL,
  event_id text NOT NULL,
  epoch bigint NOT NULL,
  writer_oid oid NOT NULL REFERENCES pm_cutover.writer(login_oid),
  writer_xid xid8 NOT NULL,
  requested_outcome text NOT NULL CHECK (requested_outcome IN ('delivered', 'unknown', 'retry', 'dead')),
  outcome text NOT NULL CHECK (outcome IN ('delivered', 'unknown', 'retry', 'dead')),
  response_status integer,
  error_code text,
  retry_at timestamptz,
  attempts_before integer NOT NULL CHECK (attempts_before BETWEEN 0 AND 4),
  projection jsonb NOT NULL,
  projection_open boolean NOT NULL DEFAULT true,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (scope, event_id) REFERENCES pm_cutover.outbox_event(scope,event_id)
);
CREATE INDEX cutover_outbox_projection ON pm_cutover.outbox_receipt (writer_xid, scope, event_id);

CREATE FUNCTION pm_cutover.outbox_endpoint_latch(p_scope text, p_endpoint text)
RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT hashtextextended('pm_cutover:outbox_endpoint:' || length(p_scope) || ':' || p_scope || ':' || p_endpoint, 0);
$$;

CREATE FUNCTION pm_cutover.outbox_endpoint_fingerprint(p_url text, p_ciphertext text, p_version integer)
RETURNS bytea LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT sha256(convert_to(jsonb_build_array(p_url, p_ciphertext, p_version)::text, 'UTF8'));
$$;

CREATE FUNCTION pm_cutover.guard_outbox_endpoint()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase IS DISTINCT FROM 'compatibility' THEN
    IF TG_OP = 'UPDATE' AND (OLD.scope IS DISTINCT FROM NEW.scope OR OLD.id IS DISTINCT FROM NEW.id) THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox endpoint identity held';
    END IF;
    PERFORM pg_advisory_xact_lock(pm_cutover.outbox_endpoint_latch(OLD.scope, OLD.id));
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION pm_cutover.record_outbox_birth()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; parent pm_cutover.admission%ROWTYPE; stable_id text;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN RETURN NULL; END IF;
  SELECT a.* INTO parent FROM pm_cutover.admission AS a
    WHERE a.claim_xid = pg_current_xact_id_if_assigned()
      AND a.claim_login = pm_cutover.session_writer(route, 'workspace')
      AND a.scope = NEW.scope AND a.scope = route.scope AND a.epoch = route.epoch
      AND a.lane = 'automation' AND a.status = 'reserved' AND NOT a.automation_anchored;
  stable_id := NEW.payload->>'id';
  IF parent.ordinal IS NULL OR stable_id IS NULL
    OR stable_id !~ '^evt_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox birth requires its automation transaction';
  END IF;
  INSERT INTO pm_cutover.outbox_event
    (scope, event_id, outbox_id, endpoint_id, payload_digest, producer_ordinal, producer_xid, producer_login, producer_epoch)
    VALUES (NEW.scope, stable_id, NEW.id, NEW.endpoint_id, sha256(convert_to(NEW.payload::text, 'UTF8')),
      parent.ordinal, parent.claim_xid, parent.claim_login, parent.epoch);
  RETURN NULL;
END;
$$;

CREATE FUNCTION pm_cutover.lease_outbox(
  p_scope text, p_sweep_actor text, p_sweep_request text, p_sweep_digest text, p_lease_uuid uuid, p_ttl_ms integer
)
RETURNS TABLE (event_id text, outbox_row jsonb, endpoint_row jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  active_writer_oid oid;
  selected pm_cutover.outbox_event%ROWTYPE;
  native_row pm_workspace.pm_webhook_outbox%ROWTYPE;
  endpoint pm_workspace.pm_integration_endpoints%ROWTYPE;
  observed_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR p_lease_uuid IS NULL OR p_ttl_ms IS NULL OR p_ttl_ms NOT BETWEEN 1 AND 120000
    OR NOT pm_cutover.valid_key(p_scope, 'automation', p_sweep_actor, p_sweep_request, p_sweep_digest) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox lease held';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  active_writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR active_writer_oid IS NULL OR pm_cutover.scope_held(p_scope, 'automation') OR NOT EXISTS (
      SELECT FROM pm_cutover.admission AS a
      WHERE a.scope = p_scope AND a.lane = 'automation' AND a.actor = p_sweep_actor
        AND a.request = p_sweep_request AND a.digest = p_sweep_digest AND a.epoch = route.epoch
        AND a.claim_login = active_writer_oid AND a.status = 'committed' AND a.automation_anchored
        AND a.claim_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
    ) OR EXISTS (
      SELECT FROM pm_cutover.outbox_event AS e WHERE e.lease_uuid = p_lease_uuid
    ) OR EXISTS (
      SELECT FROM pm_cutover.outbox_receipt AS r WHERE r.permit_uuid = p_lease_uuid
    ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox sweep is held';
  END IF;
  observed_at := clock_timestamp();
  SELECT e.* INTO selected FROM pm_cutover.outbox_event AS e
    JOIN pm_cutover.admission AS producer ON producer.ordinal = e.producer_ordinal
    JOIN pm_workspace.pm_webhook_outbox AS n ON n.scope = e.scope AND n.id = e.outbox_id
    WHERE e.scope = p_scope AND e.dispatch_uuid IS NULL
      AND (e.phase = 'ready' OR (e.phase = 'leased' AND e.lease_expires_at <= observed_at))
      AND producer.scope = e.scope AND producer.lane = 'automation' AND producer.status = 'committed'
      AND producer.automation_anchored AND producer.claim_xid = e.producer_xid
      AND producer.claim_login = e.producer_login AND producer.epoch = e.producer_epoch
      AND producer.claim_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
      AND n.status = 'PENDING' AND n.attempts < 5 AND n.next_attempt_at <= observed_at
      AND n.endpoint_id = e.endpoint_id
      AND sha256(convert_to(n.payload::text, 'UTF8')) = e.payload_digest
    ORDER BY n.next_attempt_at, n.id
    LIMIT 1 FOR UPDATE OF e SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT n.* INTO STRICT native_row FROM pm_workspace.pm_webhook_outbox AS n
    WHERE n.scope = p_scope AND n.id = selected.outbox_id
      AND sha256(convert_to(n.payload::text, 'UTF8')) = selected.payload_digest;
  SELECT e.* INTO endpoint FROM pm_workspace.pm_integration_endpoints AS e
    WHERE e.scope = p_scope AND e.id = selected.endpoint_id AND e.active AND e.deleted_at IS NULL;
  UPDATE pm_cutover.outbox_event AS e SET phase = 'leased',
    lease_uuid = p_lease_uuid, lease_xid = pg_current_xact_id(), lease_epoch = route.epoch,
    lease_login = active_writer_oid, lease_expires_at = clock_timestamp() + p_ttl_ms * interval '1 millisecond',
    endpoint_version = endpoint.version,
    endpoint_fingerprint = CASE WHEN endpoint.id IS NOT NULL
      THEN pm_cutover.outbox_endpoint_fingerprint(endpoint.url, endpoint.encrypted_secret, endpoint.version) END
    WHERE e.scope = p_scope AND e.event_id = selected.event_id;
  RETURN QUERY SELECT selected.event_id, to_jsonb(native_row),
    CASE WHEN endpoint.id IS NOT NULL THEN to_jsonb(endpoint) END;
END;
$$;

CREATE FUNCTION pm_cutover.arm_outbox(p_scope text, p_event_id text, p_lease_uuid uuid, p_dispatch_uuid uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  active_writer_oid oid;
  selected pm_cutover.outbox_event%ROWTYPE;
  fingerprint bytea;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR p_lease_uuid IS NULL OR p_dispatch_uuid IS NULL OR p_lease_uuid = p_dispatch_uuid THEN RETURN false; END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  active_writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR active_writer_oid IS NULL OR pm_cutover.scope_held(p_scope, 'automation') THEN RETURN false; END IF;
  SELECT * INTO selected FROM pm_cutover.outbox_event AS e
    WHERE e.scope = p_scope AND e.event_id = p_event_id AND e.phase = 'leased'
      AND e.lease_uuid = p_lease_uuid AND e.lease_epoch = route.epoch AND e.lease_login = active_writer_oid
      AND e.lease_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
      AND e.lease_expires_at > clock_timestamp() AND e.dispatch_uuid IS NULL
      AND e.endpoint_fingerprint IS NOT NULL AND EXISTS (
        SELECT FROM pm_workspace.pm_webhook_outbox AS n
        WHERE n.scope = e.scope AND n.id = e.outbox_id AND n.endpoint_id = e.endpoint_id AND n.status = 'PENDING'
          AND sha256(convert_to(n.payload::text, 'UTF8')) = e.payload_digest
      ) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock_shared(pm_cutover.outbox_endpoint_latch(p_scope, selected.endpoint_id));
  SELECT pm_cutover.outbox_endpoint_fingerprint(e.url, e.encrypted_secret, e.version) INTO fingerprint
    FROM pm_workspace.pm_integration_endpoints AS e
    WHERE e.scope = p_scope AND e.id = selected.endpoint_id AND e.active AND e.deleted_at IS NULL;
  IF fingerprint IS DISTINCT FROM selected.endpoint_fingerprint OR selected.lease_expires_at <= clock_timestamp() THEN
    RETURN false;
  END IF;
  UPDATE pm_cutover.outbox_event AS e SET phase = 'armed',
    dispatch_uuid = p_dispatch_uuid, armed_xid = pg_current_xact_id()
    WHERE e.scope = p_scope AND e.event_id = p_event_id;
  RETURN true;
END;
$$;

CREATE FUNCTION pm_cutover.begin_outbox(p_scope text, p_event_id text, p_dispatch_uuid uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  active_writer_oid oid;
  selected pm_cutover.outbox_event%ROWTYPE;
  fingerprint bytea;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR p_dispatch_uuid IS NULL THEN RETURN false; END IF;
  -- The caller holds this transaction only through transport initiation.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('pm_cutover:outbox_egress', 0));
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  active_writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR active_writer_oid IS NULL OR pm_cutover.scope_held(p_scope, 'automation') THEN RETURN false; END IF;
  SELECT * INTO selected FROM pm_cutover.outbox_event AS e
    WHERE e.scope = p_scope AND e.event_id = p_event_id AND e.phase = 'armed'
      AND e.dispatch_uuid = p_dispatch_uuid AND e.lease_epoch = route.epoch AND e.lease_login = active_writer_oid
      AND e.armed_xid IS DISTINCT FROM pg_current_xact_id_if_assigned()
      AND e.lease_expires_at > clock_timestamp() AND EXISTS (
        SELECT FROM pm_workspace.pm_webhook_outbox AS n
        WHERE n.scope = e.scope AND n.id = e.outbox_id AND n.endpoint_id = e.endpoint_id AND n.status = 'PENDING'
          AND sha256(convert_to(n.payload::text, 'UTF8')) = e.payload_digest
      ) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock_shared(pm_cutover.outbox_endpoint_latch(p_scope, selected.endpoint_id));
  SELECT pm_cutover.outbox_endpoint_fingerprint(e.url, e.encrypted_secret, e.version) INTO fingerprint
    FROM pm_workspace.pm_integration_endpoints AS e
    WHERE e.scope = p_scope AND e.id = selected.endpoint_id AND e.active AND e.deleted_at IS NULL;
  IF selected.endpoint_fingerprint IS NULL OR fingerprint IS DISTINCT FROM selected.endpoint_fingerprint
    OR selected.lease_expires_at <= clock_timestamp() THEN RETURN false; END IF;
  UPDATE pm_cutover.outbox_event AS e SET phase = 'started',
    started_xid = pg_current_xact_id(), started_at = clock_timestamp()
    WHERE e.scope = p_scope AND e.event_id = p_event_id;
  RETURN true;
END;
$$;

CREATE FUNCTION pm_cutover.outbox_projection(
  p_status text, p_attempts integer, p_next_at timestamptz, p_response integer, p_error text, p_delivered_at timestamptz
)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'status', p_status, 'attempts', p_attempts, 'next_attempt_at', p_next_at,
    'last_status', p_response, 'last_error_code', p_error, 'delivered_at', p_delivered_at
  );
$$;

CREATE FUNCTION pm_cutover.guard_outbox_projection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE; active_writer_oid oid;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase = 'compatibility' THEN RETURN NEW; END IF;
  active_writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM OLD.scope
    OR active_writer_oid IS NULL OR OLD.status <> 'PENDING'
    OR (to_jsonb(OLD) - ARRAY['status', 'attempts', 'next_attempt_at', 'last_status', 'last_error_code', 'delivered_at'])
      IS DISTINCT FROM
       (to_jsonb(NEW) - ARRAY['status', 'attempts', 'next_attempt_at', 'last_status', 'last_error_code', 'delivered_at'])
    OR NOT EXISTS (
      SELECT FROM pm_cutover.outbox_receipt AS r
      JOIN pm_cutover.outbox_event AS e ON e.scope = r.scope AND e.event_id = r.event_id
      WHERE r.scope = route.scope AND e.outbox_id = OLD.id AND r.epoch = route.epoch
        AND r.writer_oid = active_writer_oid AND r.writer_xid = pg_current_xact_id_if_assigned()
        AND r.attempts_before = OLD.attempts AND r.projection_open
        AND r.projection = pm_cutover.outbox_projection(
          NEW.status, NEW.attempts, NEW.next_attempt_at, NEW.last_status, NEW.last_error_code, NEW.delivered_at)
    ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox update requires its exact finalization';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION pm_cutover.finish_outbox(
  p_scope text, p_event_id text, p_permit_uuid uuid, p_outcome text, p_response_status integer,
  p_error_code text, p_retry_at timestamptz
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  route pm_cutover.state%ROWTYPE;
  active_writer_oid oid;
  selected pm_cutover.outbox_event%ROWTYPE;
  native_row pm_workspace.pm_webhook_outbox%ROWTYPE;
  prior pm_cutover.outbox_receipt%ROWTYPE;
  effective_outcome text;
  target_status text;
  target_next_at timestamptz;
  target_delivered_at timestamptz;
  observed_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed'
    OR p_permit_uuid IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('delivered', 'unknown', 'retry', 'dead')
    OR (p_response_status IS NOT NULL AND p_response_status NOT BETWEEN 100 AND 599)
    OR (p_error_code IS NOT NULL AND p_error_code !~ '^[A-Z0-9_]{1,80}$')
    OR (p_outcome = 'delivered' AND (p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299 OR p_error_code IS NOT NULL))
    OR (p_outcome IN ('retry', 'dead') AND p_response_status IS NOT NULL)
    OR ((p_outcome = 'retry') IS DISTINCT FROM (p_retry_at IS NOT NULL))
    OR (p_retry_at IS NOT NULL AND NOT isfinite(p_retry_at)) THEN
    RETURN 'held';
  END IF;
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  active_writer_oid := pm_cutover.session_writer(route, 'workspace');
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope OR active_writer_oid IS NULL THEN
    RETURN 'held';
  END IF;
  SELECT * INTO selected FROM pm_cutover.outbox_event AS e
    WHERE e.scope = p_scope AND e.event_id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'held'; END IF;
  SELECT * INTO prior FROM pm_cutover.outbox_receipt AS r WHERE r.permit_uuid = p_permit_uuid;
  IF FOUND THEN
    IF prior.scope = p_scope AND prior.event_id = p_event_id AND prior.epoch = route.epoch AND prior.writer_oid = active_writer_oid
      AND prior.requested_outcome = p_outcome AND prior.response_status IS NOT DISTINCT FROM p_response_status
      AND prior.error_code IS NOT DISTINCT FROM p_error_code AND prior.retry_at IS NOT DISTINCT FROM p_retry_at THEN
      RETURN prior.outcome;
    END IF;
    RETURN 'held';
  END IF;
  IF selected.lease_epoch IS DISTINCT FROM route.epoch OR selected.lease_login IS DISTINCT FROM active_writer_oid THEN
    RETURN 'held';
  END IF;
  observed_at := clock_timestamp();
  IF p_outcome IN ('delivered', 'unknown') THEN
    IF selected.phase <> 'started' OR selected.dispatch_uuid IS DISTINCT FROM p_permit_uuid
      OR selected.started_xid IS NOT DISTINCT FROM pg_current_xact_id_if_assigned() THEN RETURN 'held'; END IF;
  ELSIF selected.phase <> 'leased' OR selected.lease_uuid IS DISTINCT FROM p_permit_uuid
    OR selected.dispatch_uuid IS NOT NULL OR selected.lease_expires_at <= observed_at
    OR selected.lease_xid IS NOT DISTINCT FROM pg_current_xact_id_if_assigned() THEN RETURN 'held';
  END IF;
  SELECT n.* INTO native_row FROM pm_workspace.pm_webhook_outbox AS n
    WHERE n.scope = p_scope AND n.id = selected.outbox_id AND n.status = 'PENDING'
      AND n.attempts < 5 AND n.endpoint_id = selected.endpoint_id
      AND sha256(convert_to(n.payload::text, 'UTF8')) = selected.payload_digest;
  IF NOT FOUND THEN RETURN 'held'; END IF;
  effective_outcome := CASE WHEN p_outcome = 'retry' AND native_row.attempts = 4 THEN 'dead' ELSE p_outcome END;
  target_status := CASE effective_outcome WHEN 'delivered' THEN 'DELIVERED' WHEN 'dead' THEN 'DEAD' ELSE 'PENDING' END;
  target_delivered_at := CASE WHEN effective_outcome = 'delivered' THEN observed_at END;
  target_next_at := native_row.next_attempt_at;
  IF effective_outcome = 'retry' THEN
    target_next_at := greatest(p_retry_at, observed_at + (ARRAY[
      interval '1 minute', interval '5 minutes', interval '30 minutes', interval '2 hours'
    ])[native_row.attempts + 1]);
  END IF;
  INSERT INTO pm_cutover.outbox_receipt (
    permit_uuid, scope, event_id, epoch, writer_oid, writer_xid, requested_outcome, outcome,
    response_status, error_code, retry_at, attempts_before, projection
  ) VALUES (
    p_permit_uuid, p_scope, p_event_id, route.epoch, active_writer_oid, pg_current_xact_id(), p_outcome, effective_outcome,
    p_response_status, p_error_code, p_retry_at, native_row.attempts, pm_cutover.outbox_projection(
      target_status, native_row.attempts + 1, target_next_at, p_response_status, p_error_code, target_delivered_at)
  );
  UPDATE pm_workspace.pm_webhook_outbox AS n
    SET status = target_status, attempts = native_row.attempts + 1, next_attempt_at = target_next_at,
      last_status = p_response_status, last_error_code = p_error_code, delivered_at = target_delivered_at
    WHERE n.scope = p_scope AND n.id = selected.outbox_id AND n.attempts = native_row.attempts;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox projection changed'; END IF;
  UPDATE pm_cutover.outbox_receipt AS r SET projection_open = false
    WHERE r.permit_uuid = p_permit_uuid AND r.writer_xid = pg_current_xact_id_if_assigned() AND r.projection_open;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'outbox projection marker held'; END IF;
  IF effective_outcome = 'retry' THEN
    UPDATE pm_cutover.outbox_event AS e SET phase = 'ready', lease_uuid = NULL, lease_xid = NULL,
      lease_epoch = NULL, lease_login = NULL, lease_expires_at = NULL, endpoint_version = NULL, endpoint_fingerprint = NULL
      WHERE e.scope = p_scope AND e.event_id = p_event_id;
  ELSE
    UPDATE pm_cutover.outbox_event AS e SET phase = effective_outcome,
      unknown_at = CASE WHEN effective_outcome = 'unknown' THEN observed_at END
      WHERE e.scope = p_scope AND e.event_id = p_event_id;
  END IF;
  RETURN effective_outcome;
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
      VALUES ('*', 'classic'), ('*', 'period'), ('*', 'workspace'), ('*', 'bau'),
        ('*', 'auth'), ('*', 'scim'), ('*', 'limiter'), ('*', 'google_groups'), ('*', 'automation')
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

-- Keep the automation guards on birth/deletion and install an exact typed
-- UPDATE guard for the delivery projection. The old TRUNCATE guard remains.
DROP TRIGGER pm_cutover_effect ON pm_workspace.pm_webhook_outbox;
CREATE TRIGGER pm_cutover_effect BEFORE INSERT OR DELETE ON pm_workspace.pm_webhook_outbox
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_workspace_effect('blocked');
ALTER TABLE pm_workspace.pm_webhook_outbox ENABLE ALWAYS TRIGGER pm_cutover_effect;
DROP TRIGGER pm_cutover_job_delta ON pm_workspace.pm_webhook_outbox;
CREATE TRIGGER pm_cutover_job_delta AFTER INSERT OR DELETE ON pm_workspace.pm_webhook_outbox
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_job_delta();
ALTER TABLE pm_workspace.pm_webhook_outbox ENABLE ALWAYS TRIGGER pm_cutover_job_delta;
CREATE TRIGGER pm_cutover_outbox_birth AFTER INSERT ON pm_workspace.pm_webhook_outbox
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.record_outbox_birth();
ALTER TABLE pm_workspace.pm_webhook_outbox ENABLE ALWAYS TRIGGER pm_cutover_outbox_birth;
CREATE TRIGGER pm_cutover_outbox_projection BEFORE UPDATE ON pm_workspace.pm_webhook_outbox
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_outbox_projection();
ALTER TABLE pm_workspace.pm_webhook_outbox ENABLE ALWAYS TRIGGER pm_cutover_outbox_projection;
CREATE TRIGGER pm_cutover_outbox_projection_after AFTER UPDATE ON pm_workspace.pm_webhook_outbox
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_outbox_projection();
ALTER TABLE pm_workspace.pm_webhook_outbox ENABLE ALWAYS TRIGGER pm_cutover_outbox_projection_after;
CREATE TRIGGER pm_cutover_outbox_endpoint_lock BEFORE UPDATE OR DELETE ON pm_workspace.pm_integration_endpoints
  FOR EACH ROW EXECUTE FUNCTION pm_cutover.guard_outbox_endpoint();
ALTER TABLE pm_workspace.pm_integration_endpoints ENABLE ALWAYS TRIGGER pm_cutover_outbox_endpoint_lock;

-- Only the trusted definer receives these two native reads and the six
-- projected columns. The startup login receives only narrow function EXECUTE.
GRANT USAGE ON SCHEMA pm_workspace TO pm_cutover_owner;
GRANT SELECT ON pm_workspace.pm_webhook_outbox, pm_workspace.pm_integration_endpoints TO pm_cutover_owner;
GRANT UPDATE (status, attempts, next_attempt_at, last_status, last_error_code, delivered_at)
  ON pm_workspace.pm_webhook_outbox TO pm_cutover_owner;
CREATE POLICY pm_cutover_outbox_read ON pm_workspace.pm_webhook_outbox
  FOR SELECT TO pm_cutover_owner USING (true);
CREATE POLICY pm_cutover_outbox_update ON pm_workspace.pm_webhook_outbox
  FOR UPDATE TO pm_cutover_owner USING (true) WITH CHECK (true);
CREATE POLICY pm_cutover_endpoint_read ON pm_workspace.pm_integration_endpoints
  FOR SELECT TO pm_cutover_owner USING (true);

REVOKE ALL ON TABLE pm_cutover.outbox_event, pm_cutover.outbox_receipt
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer;
REVOKE ALL ON FUNCTION pm_cutover.outbox_endpoint_latch(text, text),
  pm_cutover.outbox_endpoint_fingerprint(text, text, integer), pm_cutover.guard_outbox_endpoint(),
  pm_cutover.record_outbox_birth(), pm_cutover.lease_outbox(text, text, text, text, uuid, integer),
  pm_cutover.arm_outbox(text, text, uuid, uuid), pm_cutover.begin_outbox(text, text, uuid),
  pm_cutover.outbox_projection(text, integer, timestamptz, integer, text, timestamptz), pm_cutover.guard_outbox_projection(),
  pm_cutover.finish_outbox(text, text, uuid, text, integer, text, timestamptz)
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON TABLE pm_cutover.outbox_event, pm_cutover.outbox_receipt FROM service_role;
    REVOKE ALL ON FUNCTION pm_cutover.outbox_endpoint_latch(text, text),
      pm_cutover.outbox_endpoint_fingerprint(text, text, integer), pm_cutover.guard_outbox_endpoint(),
      pm_cutover.record_outbox_birth(), pm_cutover.lease_outbox(text, text, text, text, uuid, integer),
      pm_cutover.arm_outbox(text, text, uuid, uuid), pm_cutover.begin_outbox(text, text, uuid),
      pm_cutover.outbox_projection(text, integer, timestamptz, integer, text, timestamptz), pm_cutover.guard_outbox_projection(),
      pm_cutover.finish_outbox(text, text, uuid, text, integer, text, timestamptz) FROM service_role;
  END IF;
END;
$acl$;
ALTER TABLE pm_cutover.outbox_event OWNER TO pm_cutover_owner;
ALTER TABLE pm_cutover.outbox_receipt OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.outbox_endpoint_latch(text, text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.outbox_endpoint_fingerprint(text, text, integer) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.guard_outbox_endpoint() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.record_outbox_birth() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.lease_outbox(text, text, text, text, uuid, integer) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.arm_outbox(text, text, uuid, uuid) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.begin_outbox(text, text, uuid) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.outbox_projection(text, integer, timestamptz, integer, text, timestamptz) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.guard_outbox_projection() OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.finish_outbox(text, text, uuid, text, integer, text, timestamptz) OWNER TO pm_cutover_owner;
GRANT EXECUTE ON FUNCTION pm_cutover.lease_outbox(text, text, text, text, uuid, integer),
  pm_cutover.arm_outbox(text, text, uuid, uuid), pm_cutover.begin_outbox(text, text, uuid),
  pm_cutover.finish_outbox(text, text, uuid, text, integer, text, timestamptz) TO pm_workspace_writer;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
COMMIT;
