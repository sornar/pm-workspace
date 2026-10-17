# Operational hardening — local review, 16 September 2026

This tranche changes source and adds a migration for review. It does not deploy, apply a production migration, change Vercel settings or change the approved PM/MEMBER KPI authorization model.

## KPI persistence

All KPI insert/update destinations must be active teams. Historical KPIs in inactive teams remain readable and deletable; move to an active team before saving edits. Both normal commands and import rows use this rule. The new `20260916071654_kpi_active_team_enforcement.sql` migration adds a private trigger that locks the destination team with `FOR SHARE` for the transaction. This conflicts with non-key `is_active` changes; `FOR KEY SHARE` would not. The function has a fixed empty search path, qualified table references and revoked direct execution. Runtime roles receive no new team-update privileges.

Apply the new additive migration before a future release; readiness checks for the enabled trigger. Historical data is not rewritten. The migration is not run by application startup/build. Do not remove the trigger merely to restore an older application build; it protects writes from that build too. PostgreSQL locking reference: https://www.postgresql.org/docs/current/explicit-locking.html

## Team → Workstream taxonomy rollout

The additive `20260916183000_team_workstream_model.sql` migration introduces stable Team IDs, assigns every PM Workstream to exactly one Team, and adds optional KPI Workstream references. Existing PM Workstreams are assigned to `MASTER_ORDER_ALLOCATION`; existing KPI rows retain their current Team and remain Team-wide (`workstream_id` null). `department` is unchanged.

Apply the taxonomy migration **before** deploying the matching application source. The new runtime expects `public.teams.team_id`, `pm_workspace.pm_workstreams.teamId`, and the KPI `team_id/workstream_scope/workstream_id` columns. The migration also grants the dedicated KPI runtime read-only access to PM Workstream classification and extends the existing KPI write trigger so a supplied Workstream must be active and belong to the selected Team. Team IDs and Workstream parent-Team assignments are immutable through normal writes. If an operator renames `team_name`, an after-update trigger synchronizes the legacy `public.kpis.team` display text by stable `team_id`, so existing KPI relationships remain valid.

Do not bulk-classify historical KPIs by name or Department during rollout. After deployment, assign a Workstream only where business ownership is known; leaving it blank is the supported Team-wide state. Rollback to an application build that does not know the new columns remains data-compatible because the migration is additive, but do not remove its integrity trigger or stable Team IDs.

## FTE Plan + Actual rollout

The additive `20260916230000_fte_plan_actual.sql` migration is the schema prerequisite for the `/fte` application release. It depends on the Team → Workstream taxonomy migration above and must therefore be applied **after** `20260916183000_team_workstream_model.sql` and **before** the matching FTE application source. Readiness probes the FTE tables, so deploying the FTE-aware application against the preceding schema is expected to fail readiness rather than silently run with partial persistence.

The migration adds Task supporters plus private scoped tables for weekly capacity overrides/requests, weekly Plan allocations/requests, daily Actual entries, week-sheet workflow, owner reviews and exceptional backfill windows. Existing members/tasks remain valid: legacy default capacity and Task estimates may stay null, and the migration does **not** fabricate historical Capacity, Plan, Actual, approval or backfill records. Team, Workstream and Project reporting dimensions continue to derive from current Task relationships rather than being copied into FTE ledger rows.

Operational rules are: one Task owner plus zero or more supporters; **Actual | Plan** display order; weekly effective capacity with reasoned overrides, with `null` representing a legacy/unconfigured default rather than zero; BAU/PROJECT Actual requires a Task while ADHOC may be unallocated; duration and start/end clock modes both record credited Actual; Actual can exceed Capacity and produce utilization above 100%; owner-review/self-approval restrictions and PM final close remain server-enforced. Normal Actual editing is allowed through the seventh calendar day after the week ends. After that grace window, PM may open an audited Exceptional Backfill window for Actual only; historical Plan stays locked and affected reviews are revalidated on resubmission. Raw Actual notes/details are restricted by the FTE read projection, while the team board/dashboard use aggregate values only. Weekly Member Summary and Actual Detail exports are read-only and do not introduce bulk FTE ledger import.

This checkout is review-only. Do not apply either pending migration to production, change Vercel configuration or deploy the FTE release without separate explicit authorization. PostgreSQL integration verification must use only `PM_TEST_DATABASE_URL` on loopback with a database named `pm_workspace_test*`; if that safe test database is unavailable, mark the gate not executed. Never substitute a production `SUPABASE_DB_URL` for tests.

## Monitoring

- `GET /api/health`: existing process liveness `{ok:true,mode}`; does not prove database health.
- `GET /api/ready`: `{ok:boolean,requestId:string}`, HTTP 200 or 503, no-store. Checks both DB roles, scoped PM marker, schema read access, KPI enforcement trigger and write-gate shape. Maintenance `readOnly:true` remains ready.
- Requests must use the configured canonical origin/Host, including health endpoints. Preview-host checks are not a replacement for canonical-origin verification.
- Readiness uses separate disposable connections and a 4.5-second concurrent budget, 4-second connection/query limits and 3.5-second statement timeout. Connections/sockets are closed when the deadline is exceeded.
- JSON logs include server-generated request ID, allowlisted route/method, status, duration, validated operation/request ID and safe error code. Dependency probes log `pm`/`kpi` and duration. Raw bodies, auth headers, database URLs, cookies, error messages and user work content are excluded.

Use the `X-Request-ID` response header to correlate failures. This is source-level instrumentation, not a provisioned monitoring/alert service. A future deployment still needs an external readiness monitor and retained log collection. Write availability remains an explicit maintenance-gate decision, not a liveness failure.

## Workspace identity compatibility

1. Recover the exact existing `GOOGLE_SPREADSHEET_ID` value; never substitute a Supabase project reference, trim it, or create a new scope.
2. In a future rollout, set `WORKSPACE_SCOPE_ID` to that same value and retain the legacy alias temporarily. Different non-empty values fail configuration validation.
3. Confirm scoped data and recovery identity are unchanged. The hash input remains `google:<exact scope>`.
4. Remove the alias only after the rollback window. Restoring an older build requires the old alias again with the same value; no database migration or data copy is needed for the rename.

Current runtime/verification tools accept the new name. Historical Sheets migration/archive tools keep the Sheets variable because they may access the historical spreadsheet. No local or Vercel secret values were changed in this tranche.

## Repeatable verification

```sh
npm ci
npm test
npm --prefix integrations/smartkpi test
npm run typecheck
npm run build
# Point ONLY to an isolated local PostgreSQL administration database:
# PM_TEST_DATABASE_URL=postgresql://postgres:<test-password>@127.0.0.1:5432/pm_workspace_test_ci
npm run test:postgres
# Set PM_NATIVE_NEXT_TEST=1 for the next commands:
npx playwright test e2e/data-transfer.spec.ts --grep "KPI Excel import" --repeat-each=10
npm run test:e2e
```

The integration harness refuses non-loopback hosts, URL options and databases not named `pm_workspace_test*`. It creates a new randomly named disposable database, builds the legacy KPI prerequisites, applies PM migrations starting with `20260914093041_pm_workspace_control_store.sql`, and exercises RLS through separate non-superuser runtime logins. The earlier Supabase-auth app bootstrap and historical production-fingerprint cutover migration are intentionally excluded from this vanilla-PostgreSQL fixture. A local admin role is used only for fixture setup/cleanup and simulated operator deactivation.

The GitHub Actions workflow executes these gates with Node 24 and PostgreSQL 17, zero Playwright retries, isolated run data and failure traces/screenshots. Local verification can use another supported PostgreSQL version; report its version. Workflow source does not enable branch protection or prove a hosted CI run has passed.

## Import and performance behavior

Each import row still has its original durable request ID and confirmed outcome. PM imports defer full workspace refresh until completion/stop/error interruption. Version conflict, authorization loss and uncertain outcome stop the batch and refresh before another attempt; normal non-import saves retain their refresh behavior. Unknown results never receive a new ID.

The KPI file bridge now has a two-way readiness handshake, correlated parser requests and explicit success/error/timeout completion. The input remains disabled until the bridge is ready. Foreign-source/origin and stale responses are ignored. This corrects a real lost-message window; the unavailable historical flaky trace means it cannot establish that the same window caused the earlier reported failure.

`npm run benchmark:pm -- <label>` writes synthetic CPU/serialization measurements to `.data/benchmark-<label>.json`. It does not load environment credentials or connect to a database. See the accompanying review report for before/after measurements and remaining scalability limits.
