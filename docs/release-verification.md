# CD-04 and FRESH-01: enforced release verification

The verifier originated in local development from commit d7fa10e4525079da2c423d38b8d6de7f18d420c7. Candidate identity comes from the supplied manifest and independently observed Git objects, not from this document.

## Commands and current limitation

Run from the reviewed verifier checkout:

```text
npm run release:verify -- <external-manifest.json> <clean-candidate-repo> --evidence <bundle.json>
```

`release:evidence` is the same enforced command. Exit 0 requires raw-Git provenance, trusted evidence assembly, fresh Hosted CI, an authenticated current Production observer, and EVERY mandatory registry row to pass. Missing/empty/untrusted evidence, incomplete PM UAT, malformed inputs, dirty candidate, identity mismatch or unavailable observer returns nonzero.

**FRESH-01 supplies no actual Production provider, database, rollback or revocation adapter.** Its fixed collector returns `PRODUCTION_OBSERVER_UNAVAILABLE`; the enforced CLI therefore cannot establish release readiness in this local package. A pure synthetic snapshot validator checks shape and consistency but cannot mint verified rows. No command-line option, saved JSON, environment-provided module or caller-supplied `verified` flag can turn a mock observation into trusted G5 evidence. Provider integration and protected-host provisioning require separate authorization and verification.

`--audit` is an explicit read-only diagnostic mode: exit 0 establishes provenance only. Its JSON reports `mode=audit`; `releaseReady` remains false when release evidence is missing. It must never be used as a release approval or pre-deployment authorization command. FRESH-01 does not add a separate enforced G1–G4 pre-deployment gate.

The executable reads Git locally and, with a usable hosted policy and locator, reads GitHub and the approved artifact storage redirect. It does not deploy, approve, write Git, sign, enroll a key, call Vercel, modify a database or change a scheduler.

## Mandatory registry

The frozen `MANDATORY_RELEASE_EVIDENCE` in `src/domain/release-acceptance.ts` is the sole enforced set. An input bundle cannot remove checks.

| Gate | Required evidence |
| --- | --- |
| G1 | LOCAL/G1_SCOPE: attributable scope disposition, including deferral of NEW Annual 2026 Cost Saving only |
| G2 | LOCAL/G2_MANUAL_PREVIEW_CONFIRM: manual Preview + Confirm accepted; auto-create OFF |
| G3 | LOCAL/G3_UTF8_CSV: UTF-8 CSV and iframe regression; XLSX OFF |
| G4 | LOCAL: PROVENANCE, UNIT, KPI, LINT, TYPECHECK, BUILD, POSTGRES, CSV_REPEAT, E2E, DEPENDENCIES; HOSTED_CI/VERIFY; all seven PM UAT dimensions |
| G5 | PRODUCTION: ALIAS, LIVE_SOURCE, BUILD_ROOT, DB_COMPATIBILITY, ROLLBACK_SMOKE, EXACT_APPROVAL |

PROVENANCE is observed from raw Git blobs by the CLI. The lint/PM UAT policy functions retain their original semantics; freshness is enforced by the trusted assembler. The generic matrix rejects an empty mandatory set; it is a reusable pure helper, not a trust boundary, while the CLI supplies the full frozen registry.

The candidate argument may be the checkout root or a directory within it; the verifier resolves the actual Git root before enumerating the full tree and enforcing the trust-file boundary. It compares each tracked regular file's actual worktree bytes with its raw Git blob, requires an index matching the tree with ordinary `H` entries, and checks that HEAD, tree and index observations remain stable. Missing, changed, escaping or unsupported files, special index flags, symlinks, submodules and transformed checkout bytes fail closed. These are point-in-time checks on a trusted host, not protection against a hostile concurrent process.

## Trust boundary and freshness policy

The operator-controlled host environment must set `SMARTKPI_RELEASE_TRUST_FILE` to an absolute path to a separately provisioned trust policy. No trust root or freshness policy is accepted from the evidence bundle, candidate source or browser. The CLI resolves symlinks and rejects policy files inside the target candidate or verifier working directory. The protected host environment, its clock, trust-policy file and verifier executable are the trust boundary: whoever can replace them controls the verifier. Production provisioning/ACLs, clock assurance, actual accountable PM identity and real keys are not created here.

The outer policy retains `schema: smartkpi.release-trust.v1`, exact `candidateSha`, `accountablePmMemberId` and pinned `authorities`. Each authority has `keyId`, `memberId`, Ed25519 `publicKeyPem` and its granted `checks`. Authorities must use distinct public keys: normalized duplicate key material is rejected even with different IDs or formatting.

The outer policy must also have a `freshness` object with `schema: smartkpi.release-freshness-policy.v1` and all of these fields:

- `clockSkewSeconds` is a nonnegative safe integer; `uatMaxAgeSeconds`, `approvalMaxAgeSeconds` and `lintMaxAgeSeconds` are positive safe integers.
- `uatEnvironment` identifies the approved UAT environment independently of the Production target.
- `localCheckMaxAgeSeconds` has a positive safe integer for each of `G1_SCOPE`, `G2_MANUAL_PREVIEW_CONFIRM`, `G3_UTF8_CSV`, `UNIT`, `KPI`, `TYPECHECK`, `BUILD`, `POSTGRES`, `CSV_REPEAT`, `E2E` and `DEPENDENCIES`.
- `g5CheckMaxAgeSeconds` has a positive safe integer for each of `ALIAS`, `LIVE_SOURCE`, `BUILD_ROOT`, `DB_COMPATIBILITY` and `ROLLBACK_SMOKE`.
- `target` has nonempty exact `environment`, `projectId`, `alias`, `buildRoot` and `action`; `rollbackMethod` names the separately approved rollback-smoke method.

Every field and check is required; unknown or missing fields, invalid limits and empty target values fail closed. There are **no real default ages, skew, target or rollback method**. Values in tests are synthetic and do not establish an operational policy. The host owner must choose and protect realistic limits; an excessively permissive host policy weakens the protection.

## Signed receipt contract

The bundle remains `{schema:"smartkpi.release-bundle.v1",receipts:[{keyId,payload,signature}]}`. Each payload is the exact UTF-8 JSON string signed with Ed25519; signature is canonical Base64 of its 64 signature bytes. Verify original bytes before parsing. No caller-provided verified flag, embedded key or reserialization replaces signature verification.

Every enforced payload uses `schema: smartkpi.release-receipt.v2`, exact `candidateSha`, `issuedAt` and `evidenceReference`, plus one kind:

- `lint`: `observedAt` and `lint={errors,warnings,baselineWarnings,changedWarnings,releaseCriticalWarnings}`. A trusted collector must independently establish candidate, baseline and changed/critical scope before signing.
- `pm-uat`: `uat={candidateSha,pmMemberId,environment,signedAt,signedEvidenceReference,checks:[{dimension,result,evidenceReference}]}`. The pinned signer must be the accountable PM; environment must match `uatEnvironment`; every FULL_FUNCTIONAL/DESKTOP/MOBILE/TH/EN/REGRESSION/SECURITY dimension must pass.
- `approval`: `approval={candidateSha,approverMemberId,target,signedAt,status:"APPROVED"}`. The signer must have `PRODUCTION/EXACT_APPROVAL`, the member and all target fields must match, and the sign-off must be current. Successful cryptographic validation produces only a pending-revocation approval, not a verified G5 row. A real revocation/status observer is not supplied.
- `checks`: `checks=[{stage:"LOCAL",check,status,observedAt,evidenceReference}]` for registered local PASS/FAIL observations and the signer's grants. This form cannot supply PROVENANCE, LINT, PM_UAT, HOSTED_CI or any PRODUCTION row.

Legacy v1 payloads or a policy without freshness cannot pass enforced assembly. The observation/sign-off timestamp is checked separately from `issuedAt`, at verification start and again at the end. An age exactly at its configured maximum is valid; older evidence fails. Future timestamps beyond the configured skew, issuance before observation beyond skew, malformed dates and a backward host clock fail. Reissuing a receipt with an old signed observation does not refresh that observation. A trusted but dishonest collector can still misstate the observation time; a valid signature alone cannot prove an underlying fact. The optional clock window on the library function is for trusted callers and tests; the enforced CLI chooses the host clock and never accepts a caller-provided clock from a bundle or option.

One invalid or failed receipt rejects the bundle atomically, including any pending approval. Output contains stable failure codes and SHA-256 receipt references, never signature bytes, public PEM, signed payloads or private source references.

## Release sequence and remaining work

Pre-action approval and G1–G4 evidence must be assessed under an independently authorized release process. G5 checks that describe a live alias, deployed source or build root cannot be asserted for a candidate not yet deployed. After an authorized action, the protected verifier must obtain current, consistent project/target/deployment observations and assess DB compatibility, rollback smoke and exact approval under the approved policy. A previous deployment existing or a local rehearsal alone does not automatically satisfy rollback smoke.

A point-in-time observation cannot prevent changes immediately after verification; revalidation near the action and a separately designed race-handling process are required. Real host trust provisioning, signer enrollment, current clock assurance, revocation, provider/DB/rollback observers, hosted CI, PM-signed UAT and G5 evidence remain external prerequisites. Production HOLD remains.

See `hosted-ci-provenance.md` for CD-03's protected `hostedCi` policy, run locator, fresh API verification and attempt-specific artifact contract. Generic signatures and saved reports cannot supply HOSTED_CI/VERIFY. Synthetic local tests are not Hosted CI, PM acceptance or Production evidence.

## ROLL-01 synthetic weighted-rollout contract

`server/rolling-release-contract.ts` exports `evaluateSyntheticRolloutContract(policy, snapshot, startMs, endMs)`. It checks consistency of synthetic data and returns only `{contractValid, reasons}`. A true result authenticates nothing, creates no verified evidence row and does not mean `releaseReady`. This module is not connected to the enforced CLI, mandatory registry or Production collector. The collector still returns `PRODUCTION_OBSERVER_UNAVAILABLE`.

The synthetic policy uses `schema: smartkpi.rollout-contract-policy.v1` and supplies every field explicitly:

- `scope` pins team, project, environment, alias and action; distinct base/canary deployment IDs, each source SHA and build root; rollout ID, fixed stage index, target and allowed current percentage in integer basis points; and an exact synthetic substate. One basis point is 0.01 percentage point. The substate is an opaque policy value, not a claim about provider semantics.
- `clockSkewSeconds`, `observationMaxAgeSeconds`, `maxRolloutAgeSeconds`, `maxVerificationSeconds` and a positive `checkMaxAgeSeconds` for every synthetic check set the test limits. No operational ages, percentages, thresholds, targets or authorities are supplied.
- `metricPolicy` names the synthetic `request-error-rate` metric and specifies minimum samples and maximum error rate for each deployment, minimum/maximum window duration, and maximum age. Error rate uses integer count cross-multiplication rather than rounded floating-point percentages.

The snapshot contains `initial` and `final` observations, all required `checks` once each, and exactly one base and one canary metric. Every observation, check and metric carries the same scope and context: current basis points, rollout start and stage start. Initial/final state must be ACTIVE with no linear shift; identity, current percentage and stage context must not change during the verification window. Check statuses and references are only synthetic claims, including `LOCAL_GATES`, `LINT`, `HOSTED_CI`, `PM_UAT`, `EXACT_APPROVAL` and `APPROVAL_REVOCATION`; none replaces the real mandatory registry, signed evidence or revocation observer.

Metric windows must start no earlier than the synthetic stage start, satisfy the supplied duration and freshness limits, and end within the observation/verification clock-skew bounds. The stage percentage is provider-style configured/observed routing input, not a measurement or hard cap of actual requests. Unknown fields, duplicate/missing checks or metric roles, mismatched bindings, invalid timestamps, stale evidence, unsupported linear shift and unsafe counts fail the pure contract. A timestamp inside the verification window can be later than its start; age is checked at the end, and evidence already available at the start is checked there as well.

Real weighted-rollout release acceptance still requires an explicitly authorized protected observer, authority for both builds and source roots, cross-version and DB compatibility, telemetry, rollback, exact approval and revocation, plus a versioned output/consumer migration. The real thresholds and permissions must be established separately. A caller must not turn this synthetic result, its booleans or its references into trusted G5 rows.
