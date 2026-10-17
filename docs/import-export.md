# Import and export

Every data menu has file actions. In the G3=B reduced release candidate, import/export and templates support **UTF-8 CSV only**. XLSX upload, export and templates are disabled pending separate security remediation.

| Menu | Import | Export |
| --- | --- | --- |
| Overview | Choose Tasks or Projects | Dashboard metrics |
| My Tasks / Team Tasks | Tasks and subtasks | Current filtered task set, including Gantt/board/roadmap filters |
| Projects | Projects (PM only) | Projects shown by the archive filter |
| Reviews | Progress, blocker and follow-up notes | Review queue |
| Governance | Risks and proposed decisions | Current project/type filters |
| KPI | Existing preview and recovery flow; UTF-8 CSV only | Filtered KPI list as CSV only |
| Activity Log | None: audit history is read-only | All matching PM activity pages, or KPI audit history |
| Settings | Members and workstreams (PM only) | Members and workstreams |

## Preparing a file

Open **Import → Download CSV template**. The CSV file contains column headers and one example row; replace the example before importing. Dates are `YYYY-MM-DD`; booleans are `true` or `false`. PM imports accept up to 200 data rows and 5 MB; KPI retains its 2,000-row limit with the same 5 MB file limit. Convert existing Excel workbooks into plain UTF-8 CSV outside SmartKPI before upload; spreadsheet formulas and rich-text objects are not imported.

Use IDs from Settings/Projects/Tasks exports for owners, workstreams, projects and parent tasks. Create/import parent tasks first, export them, then put their IDs in `parentTaskId` for subtasks. New task owners default to the signed-in user when the ownerId column is omitted.

An existing `id` means update and requires its exported `version`. An unknown ID fails; it never silently becomes a create. A blank ID creates a new record. Omitted fields keep their current value on updates; blank cells clear fields that allow empty values. Duplicate record IDs within a file fail validation after the first occurrence. Unchanged task rows are skipped.

Reviews uses a separate notes template: `id` is the **task ID**, `kind` is `PROGRESS`, `BLOCKER` or `FOLLOW_UP`, and `message` is the note. Each row adds a note. Review notes do not approve or reject tasks.

Task status, project archive state, workstream active state, decision outcomes and decision rationale/attribution, and existing member emails are read-only in imported exports. Use the existing workspace actions to change them. This protects the approval workflow. Editing a task in review has the same consequence as editing through its form: it returns to In progress. Final decisions remain immutable. Member roles and activation remain PM-only and the server still protects the last active PM.

## Preview, results and recovery

Nothing is saved when selecting a file. Expand a preview row to inspect its values and any error. **Import valid rows / retry** sends valid rows individually through the normal command API. A failed row does not roll back successful rows. Backend permissions and version checks run again when saving, so a valid preview can still fail if the record changes meanwhile.

The current batch, row outcomes and stable request IDs are stored in this browser, scoped to the workspace, account and dataset. **Import / resume** reopens it after navigation or reload. A request with an uncertain result pauses the batch and is retried with the same ID; successful rows are never resent with new IDs. Resolve any other pending workspace request first. **Stop after current row** lets the current request finish before stopping. Export the results report before clearing a completed batch. Clearing browser storage removes this recovery record; it is not a server-side backup or cross-device import queue.

To correct invalid or stale rows, download the results, clear the batch, and upload a corrected file containing only unsaved rows. Re-uploading a successful create row with a blank ID intentionally creates another record. Use the resulting record ID for later updates.

Exports use only data the current user can access, and never include Google subjects, tokens or session credentials. PM activity export reads all matching pages, capped at 20,000 events; narrow the filters if the cap is exceeded. KPI audit exports also cap at 20,000. Timestamps retain their ISO timezone offset for processing. CSV prefixes formula-like text with an apostrophe for spreadsheet safety. Use exported CSV for compatible round trips; XLSX files must not be uploaded into this candidate.

KPI retains its existing server-side preview, partial-success and recovery rules, using CSV input and CSV export/template only. Removing XLSX does not change KPI revision checks or approval behavior.
