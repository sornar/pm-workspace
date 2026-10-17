# Admin Users Edge Function Contract

Task 4B remains local-only: no function deployment and no live Supabase write.

## Deployment manifest

- Function: `admin-users`
- Entrypoint: `admin-users/index.ts`
- Files: `admin-users/index.ts`, `admin-users/validation.js`,
  `admin-users/handler-helpers.js`, `admin-users/operations.js`, and
  `_shared/auth-core.js`
- `verify_jwt: false`

The handler owns strict bearer validation, `auth.getUser(token)`, live-session
authorization through caller-scoped RLS, CORS, OPTIONS, and 401 responses.
It prefers `SUPABASE_PUBLISHABLE_KEYS` and `SUPABASE_SECRET_KEYS` and retains
legacy-key fallback for local or older environments. No
anonymous action exists. `_shared/auth-core.js` must remain byte-identical to
browser `auth-core.js`.

## HTTP contract

| Request | Status |
| --- | ---: |
| Allowed-origin `OPTIONS` | 204 |
| Disallowed-origin request | 403 |
| Missing/malformed/invalid bearer token | 401 |
| Token with no live RLS-visible admin profile | 401 |
| Active non-admin | 403 |
| Unsupported method | 405 |
| Invalid JSON/action input | 400 |
| Missing target | 404 |
| Duplicate or invariant conflict | 409 |
| Clear dependency/configuration failure | 500 |
| Successful action | 200 |

Success is `{ "ok": true, "data": ... }`; error is
`{ "ok": false, "error": "generic message" }`. Browser origins are limited
to exact `https://sornar.github.io`, `http://localhost:<1-65535>`, and
`http://127.0.0.1:<1-65535>`.

## Authorization and actions

`requireAdmin` uses the bearer token on a caller-scoped publishable client.
After `getUser`, it reads `app_users` through RLS. The RLS policy calls
`private.is_active_session()`, so a revoked session cannot reach service-role
operations even while its access token remains cryptographically valid.

- `list_users`: paginates app profiles, assignments, and Auth users; returns
  only `userId`, `username`, `authority`, `isActive`, `teams`, `createdAt`, and
  `lastSignInAt`.
- `create_user`: creates Auth first, then calls atomic
  `admin_create_app_user`; failure attempts Auth cleanup. An orphan Auth user
  has no app profile and therefore no access.
- `update_access`: atomic `admin_update_user_access` only.
- `reset_password`: retries explicit revocation up to three times before any
  password change and aborts unchanged if it fails. After the password change,
  it retries revocation three times; failure attempts atomic fail-closed
  deactivation and always returns 500.
- `set_active`: atomic `admin_set_user_active` only; false also deletes sessions
  in the same database transaction.
- `revoke_sessions`: verifies target then calls `admin_revoke_user_sessions`.
- `create_team`: locked `admin_create_team`; duplicate maps to 409.
- `update_team`: sends only the requested patch to the locked RPC; the database
  resolves final values after `SELECT FOR UPDATE` and returns the final row.

Usernames are provisioned in Supabase Auth as `<username>@cpf.co.th`; the browser
continues to expose username-only sign-in. The protected root account cannot be
demoted or deactivated by any actor.
Only that root user may reset its password or revoke its sessions; this is
enforced in both Edge operations and the locked session-revoke RPC.
Privileged RPCs use stable custom SQLSTATEs for validation/not-found/conflict;
schema/dependency errors such as `PGRST202` remain HTTP 500.

## Remaining cross-system limit

Supabase Auth and Postgres cannot share a transaction. Pre-revocation must
succeed before password change. Supabase documents password change as session
terminating; post-revocation is defense in depth. If it fails, deactivation is
the fallback. Root protection can reject that fallback for the protected root account, but
pre-revocation already succeeded and password change also terminates sessions.
The function still returns 500 and requires Task 5 live proof.

## Required live verification

Root must first apply and review migrations through
`20260711065541_security_and_audit_hardening.sql`, deploy the five-file bundle
with `verify_jwt:false`, and test preflight, invalid/revoked/non-admin JWTs,
pagination, all eight actions, conflict mapping, Auth cleanup failure, reset
fallback, last-admin protection, team deactivation protection, and sanitized
logs/responses. This local phase does not claim runtime or database GREEN.
