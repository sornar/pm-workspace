# Project planning release — 17 September 2026

User authorized implementation and production deployment after Q1–Q20 approval.
Source branch: `feature/project-templates-fte`, based on `e7ad04e`.

## Delivered

- Versioned project templates, scratch/project-copy authoring, PM approval and draft defaults for active workstreams.
- New/existing project plans, role mapping, workday scheduling and atomic weekly FTE allocation approval.
- Shared PM-maintained calendar, holiday-aware capacity, historical-week preservation and explicit deadline adjustments.
- Private scoped planning persistence, durable audit/receipts, draft visibility rules and bilingual activity details.
- Managed parent estimates roll up from leaves without rewriting legacy estimates or Actual.

## Review findings resolved

- Snapshot the complete existing task hierarchy to detect a subtask added after plan submission.
- Withdraw task review when plan approval changes task content.
- Apply approved existing-project title/owner/deadline, preserving historical original start dates.
- Reject unsupported existing hierarchy edits; preserve allocation workflow history.
- Validate persisted planning/calendar documents and hide private draft activity from other members.
- Preserve PostgreSQL DATE values as calendar dates. A production read on Windows exposed UTC conversion of local-midnight Mondays to Sundays; SQL DATE-to-text projection and regression tests fix this without modifying stored dates.
- Browser trace identified a pre-existing demo sign-in race in the FTE helper: navigation cancelled login before session initialization. Wait for the authenticated workspace shell; no timeout increase or retry added.
- A second run exposed a recovery-test race: reload happened before the injected lost response completed. The test now waits for the simulated abort and enabled recovery action before reload. Durable replay assertions remain unchanged.
- A subsequent FTE workflow assertion read capacity before the save request committed (40 instead of 38). FTE mutation clicks now await the successful command response before dependent assertions or navigation.

## Verification

- PM unit/regression: **242/242 passed** (`.data/project-planning-unit-final.log`).
- SmartKPI regression: **122/122 passed** (`.data/project-planning-kpi.log`).
- PostgreSQL suite with isolated runtime logins: **18/18 passed**; additional populated FTE date round-trip: **1/1 passed**.
- Targeted planning/calendar browser workflow: **3/3 passed**; desktop/mobile screenshots inspected.
- First three full production-build browser runs: **59/60 passed** each, with distinct test synchronization races diagnosed from traces and corrected. Final run recorded below.
- Final native production-build browser suite: **60/60 passed, retries 0** (3.7 minutes; `.data/project-planning-browser-verified.log`).
- Final local production build and TypeScript check passed. Vercel's final deployment build also passed.
- Production schema dry-run selected only `20260917040806_project_planning_documents.sql`. Applied successfully using fetched remote history in ignored release staging. No historical migration was repaired or replayed.
- Read-only production bootstrap dry-run succeeded after date decoder correction, finding Master Data, Ordering and Allocation Management proposals.
- Supabase security advisor before/after migration: no new schema finding. Existing [leaked password protection warning](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) remains; PM uses its existing Google sign-in.

## Production evidence

Previous canonical deployment: `dpl_G4Stp3QLmpj9QP8QFQqUpx4WNuUg`.
Final deployment: `dpl_2KNc7tX2rRFRjRJhwP9SH78zzeuu` (`smartkpi-d4ur8l88m-sornar-s-projects.vercel.app`). Promotion succeeded and a separate canonical lookup confirmed `https://smartkpi.vercel.app` resolves to this deployment.

- Final live checks at **2026-09-17 04:46:29 UTC**: `/api/health` HTTP 200, google mode; `/api/ready` HTTP 200, request ID `bce58f5b-45a6-4643-9bc6-48bfa426b5b8`.
- Bootstrap committed **3 DRAFT templates**: Master Data, Ordering, Allocation Management. Before/after comparison confirmed projects, tasks and the complete FTE ledger unchanged.
- Production table RLS verified enabled; anon SELECT false, authenticated INSERT false, application writer INSERT true.
- Live browser: existing Google account signed in successfully; authenticated dashboard loaded. Verified the three template drafts, Project FTE Plans tab and Settings work calendar with Monday–Friday 09:00–18:00 / 12:00–13:00 break. No template was published and no synthetic project or calendar exception was saved.
- Temporary pulled/merged credential files were removed. The task's isolated local PostgreSQL process was stopped. Vercel environment values were not changed.

## Verification boundaries and operation

Automated browser flows use isolated demo data and mocked Google responses where applicable. Separately, existing-account Google sign-in and authenticated navigation were verified in the live browser. New-user signup/approval and production project/task creation were not exercised with synthetic business records. Default proposals are drafts only; PM publication remains a business decision. No official holidays were invented.

Do not blindly roll back to a pre-feature binary after planning audit records exist: it lacks planning identity validation. Retain the new reader/validator in a compatibility build or roll forward. See [feature guide](project-templates-planning.md).

Vercel dependency installation reports two moderate dependency advisories; dependencies were not force-upgraded as part of this feature.
