# Project governance

Open `/governance` or the Governance navigation item. Project cards link to `/governance?project=<id>` and show counts of open risks and proposed decisions. The dashboard summarizes records for active projects.

## Risks

Record a project, owner, description, mitigation or next action, follow-up due date, likelihood and impact. Each score ranges from 1 to 5; the displayed score is their product, with scores at least 15 highlighted in the summary. This is a prioritization aid, not a probability or financial-loss estimate. Statuses are Open, Monitoring and Closed; closed records remain visible and can be reopened by an authorized editor.

## Decisions

Members may propose decisions, including alternatives in the description. Only a PM can approve or reject a proposed decision, and a nonempty rationale is mandatory. The system records the authenticated PM and timestamp. Final outcomes are immutable; a change in direction requires a new proposal, preserving the original record.

## Permissions and persistence

Active members see the shared register and may create/edit records they own. Only PMs may assign other owners. Kind and project are immutable after creation. Archived projects remain visible but require restoration before governance writes. Stale versions, invalid owners/projects, invalid scores and unknown fields fail server-side. Duplicate request IDs use the existing idempotent command ledger.

The current governance row, immutable audit event, request metadata and idempotency receipt are committed atomically in the same PostgreSQL transaction as the rest of the PM command. Entity versions and server-side validation remain the conflict boundary. No task statuses or project dates are changed by governance commands. See [ARCHITECTURE.md](ARCHITECTURE.md) for the production persistence model.

## Verification

Domain tests cover risk lifecycle, permissions, validation, stale versions, duplicate requests, immutable decisions, archived projects, historical serialization compatibility and reordered history. Browser tests cover creation, editing, PM decisions, persistence after reload, project links, direct API denial for members, and mobile width.

The checks above are historical local/Demo feature verification; they do not define current production deployment status. Current production authentication and persistence boundaries are documented in [ARCHITECTURE.md](ARCHITECTURE.md).
