# CD-04: enforced release verification

The verifier originated in local development from commit d7fa10e4525079da2c423d38b8d6de7f18d420c7. Candidate identity comes from the supplied manifest and independently observed Git objects, not from this document.

## Commands

Run from the reviewed verifier checkout:

```text
npm run release:verify -- <external-manifest.json> <clean-candidate-repo> --evidence <bundle.json>
```

`release:evidence` is the same enforced command. Exit 0 requires raw-Git provenance, trusted evidence assembly, and EVERY mandatory registry row to pass. Missing/empty/untrusted evidence, incomplete PM UAT, malformed inputs, dirty candidate, or an identity mismatch returns nonzero.

`--audit` is an explicit read-only diagnostic mode: exit 0 establishes provenance only. Its JSON says mode=audit and releaseReady remains false when release evidence is missing. It must never be used as a release approval command. Existing REL-01 provenance-only operators must opt into this diagnostic mode; default behavior intentionally changed.

The executable reads Git locally and, with a usable hosted policy and locator, reads GitHub and the approved artifact storage redirect. It does not deploy, approve, write Git, sign, enroll a key, call Vercel, modify a database or change a scheduler.

## Mandatory registry

The frozen `MANDATORY_RELEASE_EVIDENCE` in src/domain/release-acceptance.ts is the sole enforced set. An input bundle cannot remove checks.

| Gate | Required evidence |
| --- | --- |
| G1 | LOCAL/G1_SCOPE: attributable scope disposition, including deferral of NEW Annual 2026 Cost Saving only |
| G2 | LOCAL/G2_MANUAL_PREVIEW_CONFIRM: manual Preview + Confirm accepted; auto-create OFF |
| G3 | LOCAL/G3_UTF8_CSV: UTF-8 CSV and iframe regression; XLSX OFF |
| G4 | LOCAL: PROVENANCE, UNIT, KPI, LINT, TYPECHECK, BUILD, POSTGRES, CSV_REPEAT, E2E, DEPENDENCIES; HOSTED_CI/VERIFY; all seven PM UAT dimensions |
| G5 | PRODUCTION: ALIAS, LIVE_SOURCE, BUILD_ROOT, DB_COMPATIBILITY, ROLLBACK_SMOKE, EXACT_APPROVAL |

PROVENANCE is observed from raw Git blobs by the CLI. The lint/PM UAT policy functions retain their original semantics. The generic matrix rejects an empty mandatory set; it remains a reusable pure helper, while the CLI always supplies the full frozen registry.

The candidate argument may be the checkout root or a directory within it; the verifier resolves the actual Git root before enumerating the full tree and enforcing the trust-file boundary. It compares each tracked regular file's actual worktree bytes with its raw Git blob, requires an index matching the tree with ordinary `H` entries, and checks that HEAD, tree and index observations remain stable. Missing, changed, escaping or unsupported files, special index flags, symlinks, submodules and transformed checkout bytes fail closed. These are point-in-time checks on a trusted host, not protection against a hostile concurrent process.

## Trust boundary and receipt contract

The operator-controlled host environment must set `SMARTKPI_RELEASE_TRUST_FILE` to an absolute path to a separately provisioned trust policy. No trust root is accepted from the evidence bundle, candidate source or browser. The CLI resolves symlinks and rejects policy files inside the target candidate or verifier working directory. The protected host environment, trust-policy file and verifier executable are the trust boundary: whoever can replace them controls the verifier. Production provisioning/ACLs, actual accountable PM identity and real keys are deliberately NOT created by this package.

Policy shape (no real member/key is supplied in the source):

```json
{
  "schema": "smartkpi.release-trust.v1",
  "candidateSha": "<exact 40-character candidate SHA>",
  "accountablePmMemberId": "<one authoritative PM member>",
  "authorities": [{
    "keyId": "<pinned key ID>",
    "memberId": "<verified authority member>",
    "publicKeyPem": "<Ed25519 public SPKI PEM>",
    "checks": ["LOCAL/LINT"]
  }]
}
```

Each authority must use a distinct Ed25519 public key. The verifier compares normalized public-key material, so different PEM formatting or a different key ID cannot make the same key into another authority. Reusing a key for separate members or check grants is rejected as `TRUST_KEY_DUPLICATE`; assign the checks for one key in a single authority entry. Distinct keys may still be assigned to the same member for rotation.

Bundle: `{schema:"smartkpi.release-bundle.v1",receipts:[{keyId,payload,signature}]}`. Each payload is the exact UTF-8 JSON string signed with Ed25519; signature is canonical Base64 of its 64 signature bytes. Verify the original bytes before parsing claims. No canonicalization, caller-provided verified flag or embedded public key can replace verification.

Every signed payload has schema `smartkpi.release-receipt.v1`, candidateSha, issuedAt (valid calendar timestamp with timezone), evidenceReference, and one kind:

- `lint`: lint={errors,warnings,baselineWarnings,changedWarnings,releaseCriticalWarnings}. A trusted lint collector must independently establish the report, candidate, baseline and affected/release-critical scope BEFORE signing. A plain ESLint exit 0 is insufficient.
- `pm-uat`: uat={candidateSha,pmMemberId,signedAt,signedEvidenceReference,checks:[{dimension,result,evidenceReference}]}. The pinned key owner must equal the policy's accountable PM and the UAT member; every FULL_FUNCTIONAL/DESKTOP/MOBILE/TH/EN/REGRESSION/SECURITY result and reference must pass. Only then does the assembler supply signedEvidenceVerified=true to the existing PM UAT gate.
- `checks`: checks=[{stage,check,status,evidenceReference}], for registered PASS/FAIL observations only. The pinned authority must be explicitly granted each stage/check. This form cannot supply PROVENANCE, LINT, any PM_UAT row or HOSTED_CI. CD-03 requires a fresh in-process GitHub observation for HOSTED_CI.

A valid signature establishes the authorized issuer and payload integrity; it cannot make false underlying observations true. Only an independently trusted collector/verifier may be granted observation checks. In particular, arbitrary GitHub receipt JSON is NOT authoritative: CD-03 now verifies repository, event, actual checkout and PR head/merge SHA, exact latest run/attempt, reviewed workflow/writer digests, required successful steps and the host-bound artifact. The release CLI calls this collector directly via --hosted-ci <locator.json>; generic signatures and saved reports cannot supply HOSTED_CI/VERIFY. G5 needs its actual independently observed deployment/build-root/database/rollback evidence and exact approval. This package does not manufacture those facts or close actual hosted/Production acceptance.

Unknown keys/algorithms/checks, tampering, unauthorized scope, wrong candidate, duplicate rows/authority IDs, invalid/failed gates, malformed data or missing roots fail closed. Assembly is atomic; one bad receipt discards the bundle's rows. Output contains stable failure codes and SHA-256 receipt references, never signature bytes, public PEM, signed payloads or private source references.

## Verification and remaining release work

Tests generate ephemeral Ed25519 keys, temporary policy files and synthetic Git repositories; none is real PM acceptance or production evidence. CD-04 synthetic signed fixtures now remain blocked on HOSTED_CI until CD-03 observes a matching host run. Tests cover omissions, forged evidence and in-source trust rejection.

Real host trust provisioning, signer enrollment, hosted CI attestation (CD-03), PM-signed UAT and G5 production evidence remain external prerequisites. Production HOLD remains. No new candidate SHA is implied by local tests.

## CD-03 integration

See `hosted-ci-provenance.md` for the protected `hostedCi` policy, run locator, fresh API verification, v2 CI receipt and attempt-specific artifact contract. Local CD-03 tests never establish a real candidate's hosted pass.
