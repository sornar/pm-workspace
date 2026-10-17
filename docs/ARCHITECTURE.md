# ADR-001: Production architecture

**Status:** Accepted / current  
**Last reviewed:** 16 September 2026
**Scope:** Production PM Workspace and integrated KPI runtime

This document is the single current architecture decision record for production. Dated setup, hardening, migration and cutover records are retained separately in the private operator archive as historical evidence and must not be treated as current operating instructions.

**Local review note:** the Team → Workstream taxonomy and FTE Plan + Actual changes are implemented in this checkout but are not deployed. The additive migrations are ordered: apply `20260916183000_team_workstream_model.sql` first, then `20260916230000_fte_plan_actual.sql`, and only then deploy the matching application release. Production remains on the preceding schema/application until separately authorized. See [operational hardening](operational-hardening.md) for rollout prerequisites.

## Decision

Production runs the PM Workspace as a Next.js application on Vercel. Google Identity Services is the identity provider, while authorization remains in the PM Workspace domain model. All live PM and KPI data is persisted in Supabase PostgreSQL through server-only database connections.

Google Sheets is **not** a production runtime data store. The pre-migration Sheet is a historical snapshot used only by explicitly invoked migration/archive tooling. `WORKSPACE_SCOPE_ID` is the stable workspace scope used by relational PM rows and browser/request-recovery keys. `GOOGLE_SPREADSHEET_ID` remains a compatibility alias; either name must preserve the original exact value, and setting both to different values fails startup.

## Production topology

```mermaid
flowchart LR
    U[User browser] -->|HTTPS| N[Next.js / Vercel\nPM Workspace]
    U -->|Google Identity Services| G[Google OAuth / ID token]
    G -->|verified ID token| N

    N -->|session + CSRF + domain authorization| API[Server API/runtime]
    API -->|server-only TLS\nSUPABASE_DB_URL| PM[(Supabase PostgreSQL\npm_workspace schema)]
    API -->|server-only TLS\nSUPABASE_KPI_DB_URL| KPI[(Supabase PostgreSQL\npublic.kpis / public.teams)]

    PM --> PLOG[PM audit events\nrequest metadata + receipts]
    KPI --> KLOG[KPI audit / receipts\nrecovery documents]

    S[Legacy Google Sheet] -. historical source only .-> M[Operator migration/archive tools]
    M -. explicit operator action .-> PM
```

The browser never receives a Supabase database credential, service-role key or database password. The native Next API route delegates to the same server runtime used by the standalone Node entry point, so authorization and persistence rules are shared.

## Runtime boundaries

### Identity and authorization

- Production sign-in uses Google Identity Services; Supabase Auth is not part of the application login flow.
- The server verifies the Google credential and binds the Google subject to an active PM Workspace member.
- New users can request access, but access to workspace data starts only after PM approval.
- Sessions last up to 72 hours. Session cookies are `HttpOnly`, `SameSite=Lax` and `Secure` on HTTPS.
- Mutating requests require the configured origin plus the session CSRF token. Login uses a separate nonce challenge.
- Membership and role checks are enforced on the server for PM data and again before KPI operations.

### PM data

Current PM state is materialized in typed relational tables in the private `pm_workspace` schema, including members, projects, tasks, workstreams, task links/updates/hierarchy, governance, registrations, member-login state, Task supporters, weekly FTE capacity/Plan records, daily Actual entries, adjustment requests, week sheets, owner reviews and exceptional backfill windows.

FTE uses Task relationships as the dimensional source of truth: each Task has one owner and may have many active supporters; Team is derived through Task → Workstream → Team, while Project/Workstream are not duplicated into the Plan/Actual ledgers. `/fte` displays **Actual | Plan**. Weekly capacity is the denominator for Plan/Actual FTE and utilization; a legacy member may have capacity unconfigured (`null`), Actual may exceed Capacity, and an unstarted week can use Plan utilization as the informational status signal. BAU/PROJECT Actual must reference a Task; ADHOC may be unallocated. Normal Actual editing remains open through the seventh calendar day after the week ends; later historical correction requires a PM-controlled Exceptional Backfill window and does not unlock historical Plan. Raw Actual detail remains permission-filtered while aggregate team summaries exclude notes.

Every PM command runs inside one PostgreSQL transaction. The transaction acquires a workspace-scoped advisory transaction lock, applies current-state rows, immutable audit events, request metadata and durable request receipts together, then commits or rolls back as one unit. If the HTTP/COMMIT response is lost, the client must retry the **same request ID**; a saved receipt returns the original result instead of applying the command again.

`pm_workspace.pm_storage` records that the workspace was migrated. Production refuses PM data access when that marker is absent. The migration also installed a retired-writer guard so an old Sheets-backed deployment cannot resume writes after the relational cutover.

### KPI data

KPI business rows remain in `public.kpis`, while `public.teams` is the canonical Team master shared with PM Workstream classification. Teams have an immutable stable `team_id` separate from the renameable display `team_name`; a Team display-name rename synchronizes the legacy `public.kpis.team` compatibility text while relationships continue to use `team_id`. Every PM Workstream belongs to exactly one Team through `pm_workspace.pm_workstreams.teamId`; Tasks continue storing only the Workstream ID and derive Team through that relationship.

Every KPI requires a Team and may optionally reference one Workstream from that same Team. A null Workstream means Team-wide / not assigned. The database stores the PM workspace scope together with an assigned KPI Workstream so the foreign key resolves the correct scoped Workstream. `department` remains a separate KPI organizational attribute and is not used as a Workstream surrogate. Existing KPI rows are migrated to stable Team identity without guessing a Workstream; they remain Team-wide until explicitly classified.

KPI recovery documents, receipts and audit records are stored in private `pm_workspace` tables. KPI mutations run in PostgreSQL transactions under a dedicated advisory transaction lock and use versioned commands with stable request IDs. The database trigger enforces an active Team and, when present, an active Workstream belonging to that Team. In `COMPATIBILITY` mode, approved PMs and members retain the legacy shared KPI CRUD behavior. In `ENFORCED` mode, only a Workspace Admin may mutate KPI data; non-admin Team users can read only KPI rows and Team/Workstream metadata within their visible Teams, while KPI audit and recovery collections remain Workspace-Admin-only. Recovery operations such as restoring deleted KPI records or undoing eligible imports remain enforced by the KPI service.

### Demo mode

Demo mode is intentionally separate from production. It is loopback-only and persists fictional PM and KPI data to local files under `.data/`. Vercel refuses to run the application in demo mode. Demo data and demo identity are never evidence of production authentication or production database behavior.

## Deployment and configuration

Production is served from `https://smartkpi.vercel.app` using the native Next.js runtime in the Singapore Vercel region. `npm start` remains available as a standalone Node runtime for supported non-Vercel operation; both production entries use the same server API and PostgreSQL stores when `APP_MODE=google`.

Required production configuration:

| Setting | Purpose |
| --- | --- |
| `APP_MODE=google` | Select production authentication/storage mode |
| `APP_URL` | Exact public HTTPS origin used for Host/origin checks |
| `SESSION_SECRET` | Signs session and login-challenge tokens |
| `GOOGLE_CLIENT_ID` | Google Identity Services OAuth audience |
| `WORKSPACE_SCOPE_ID` | Stable workspace scope; retains the original migrated identifier |
| `GOOGLE_SPREADSHEET_ID` | Compatibility alias; must equal `WORKSPACE_SCOPE_ID` if both are set |
| `SUPABASE_DB_URL` | Server-only PM relational/control connection |
| `SUPABASE_KPI_DB_URL` | Server-only KPI connection |
| `SUPABASE_CA_CERT` | CA material used for verified PostgreSQL TLS |

`GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_PRIVATE_KEY` are not required by normal production runtime. They may be needed only by explicitly invoked historical migration/archive tools and must remain server/operator secrets.

## Security and consistency rules

1. No database secret or privileged Supabase credential is exposed to browser code.
2. Production PostgreSQL connections use dedicated server roles and verified TLS.
3. Browser/public database roles are not an application authorization boundary; PM Workspace membership is checked server-side.
4. PM writes are serialized per workspace by a PostgreSQL advisory transaction lock; KPI writes use a separate KPI advisory lock.
5. Request IDs are part of the correctness contract. Unknown outcomes are recovered by retrying the same request, never by inventing a new request ID.
6. Audit history and request receipts are durable server-side records and are not user-editable through normal application endpoints.
7. The old Google Sheet is historical only. Do not roll production back to a Sheets-backed build after relational writes have occurred.
8. Team is the parent classification; Workstream belongs to one Team. Tasks derive Team from Workstream. KPIs require Team and may use a same-Team Workstream; Department remains independent.
9. Schema migrations and cutover/recovery tools are operator actions; the application does not create roles or run schema migrations at startup.

## Consequences

- Production no longer depends on a single long-running writer process for correctness; transaction locks and receipts live in PostgreSQL and work across runtime instances.
- The application can use Vercel's native Next.js deployment while retaining the same server-side authorization model as the standalone Node entry point.
- The legacy spreadsheet identifier must remain stable even though the Sheet itself is no longer queried by production.
- Historical rollout documents can describe states that are no longer true. They are therefore archived and this ADR is authoritative for current architecture.

## Operational references

- [User onboarding](ONBOARDING.md)
- [Local development](LOCAL-RUN.md)
- [Import and export](import-export.md)
- [Activity Log](activity-log.md)
- [Governance](GOVERNANCE.md)
- Archived implementation and cutover evidence is retained separately in the private operator archive.
