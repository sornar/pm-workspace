-- Recover a verified terminal rejection without storing the authenticated
-- subject or request body. Existing admissions have no recovery claim.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

CREATE FUNCTION pm_cutover.valid_recovery_metadata(
  p_lane text, p_principal_hash text, p_operation text, p_schedule_id text, p_team_id text,
  p_authority_hash text
)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(
    p_principal_hash ~ '^[0-9a-f]{64}$'
    AND CASE p_lane
      WHEN 'workspace' THEN p_operation IS NULL AND p_schedule_id IS NULL AND p_team_id IS NULL
        AND p_authority_hash IS NULL
      WHEN 'bau' THEN p_operation IN ('SAVE', 'STATE', 'THIS', 'SKIP', 'FUTURE', 'CONFIRM')
        AND p_schedule_id ~ '^[A-Za-z0-9_-]{1,128}$'
        AND p_team_id ~ '^[A-Za-z0-9_-]{1,128}$'
        AND CASE WHEN p_operation = 'CONFIRM' THEN p_authority_hash ~ '^[0-9a-f]{64}$'
          ELSE p_authority_hash IS NULL END
      ELSE false
    END, false);
$$;

ALTER TABLE pm_cutover.admission
  ADD COLUMN recovery_principal_hash text,
  ADD COLUMN recovery_operation text,
  ADD COLUMN recovery_schedule_id text,
  ADD COLUMN recovery_team_id text,
  ADD COLUMN recovery_authority_hash text,
  ADD CONSTRAINT admission_recovery_metadata_check CHECK (
    (recovery_principal_hash IS NULL AND recovery_operation IS NULL
      AND recovery_schedule_id IS NULL AND recovery_team_id IS NULL AND recovery_authority_hash IS NULL)
    OR pm_cutover.valid_recovery_metadata(
      lane, recovery_principal_hash, recovery_operation, recovery_schedule_id, recovery_team_id, recovery_authority_hash)
  );

CREATE FUNCTION pm_cutover.reserve_recoverable(
  p_scope text, p_lane text, p_actor text, p_request text, p_digest text,
  p_principal_hash text, p_operation text, p_schedule_id text, p_team_id text, p_authority_hash text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE decision text;
BEGIN
  IF NOT pm_cutover.valid_recovery_metadata(
    p_lane, p_principal_hash, p_operation, p_schedule_id, p_team_id, p_authority_hash
  ) THEN
    RETURN 'held';
  END IF;
  decision := pm_cutover.reserve(p_scope, p_lane, p_actor, p_request, p_digest);
  IF decision <> 'reserved' THEN RETURN decision; END IF;

  -- reserve holds the current route lock. Its one positive reservation and
  -- this metadata reach the same commit. Existing rows are never marked here.
  UPDATE pm_cutover.admission AS a SET
    recovery_principal_hash = p_principal_hash, recovery_operation = p_operation,
    recovery_schedule_id = p_schedule_id, recovery_team_id = p_team_id,
    recovery_authority_hash = p_authority_hash
    WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
      AND a.digest = p_digest AND a.status = 'reserved' AND a.claim_xid IS NULL
      AND a.recovery_principal_hash IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'recovery reservation held';
  END IF;
  RETURN 'reserved';
END;
$$;

-- The ingress uses false for an authority rejection after verified rollback.
-- That outcome is terminal at cutoff but cannot later disclose a marker.
CREATE FUNCTION pm_cutover.reject(
  p_scope text, p_lane text, p_actor text, p_request text, p_digest text, p_recovery_allowed boolean
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE route pm_cutover.state%ROWTYPE;
BEGIN
  SELECT * INTO route FROM pm_cutover.state WHERE singleton FOR SHARE;
  IF route.phase IS DISTINCT FROM 'open' OR route.scope IS DISTINCT FROM p_scope
    OR pm_cutover.session_writer(route, 'ingress') IS NULL
    OR NOT pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, p_digest) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'KPI rejection held';
  END IF;
  UPDATE pm_cutover.admission AS a SET status = 'rejected', completed_at = clock_timestamp(),
    recovery_principal_hash = CASE WHEN p_recovery_allowed IS TRUE THEN a.recovery_principal_hash END,
    recovery_operation = CASE WHEN p_recovery_allowed IS TRUE THEN a.recovery_operation END,
    recovery_schedule_id = CASE WHEN p_recovery_allowed IS TRUE THEN a.recovery_schedule_id END,
    recovery_team_id = CASE WHEN p_recovery_allowed IS TRUE THEN a.recovery_team_id END,
    recovery_authority_hash = CASE WHEN p_recovery_allowed IS TRUE THEN a.recovery_authority_hash END
    WHERE a.scope = p_scope AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
      AND a.digest = p_digest AND a.epoch = route.epoch AND a.status = 'reserved' AND a.claim_xid IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pm_cutover.reject(p_scope text, p_lane text, p_actor text, p_request text, p_digest text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT pm_cutover.reject(p_scope, p_lane, p_actor, p_request, p_digest, true);
$$;

CREATE FUNCTION pm_cutover.recover_rejection(
  p_scope text, p_lane text, p_actor text, p_request text, p_principal_hash text, p_digest_or_null text
)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE a.lane
    WHEN 'workspace' THEN jsonb_build_object('status', 'rejected')
    WHEN 'bau' THEN jsonb_build_object('status', 'rejected', 'operation', a.recovery_operation,
      'scheduleId', a.recovery_schedule_id, 'teamId', a.recovery_team_id)
      || CASE WHEN a.recovery_operation = 'CONFIRM' THEN jsonb_build_object('authorityHash', a.recovery_authority_hash)
        ELSE '{}'::jsonb END
  END
  FROM pm_cutover.state AS s
  JOIN pm_cutover.admission AS a ON a.scope = s.scope
  WHERE current_setting('transaction_isolation') = 'read committed'
    AND s.singleton AND s.phase = 'open' AND s.scope = p_scope
    AND pm_cutover.session_writer(s, 'workspace') IS NOT NULL
    AND p_lane IN ('workspace', 'bau') AND p_principal_hash ~ '^[0-9a-f]{64}$'
    AND (p_lane = 'bau' OR p_digest_or_null IS NOT NULL)
    AND pm_cutover.valid_key(p_scope, p_lane, p_actor, p_request, coalesce(p_digest_or_null, repeat('0', 64)))
    AND a.lane = p_lane AND a.actor = p_actor AND a.request = p_request
    AND a.status = 'rejected' AND a.claim_xid IS NULL AND a.completed_at IS NOT NULL
    AND a.recovery_principal_hash = p_principal_hash
    AND (p_digest_or_null IS NULL OR a.digest = p_digest_or_null);
$$;

-- A native receipt using the derived BAU key shape needs positive lane
-- provenance. This gives a boolean only, without granting journal access.
CREATE FUNCTION pm_cutover.workspace_receipt_proven(p_scope text, p_actor text, p_request text, p_digest text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM pm_cutover.state AS s
    JOIN pm_cutover.admission AS a ON a.scope = s.scope
    WHERE current_setting('transaction_isolation') = 'read committed'
      AND s.singleton AND s.phase = 'open' AND s.scope = p_scope
      AND pm_cutover.session_writer(s, 'workspace') IS NOT NULL
      AND pm_cutover.valid_key(p_scope, 'workspace', p_actor, p_request, p_digest)
      AND a.lane = 'workspace' AND a.actor = p_actor AND a.request = p_request
      AND a.digest = p_digest AND a.status = 'committed' AND a.claim_xid IS NOT NULL
      AND a.completed_at IS NOT NULL
  );
$$;

REVOKE ALL ON FUNCTION pm_cutover.valid_recovery_metadata(text, text, text, text, text, text),
  pm_cutover.reserve_recoverable(text, text, text, text, text, text, text, text, text, text),
  pm_cutover.reject(text, text, text, text, text, boolean),
  pm_cutover.recover_rejection(text, text, text, text, text, text),
  pm_cutover.workspace_receipt_proven(text, text, text, text)
  FROM PUBLIC, anon, authenticated, pm_cutover_ingress, pm_kpi_server, pm_workspace_writer, pm_cutover_team_operator;
DO $acl$
BEGIN
  IF to_regrole('service_role') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION pm_cutover.valid_recovery_metadata(text, text, text, text, text, text),
      pm_cutover.reserve_recoverable(text, text, text, text, text, text, text, text, text, text),
      pm_cutover.reject(text, text, text, text, text, boolean),
      pm_cutover.recover_rejection(text, text, text, text, text, text),
      pm_cutover.workspace_receipt_proven(text, text, text, text) FROM service_role;
  END IF;
END;
$acl$;
ALTER FUNCTION pm_cutover.valid_recovery_metadata(text, text, text, text, text, text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.reserve_recoverable(text, text, text, text, text, text, text, text, text, text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.reject(text, text, text, text, text, boolean) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.recover_rejection(text, text, text, text, text, text) OWNER TO pm_cutover_owner;
ALTER FUNCTION pm_cutover.workspace_receipt_proven(text, text, text, text) OWNER TO pm_cutover_owner;
GRANT EXECUTE ON FUNCTION pm_cutover.reserve_recoverable(text, text, text, text, text, text, text, text, text, text),
  pm_cutover.reject(text, text, text, text, text, boolean)
  TO pm_cutover_ingress;
GRANT EXECUTE ON FUNCTION pm_cutover.recover_rejection(text, text, text, text, text, text),
  pm_cutover.workspace_receipt_proven(text, text, text, text) TO pm_workspace_writer;
GRANT pm_cutover_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
COMMIT;
