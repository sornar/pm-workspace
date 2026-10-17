# Workstream lifecycle

PMs can deactivate and reactivate each workstream in Workspace Settings > Workstreams. Active/inactive status is shown beside the edit and lifecycle actions in Thai and English.

Deactivation preserves existing tasks, IDs, links, dashboard totals and filter options. Inactive groups are excluded from new task assignment choices. Existing tasks can still be edited in their original group or moved to an active group. Server validation blocks creating or moving a task into an inactive group, including direct API requests.

Status changes use the existing audit ledger, optimistic version checks and request retry protection. Legacy records without an active flag remain active. Renaming an inactive group preserves its inactive status. PM-only controls and backend permissions prevent members from changing lifecycle status. This feature provides reversible deactivation, not permanent deletion.

Validation on 2026-09-14: 78 backend tests and four Workstream browser tests passed. Tests cover persistence/replay, role restrictions, stale changes, safe retries, preserved tasks, blocked assignments, edit behavior, reactivation and mobile layout. Test data is separate from the running demo data. See .data/workstream-lifecycle-tests.log and .data/workstream-lifecycle-ui.log.
Final production build and TypeScript passed. The local server was restarted successfully; /api/health returned ok=true, mode=demo.
