# Cron deployment host and migration check safety

Internal automation and Google Group reconciliation accept the canonical APP_URL host. On Vercel, they also accept the exact generated deployment hostname from the provider's VERCEL_URL, only when VERCEL=1. The hostname must be a single lowercase DNS label under vercel.app; protocols, ports, paths, wildcards, alternate domains and forwarded host headers do not grant access.

The alternate hostname applies only to GET/POST on /api/internal/automation/tick and /api/internal/provisioning/google-groups/sync. Both still require the configured CRON_SECRET and reject browser Origin/cross-site requests. Other application and SCIM routes retain canonical-host validation. No cron path, cadence, browser origin, secret or permission setting changes.

npm run db:migrate -- --check validates its database URL, opens a database-enforced read-only repeatable-read transaction, observes existing migration/pending state and validates the Sheets snapshot. Matching pending requests are reported and preserved; mismatched pending fingerprints fail. The command neither enters writer control nor completes pending requests, creates backups or writes application data. The read-only transaction is rolled back on success and failure. This observation does not lock out concurrent writers; a later actual migration revalidates through the existing writer path.

The normal migration retains its writer lock, pending-request recovery, source backup, data verification and commit behavior. It must be authorized independently before use against deployed data.

Regression coverage uses actual loopback HTTP requests and subprocess execution of the real migration CLI with fake I/O boundaries. No production endpoint, scheduler tick, database migration or Google Sheets write is used by these tests.
