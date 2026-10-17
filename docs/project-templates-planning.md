# Project templates, calendar and FTE planning

## Using the feature

Open **Projects → Templates** to author a template, create one from an existing project, or propose defaults for active workstreams. Defaults are editable drafts, not approved company procedures. Published templates remain usable when a new revision is drafted. Archive a template to stop new use; already-created projects are independent snapshots.

All approved members may draft and submit. Only a PM may publish a template or approve a project plan (including their own). Return requires a reason. Editing after submission requires another submission. Private drafts and their activity entries are visible only to their author and PMs.

Open **Projects → FTE Plans** to start from a published template or a blank plan. Existing project cards also offer planning and template actions. Assign each role to an active member, review dates and weekly hours, then submit for PM approval. Draft hours do not reserve capacity. Approval atomically creates or updates the project, tasks, hierarchy and weekly allocations. Other committed work is included in capacity checks; unknown capacity blocks approval and overload requires the PM to provide a reason.

For existing projects, historical start dates, Actual and past-week allocations are preserved. The editable planning start controls the forward planning window. Existing hierarchy relationships are fixed. All current/future allocation rows must remain represented; zero hours explicitly removes an eligible future allocation. Stale tasks, hierarchy, projects, calendar or allocations require refreshing and reviewing again.

Parents created by planning total their leaf estimates. Ordinary leaf edits and new subtasks keep these totals current and withdraw pending review if content changes. Edit leaf estimates rather than parent totals. A leaf with existing Plan or Actual records cannot become a parent, avoiding double counting. Legacy parent estimates and historical effort are not silently recalculated.

## Working calendar

Open **Workspace settings → Work calendar**. Everyone may view; only PMs may change it. Normal work is Monday–Friday, 09:00–18:00 with 12:00–13:00 lunch: eight hours per Manday. PMs enter named full-day holidays and special working dates. No official holiday calendar is assumed or preloaded.

Weekly capacity scales normal capacity by working days / 5. Explicit weekly capacity overrides are final net values and are not reduced twice. Past weeks are locked. Calendar edits do not automatically move existing deadlines; the settings screen identifies affected dates for explicit PM adjustment. Submitted plans must be reviewed again after a calendar change.

## Persistence and release

`20260917040806_project_planning_documents.sql` adds one scoped JSON document table in the private PM schema. RLS is enabled; public, anon and authenticated roles have no table access. The existing server writer receives only SELECT/INSERT/UPDATE. Existing projects/tasks/FTE tables, receipts and the transaction lock remain authoritative.

Apply this additive migration before promoting the new application. Once the new application is active, `scripts/bootstrap-project-templates.ts` can propose the initial draft templates under the configured active bootstrap PM. It defaults to dry-run; `--apply` uses a durable release receipt and verifies project/task/FTE data did not change. It never publishes templates or creates real project work.

**Rollback:** Before any planning/calendar command is stored, the previous deployment remains compatible with the additive empty table. After planning activity has been written, do not blindly restore a pre-feature binary: old state validation does not recognize planning activity identities. Roll forward with a corrected build or prepare a compatibility build retaining planning table reads and validation. Never delete planning history to make an older binary start.

## Boundaries

- Holidays and special workdays are full-day exceptions, not partial-day calendars.
- Existing task hierarchy cannot be rearranged through replanning.
- Templates provide draft task structures; PM remains responsible for approving estimates, role mappings and capacity.
- The existing full-state transaction architecture remains; this feature does not introduce relational command handlers or pagination.
