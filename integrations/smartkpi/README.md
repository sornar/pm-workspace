# SmartKPI

SmartKPI is a static KPI-management application backed by Supabase Auth, Postgres Row Level Security, the Supabase Data API, and one privileged Edge Function. The browser is implemented with HTML, CSS, and JavaScript; automated verification uses Node.js's built-in test runner.

## Access model

SmartKPI uses **username-only** sign-in. The browser normalizes the entered username and authenticates it internally as `<username>@cpf.co.th`; the generated Auth email is not displayed in the user interface.

There is **no self-registration**. An approved administrator creates accounts, assigns authority, assigns teams, resets passwords, and revokes sessions through the `admin-users` Edge Function.

- **Admin, editor, viewer:** admins can administer users, teams, and all KPI rows; editors can maintain KPI rows only in assigned active teams; viewers have read-only access to assigned active teams.
- **Team assignment** is independent from authority. Non-admin users must have at least one active assigned team.
- The protected root administrator is protected by the existing authorization policy. It cannot be demoted or deactivated, and only that account may reset its password or revoke its sessions.
- Public access remains closed. Do not restore **anonymous CRUD** grants or permissive anonymous RLS policies.

The **authenticated Supabase `kpis` table is the source of truth** for KPI data. Browser **localStorage is not used for KPI persistence**.

## Repository structure

```text
.
├── index.html                         Browser UI and Supabase configuration
├── style.css                          Responsive application styling
├── script.js                          KPI data, validation, import/export, and rendering
├── auth-core.js                       Shared username/authentication helpers
├── auth-client.js                     Browser Supabase Auth adapter
├── permissions.js                     Role and team authorization helpers
├── admin-client.js                    Browser Edge Function adapter
├── supabase/
│   ├── config.toml                    Edge Function JWT-verification setting
│   ├── migrations/                    Ordered database and security migrations
│   └── functions/admin-users/         Privileged user/team administration function
├── tests/                              Automated contracts and SQL probes
├── tools/                              Review/package helper scripts
└── docs/                               Design and implementation records
```

## Browser configuration

Configure the project URL and a **publishable** API key in `index.html`:

```html
<script>
    window.KPI_SUPABASE_CONFIG = {
        url: 'https://<project-ref>.supabase.co',
        publishableKey: 'sb_publishable_...',
        table: 'kpis',
        seedSampleData: false
    };
</script>
```

A publishable key is expected in browser code. Never place an `sb_secret_...` key, legacy `service_role` key, database password, or user password in the repository or frontend.

The browser loads the pinned `@supabase/supabase-js@2.110.1` bundle. Package versions are also pinned in the Edge Function imports.

## Database deployment

### 1. Base-table prerequisite

The ordered migrations assume `public.kpis` already exists. For a new project, create the base table first:

```sql
create table if not exists public.kpis (
    id bigint primary key,
    name text not null,
    owner text not null,
    team text not null,
    department text,
    target numeric not null,
    actual numeric not null default 0,
    unit text not null,
    start_date date not null,
    end_date date not null,
    remark text,
    smart json not null default '{}'::json,
    sort_order integer not null default 0,
    rating_grade smallint not null default 3 check (rating_grade between 1 and 5),
    rating_criteria json not null default
        '{"rating2Min":70,"rating3Min":100,"rating4Min":110,"rating5Min":125}'::json,
    last_year_result numeric,
    rating_justification text not null default '',
    midyear_comment text not null default '',
    yearend_comment text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.kpis enable row level security;
```

### 2. Apply ordered migrations

The migration versions are unique and match the versions already recorded in the linked Smart KPI project:

1. `20260711000445_authenticated_team_editing.sql`
2. `20260711000904_add_user_team_access_team_index.sql`
3. `20260711010450_admin_mutation_rpcs.sql`
4. `20260711065541_security_and_audit_hardening.sql`

The final migration fixes the KPI audit trigger's `search_path`, preserves `created_at` on updates, makes `updated_at` server-owned, and removes public execution from the internal `rls_auto_enable()` SECURITY DEFINER function when that function exists.

Using the Supabase CLI:

```bash
supabase link --project-ref <project-ref>
supabase db push
```

Review the generated migration plan before applying it to production. The first migration also renames existing `Order Management` KPI rows to `MASTER&ORDER ALLOCATION`; confirm that this mapping is correct for the target database.

## Edge Function deployment

`supabase/config.toml` sets:

```toml
[functions.admin-users]
verify_jwt = false
```

This is intentional. The handler validates the caller's bearer token itself, calls `auth.getUser`, verifies a live RLS-visible administrator profile, and only then uses its server-side administrative client.

Deploy after the database migrations:

```bash
supabase functions deploy admin-users
```

The function prefers the current hosted environment variables `SUPABASE_PUBLISHABLE_KEYS` and `SUPABASE_SECRET_KEYS`. It retains compatibility with `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` for older/local environments. Secret keys remain server-side and bypass RLS, so they must never be logged or returned.

The function accepts only the configured GitHub Pages origin plus local development origins. Update the CORS allowlist and its tests together before deploying under a different production host.

## Local development

Serve the repository over HTTP; do not open `index.html` directly from the filesystem.

```bash
python -m http.server 8000
```

Then open `http://127.0.0.1:8000`.

The application still connects to the configured hosted Supabase project unless you replace the URL and publishable key with a local Supabase environment.

## Verification

Run the complete automated suite:

```bash
npm test
```

Run syntax checks for browser JavaScript:

```bash
node --check auth-core.js
node --check auth-client.js
node --check permissions.js
node --check admin-client.js
node --check script.js
```

The test suite covers authentication mapping, permissions, administrator invariants, Edge Function contracts, RLS contracts, CSV parsing and formula-injection protection, Bangkok business-date normalization, deterministic pagination, delta-only persistence, identifier generation, migration ordering, and security hardening.

## KPI behavior

### Progress and status

Progress is calculated as `actual / target × 100` when the target is greater than zero.

- Completed: progress at least 100%
- On-track: progress from 70% to below 100%
- At-risk: progress from 40% to below 70%
- Off-track: progress below 40%

Rating thresholds are stored per KPI in `rating_criteria` and are separate from the progress-status thresholds.

### Data import and export

- CSV imports are limited to 5 MB.
- Header names are normalized and duplicate normalized headers are rejected.
- Unterminated quoted fields and malformed rows are rejected instead of being partially imported.
- Imported `created_at` and `updated_at` values are not authoritative; the database owns audit timestamps.
- Unknown imported IDs are treated as new rows and receive collision-resistant IDs.
- CSV export neutralizes spreadsheet formula prefixes in text values.
- Timestamps are converted to the Asia/Bangkok business date where a date-only field is required.

### Persistence

KPI mutations send only the changed rows and explicit deletions. Saving one KPI does not overwrite or delete unrelated rows. Remote reads use deterministic `sort_order, id` pagination so datasets larger than the API page size load completely.

## Production security checklist

Before release:

1. Confirm RLS is enabled on every exposed table and run the Supabase Security Advisor.
2. Keep the GraphQL/table grants only where required by the authenticated application and verify the corresponding RLS policies.
3. Enable leaked-password protection in Supabase Auth settings where the project plan supports it.
4. Confirm the `admin-users` function is deployed with `verify_jwt = false` and that handler-owned authentication tests pass.
5. Confirm no secret/service-role key is present in browser assets, logs, screenshots, or documentation.
6. Exercise administrator actions with an admin, editor, viewer, revoked session, and inactive user.
7. Back up production data and review migration SQL before applying changes.

## Troubleshooting

### Sign-in fails

- Confirm the username exists in Supabase Auth as `<username>@cpf.co.th`.
- Confirm the matching `public.app_users` row exists, is active, and has the expected authority.
- Confirm the account has an active team assignment unless it is an administrator.
- Inspect the browser network response without exposing tokens in screenshots or logs.

### KPI data does not load

- Confirm `window.KPI_SUPABASE_CONFIG.url` and `.publishableKey` are correct.
- Confirm the user's session is active and `private.is_active_session()` can see it.
- Confirm the RLS policies and table grants from the migrations are present.
- Confirm the requested team is active and assigned to the user.

### Administrator actions fail

- Confirm the `admin-users` Edge Function is deployed from this repository.
- Confirm the function's CORS allowlist includes the exact production origin.
- Confirm the administrative RPC migration is applied.
- Confirm the caller is an active administrator and its session has not been revoked.
- Review sanitized Edge Function logs and the HTTP status contract in `tests/edge-function-contract.md`.
