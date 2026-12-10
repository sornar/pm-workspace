-- psql variables: release_id, operation, database_project, and writers (a JSON array).
-- Use the approved database-owner connection for the intended project.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '20s';

SELECT coalesce((SELECT CASE WHEN count(*) = 1 THEN min(scope) END FROM pm_workspace.pm_storage), '') AS workspace_scope,
  coalesce((SELECT body->'readOnly' = 'false'::jsonb FROM pm_workspace.kpi_documents WHERE kind = 'system' AND id = 'writes'), false) AS legacy_writes
\gset

SET LOCAL ROLE pm_cutover_owner;

WITH requested AS (
  SELECT request.*
  FROM jsonb_to_recordset(:'writers'::jsonb) AS request(slot text, store text, login text)
), roster AS (
  SELECT requested.*, roles.oid, roles.rolvaliduntil,
    pm_cutover.eligible_writer(roles.oid, roles.rolname, requested.store) AS eligible,
    writer.deployment, writer.activated_epoch
  FROM requested
  LEFT JOIN pg_roles AS roles ON roles.rolname = requested.login
  LEFT JOIN pm_cutover.writer AS writer ON writer.login_oid = roles.oid AND writer.login_name = roles.rolname
    AND writer.store = requested.store AND writer.scope = :'workspace_scope'
), lanes(lane) AS (
  VALUES ('auth'), ('automation'), ('bau'), ('classic'), ('google_groups'),
    ('limiter'), ('period'), ('scim'), ('team'), ('workspace')
)
SELECT jsonb_build_object(
  'schema', 'smartkpi.production-host-database-witness.v1',
  'databaseProject', :'database_project', 'releaseId', :'release_id', 'operation', :'operation',
  'observedAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'database', current_database(), 'sessionUser', session_user, 'effectiveUser', current_user,
  'phase', state.phase, 'epoch', state.epoch, 'activeDeployment', state.deployment,
  'legacyWritesPreserved', :'legacy_writes'::boolean, 'scopeSha256', encode(sha256(convert_to(:'workspace_scope', 'UTF8')), 'hex'),
  'cutoff', (SELECT jsonb_build_object('epoch', cutoff.epoch, 'highWater', cutoff.high_water,
    'closedAt', to_char(cutoff.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    FROM pm_cutover.cutoff AS cutoff WHERE cutoff.epoch = state.epoch),
  'unresolvedAdmissions', (SELECT count(*) FROM pm_cutover.admission WHERE status = 'reserved'),
  'unresolvedDispatches', (SELECT count(*) FROM pm_cutover.outbox_event WHERE phase IN ('leased', 'armed', 'started', 'unknown')),
  'lanes', (SELECT jsonb_agg(jsonb_build_object('lane', lane, 'held', pm_cutover.scope_held(:'workspace_scope', lane)) ORDER BY lane) FROM lanes),
  'writers', (SELECT jsonb_agg(jsonb_build_object('slot', slot, 'store', store, 'oid', oid::text, 'deployment', deployment,
    'activatedEpoch', activated_epoch, 'eligible', eligible,
    'identitySha256', encode(sha256(convert_to(array_to_json(ARRAY[store, current_database(), login])::text, 'UTF8')), 'hex'),
    'passwordExpiresAt', to_char(rolvaliduntil AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY slot, store) FROM roster)
)
FROM pm_cutover.state AS state
WHERE state.singleton AND :'workspace_scope' <> ''
  AND (state.phase <> 'open' OR state.scope = :'workspace_scope');

ROLLBACK;
