# KPI inside PM Workspace

PM Workspace is the replacement application for Smart KPI. The KPI menu uses the existing KPI calculations, ratings, SMART details, comments, filters and import/export interface, inside the PM shell. Imported source baseline: https://github.com/sornar/smartkpi commit `8825abd9c4aa36c775326778be665b99fbf9fbc7`.

## One account and access model

- PM Google sign-in is the supported Google-mode sign-in. New applicants wait for Workspace administrator approval (legacy PM in COMPATIBILITY).
- In COMPATIBILITY, active approved legacy PM/MEMBER accounts retain shared KPI reads/writes and can recover their own outcomes. In ENFORCED, records and Team catalogs are limited to visible Team memberships for non-admins; only Workspace Admins can issue KPI mutation commands or read classic KPI outcomes and audit/archive/import recovery collections. Outcome receipts remain bound to the original actor. Team PM membership alone does not grant KPI write access.
- PM Workspace settings administer membership. The old Smart KPI username/password login, role assignment and admin Edge Function are not used by the integrated application.
- Every KPI read/write checks the current PM member and session on the server. Writes require the PM CSRF token and matching origin. Deactivation blocks further requests immediately after the membership change is visible to the PM repository.
- `public.teams` is the canonical Team master for both KPI and PM Workstreams. In ENFORCED, active Team memberships define read boundaries for non-admins. Each Workstream belongs to one Team; Tasks derive Team from their Workstream. A KPI requires Team and may optionally reference a Workstream from that same Team. No Workstream means Team-wide / not assigned. Stable `team_id` owns identity; renaming `team_name` synchronizes the legacy KPI `team` display text without changing relationships.
- `department` remains separate from Workstream. Existing KPI rows are backfilled only to stable Team identity and remain Team-wide; migration does not infer Workstream from KPI names or Department.
- Authorized active teams populate the form. Historical KPI data is retained. Inactive-team KPIs remain subject to read/write authorization; an authorized editor must move them to an active team before saving edits. The PostgreSQL trigger checks and locks the destination Team and, when supplied, verifies the Workstream is active and belongs to that Team.

## Runtime and data

The browser reads session, teams, records, audit, archives and import outcomes through `/api/kpi/*`. All writes use versioned `/api/kpi/commands` with durable request IDs. Legacy unversioned mutation endpoints are rejected. Its content security policy only allows same-origin connections. No Supabase token, API key, database password or separate saved login is sent to the browser.

Production uses the existing `public.kpis` and `public.teams` tables in Supabase project `oovdrqxuhclpwrtayvgm`. `SUPABASE_KPI_DB_URL` is a dedicated server-only PostgreSQL direct/session connection. The server uses parameterized queries, a bounded pool and statement timeouts. The existing `SUPABASE_DB_URL` remains the separate PM control-store connection.

Demo mode never connects to live KPI data. It uses `<DEMO_DATA_PATH>.kpis.json` with local demo teams. Production refuses to start without its KPI database setting; it never silently falls back to demo.

The imported legacy auth/admin source and SQL remain reference material for provenance and regression tests. They are not served as browser assets or executed as PM migrations. The old Supabase SDK is no longer loaded by the application.

## Browser request recovery

Updated Workspace, classic KPI, KPI Period and recurring BAU clients retain the original owner-scoped request envelope in a versioned browser sidecar before dispatch. A pending request keeps its original request ID and command through recovery. Session, CSRF, integration-secret and SCIM-secret headers are not stored in the sidecar; a pending BAU Confirm command can contain its signed preview token. After the existing response-shape check or a definite first-attempt rejection, the full sidecar is replaced with a minimal request-ID marker. That marker remains until a later request replaces it. A confirmed sign-out does not erase an unresolved journal, and the original account must return to recover it.

If storage cannot be read or verified, new writes are blocked rather than assuming the previous request failed. If storage fails before a request can be preserved, its only remaining copy may be in the open page; do not close or reload until it is reconciled. If ENFORCED access to a pending classic KPI outcome is denied, its original journal stays held and recovery may require restoring the owner's Workspace Admin authority. A missing outcome receipt does not prove that a write did not commit. An expired BAU preview token leaves the original request pending for reconciliation; the client does not silently issue a replacement ID. Browser storage can still be cleared, evicted or corrupted, and keys scoped by account do not protect data from other scripts or users of the same browser profile.

The classic KPI outcome access check uses the PM repository snapshot read for that request; it does not guarantee atomic revocation across the PM and KPI stores.

These checks validate the existing response shapes; they do not prove server commit, actor authority or deployment identity. Older tabs and rolled-back clients can ignore the sidecar, so this local protocol alone does not establish mixed-version or weighted-rollout safety.

## Production status

The deployed commit/time, schema readiness and access cutover mode are unverified in the 4 October 2026 local review (D14). The source supports Team → Workstream; the additive `20260916183000_team_workstream_model.sql` migration is a prerequisite for the matching runtime because it reads `team_id`, `workstream_id` and Workstream parent-Team metadata. Existing KPI rows migrate as Team-wide; assigning specific Workstreams is a separate business-data action. Check operator evidence before deciding which release/migrations are pending.

The source serves KPI inside PM Workspace. The native Next.js API entry and standalone Node entry share PM session/authorization and the KPI protocol. Google mode uses a dedicated server-only PostgreSQL connection; Google Sheets is not a runtime store. Historical cutover records do not verify the currently deployed release.

The legacy Smart KPI browser/database access paths and admin mutation function were retired during the 14 September 2026 cutover. Current access is through the PM Workspace backend, with stable request IDs, version checks, audit and recovery rules enforced server-side. Historical cutover detail is retained separately in the private operator archive; current topology and configuration are defined only in [ARCHITECTURE.md](ARCHITECTURE.md).

## Verification

`npm test`, `npm test --prefix integrations/smartkpi`, `npm run typecheck`, `npm run build`, and focused Playwright suites cover the PM gate, COMPATIBILITY/ENFORCED access, CSRF, deactivation, validation, demo persistence, direct KPI entry and UI behavior. A command list is not a passing result; record actual checks for each local batch. Activity Log includes a KPI audit/import view for authorized actors.

## Page layout

KPI uses the PM page width without an outer panel or duplicate visible heading. The embedded client reports its natural content height so the main PM page handles vertical scrolling. Its colors and font family come from the active PM theme. Individual summary cards, filters and the records table follow the shared panel and control styling. Modal positioning follows the visible parent viewport so forms remain usable as the page scrolls.
