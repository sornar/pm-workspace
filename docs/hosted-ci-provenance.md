# CD-03 — Hosted CI provenance

Local verifier implementation. A local test, a signed generic HOSTED_CI claim or a saved report is never a real hosted pass. R0 and CD-04 source/evidence remain separate immutable baselines.

## Use

From the reviewed verifier source:

```text
npm run release:hosted-ci -- <hosted-policy.json> <candidate-sha> <run-id> <attempt> [pr-number]
npm run release:verify -- <manifest.json> <candidate-repo> --evidence <signed-bundle.json> --hosted-ci <locator.json>
```

The first command observes one exact run and returns nonzero on failure. The release CLI (schema smartkpi.release-verification.v4) uses the collector directly and adds its live in-process result to the mandatory matrix. Use `--preflight` before promotion and the default enforcement mode to verify the completed release. `--audit` checks provenance for diagnostics.

The protected `SMARTKPI_RELEASE_TRUST_FILE` from CD-04 contains an additional `hostedCi` object. For standalone observation, pass that hosted-policy object as its own file:

```json
{
  "schema": "smartkpi.hosted-ci-policy.v1",
  "repository": "sornar/pm-workspace",
  "repositoryId": "<positive numeric ID observed on GitHub>",
  "workflowId": "<positive numeric ID of the reviewed workflow>",
  "workflowSha256": "<64 lowercase hex SHA-256 of reviewed verify.yml bytes>",
  "receiptWriterSha256": "<64 lowercase hex SHA-256 of reviewed receipt writer bytes>"
}
```

Replace placeholders with actual numbers/digests before use. No real repository/workflow ID, trust root, key or approver is invented/provisioned by this package. These pins are operator-approved expectations, not candidate-controlled authority. The host-owned policy must pin the reviewed workflow with default event checkout and the reviewed v2 writer; changing the policy/executable/host process is a trusted administrative action.

Locator file: `{"runId":123,"runAttempt":2}`; add `"pullRequestNumber":42` for a PR run. These values locate evidence; they cannot assert PASS or change mandatory checks. Numeric values must be positive safe integers. Exact request run/attempt remain fixed throughout collection; no fallback to latest branch run, older successful attempt or another repository.

`GITHUB_TOKEN` is optional for public reads and required where GitHub requires authentication, including private artifacts. Use least-privilege read access to repository contents, Actions and PR metadata. It is read only from the host process; no token, key or credential is written to source or reports.

## What is independently verified

- Repository numeric ID/full name, exact candidate commit, expected workflow ID/path and reviewed workflow/writer SHA-256 retrieved at the candidate ref.
- The selected run is completed/successful and still at the exact requested attempt. Read both the latest-run and attempt endpoints; read the latest run again after all checks.
- Every jobs/artifacts page is consumed with bounded totals and unique identities. Each job belongs to the run/head SHA. One unique verify job and every required named step UNIT/KPI/LINT/TYPECHECK/BUILD/POSTGRES/CSV_REPEAT/E2E must be completed/successful. Job success or ciPassed alone cannot override a missing/skipped/failed step.
- One non-expired artifact named ci-release-evidence-attempt-N, with matching workflow-run/repository/head identity and required SHA-256 digest. Download bytes must match that digest.
- A bounded ZIP contains exactly release-evidence.ci.json; local/central directory, sizes, CRC, descriptor and UTF-8/JSON constraints are validated without filesystem extraction. Extra entries, arbitrary names, malformed/oversized input and unsupported layouts fail closed.
- v2 receipt schema/field allowlist, exact repository/candidate/run/attempt/event/PR identity, all eight PASS outcomes, and explicit no PM/Production approval claims.

## PR head versus merge

With default actions/checkout for pull_request, GITHUB_SHA is the merge-branch commit. This implementation certifies that exact tested merge candidate, not a different head-only SHA. It links current PR head/base/merge metadata, the run PR association, two ordered candidate parents (base then head), and the downloaded receipt's actual checked-out merge SHA. The API run/job head_sha metadata must link to the same PR snapshot; the run metadata may identify its head or its merge and must be consistent across the attempt/jobs.

PR metadata is read again to reject head/base/merge movement during collection. Missing associations, unavailable merge SHA, head-only candidates and ambiguous/historical PR snapshots remain unverified; use a new exact push run or fully matched current PR merge run. No inference from branch name or a loosely related successful run is accepted.

## CI receipt version 2

The workflow keeps its existing commands/security permissions/JSON-only upload but adds stable Verify CHECK labels and an attempt-specific artifact name. The writer checks actual Git HEAD equals GITHUB_SHA and tracked source is unchanged, then records repository ID, run attempt and PR head/base/merge context. It never treats local generation as host attestation, exports arbitrary environment variables, signs PM UAT or approves Production. Unsupported/missing metadata fails closed. An artifact from the old v1 writer is not accepted as v2.

Only collectHostedCi can create the private runtime capability consumed by getHostedCiEvidence. The host verifies lint, automated acceptance, Production and resource evidence through the [release verification contract](release-verification.md).

## Transport and operational limits

Only GET to fixed https://api.github.com, manual redirect handling, no-cache requests, 15-second request deadlines, 1 MiB response/archive bounds and at most 1000 rows/10 pages per collection. API redirects are rejected. An artifact redirect may use HTTPS GitHub Actions/Azure blob storage; credentials are never forwarded, and further redirects are rejected. Unsupported host/CDN/encoding/permissions/rate-limit responses remain unverified with sanitized codes.

The collector assumes the reviewed verifier, protected host policy, GitHub API/TLS and approved CI execution environment are trusted. It is an observation at a point in time, not a transaction locking GitHub against later reruns. Reverify before an actual authorized release. It cannot attest an unpublished candidate or manufacture a run.

## Validation and remaining gates

Tests use synthetic API/archive responses and temporary Git fixtures. Real GitHub authentication/transport and a real passing candidate run are separate acceptance evidence. On 23 October 2026 the connected GitHub API returned 422 for R0 d7fa10e4; this does not establish any hosted PASS.

Record current security, automated acceptance, resource usage and deployment evidence for the candidate using [release verification](release-verification.md).

## Primary references

- [GitHub workflow runs and attempts](https://docs.github.com/en/rest/actions/workflow-runs?apiVersion=2022-11-28)
- [GitHub workflow jobs and attempt pagination](https://docs.github.com/en/rest/actions/workflow-jobs?apiVersion=2022-11-28)
- [GitHub artifact metadata/digest/download](https://docs.github.com/en/rest/actions/artifacts?apiVersion=2022-11-28)
- [PR merge-branch checkout semantics](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)
