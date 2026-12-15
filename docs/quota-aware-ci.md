# Public hosted verification and recovery

Effective 15 December 2026 for sornar/pm-workspace. Retain GitHub Free and use standard GitHub-hosted ubuntu-latest. [Standard public compute is free](https://docs.github.com/en/billing/concepts/product-billing/github-actions). Private compute history has no role in public capacity decisions. Reassess if visibility, plan or runner changes. No larger, paid or self-hosted runners. Retain fair use, [operational limits](https://docs.github.com/en/actions/reference/limits), a zero overage cap and a recovery reserve.

## Controls before dispatch

Confirm public visibility and repository ID 1421436081, default branch main, the reviewed workflow, read-only permissions and trusted receipt writer. Require approval for all external fork workflows. Never give PR jobs release credentials. Verify Secret Scanning, Push Protection, Dependabot, CodeQL, main protection, no Git-triggered Production link and no confidential source, history, logs or artifacts. Treat all candidate material as untrusted. Escalate credible exposures. Use only sanitized reports in Git.

Check live refs, runs, attempts, receipts, expiry and package digests for the exact commit and slot. Only a release push triggers packaging. Keep all mandatory checks and final SHA verification. No private key or trusted deployment operation in CI. A valid Stage and Promote require the existing signed evidence, protected Preview, trusted lease, compatible rollback and production preflights.

## Time and storage baseline

| Operation | Observed seconds by job | Rounded Linux minutes | Configured maximum |
| --- | --- | --- | --- |
| Primary [49078831988/1](https://github.com/sornar/pm-workspace/actions/runs/49078831988/attempts/1) | 1,177 + 185 | 20 + 4 | 35 + 30 |
| Fallback [49060129437/1](https://github.com/sornar/pm-workspace/actions/runs/49060129437/attempts/1) | 1,279 + 135 | 22 + 3 | 35 + 30 |
| Main 49096097452/1 | 1,158 | 20 | 35 |
| Fresh pair and main across these samples | | 69 | 165 |
| Recovery reserve | | 35 | 35 |

The samples are for timing. The pair can run on two standard runners. The main check follows separately. Retain space for at least 24 MB per slot plus 1 MB per Verify receipt, including recovery. Confirm recent actual package sizes before relying on this estimate. Keep three-day package and 14-day receipt retention. Compare both accrued GB-hours and conservative peak storage with the [included allowance](https://docs.github.com/en/billing/reference/product-usage-included). Check shared usage and pending growth. Keep the repository cache plus estimated growth inside 10 GB. Retain production evidence outside public artifacts.

## Avoid redundant work

**D • Hosted efficiency.** The existing workflow listens to pushes and PRs. Concurrency cancels superseded work per ref. Push and merge refs can differ. A paired push [49044777513](https://github.com/sornar/pm-workspace/actions/runs/49044777513) and PR [49044783001](https://github.com/sornar/pm-workspace/actions/runs/49044783001) reported the same head b0d55c0 and consumed 25 and 20 rounded minutes. The first-parent changes included code, tests and package metadata despite the docs branch name. Merge SHA and head are not interchangeable. Before review, consolidate local commits and avoid speculative pushes. Keep required PR and final SHA checks. An optional 25-minute push avoided in a comparable case would change that pair from 45 to 20 minutes. This is a scenario only. Current lab hosted actions before and after local changes were zero. No measured hosted time saving is claimed.

The primary Verify job spent 12 s on npm ci, 23 s on Chromium and OS dependencies, 29 s on the build, 343 s on PostgreSQL, 37 s on CSV repeats and 622 s on E2E. The last three total 1,002 of 1,177 s. Keep mandatory coverage. Profile deterministic waits, fixture reuse with isolation, and local flake fixes before adding parallelism or caching browsers. setup-node already caches npm downloads. The package job uses clean, separate Linux source exports, npm ci and target-specific builds (83 s Preview and 88 s Production). The production receipt binds the Preview artifact digest. Avoid accidental release-prefix branches and duplicate builds of accepted, unexpired slot artifacts. Do not substitute one target's build for the other. Preserve the current retention, slot triggers and cancellation policy. Any path filtering, dependency caching in packaging or changes to trusted definitions require approval, tests for required-check behavior and reconciled trust pins.

## Operating the planner

Run `node --test scripts/forecast-hosted-ci.test.mjs` and `node scripts/forecast-hosted-ci.mjs <observation.json>`. See the test fixture for input types. Use fresh evidence within 15 minutes. Review the independent plan, public visibility, repository identity, standard runner, active permissions and security controls. The number of free slots is the available capacity for these jobs subject to current operational limits and other account use. Record all five queue counters, with activeJobs equal to their sum. Reconcile in-flight work before launching anything. Use conservative sharedBytes and cacheGrowthBytes estimates with explicit margins. Leave unknowns null.

Supply additional standalone Verify and packaged run counts separately. Each packaged run includes one Verify. Count only mandatory work beyond primary, fallback and main. Require verified omissions for reused steps and explicit zero for no extra work. Track elapsed time, concurrency, storage and recovery independently. Exit 2 holds work and exit 0 requests live review. This utility always returns dispatch false. It cannot authorize a release.
