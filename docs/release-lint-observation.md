# Independent lint observation: local development

This command produces an **unsigned diagnostic**, not a release receipt. The local CLI always returns `UNVERIFIED`, `evidence: null`, and a nonzero exit because it does not establish a protected host or repository ownership. It does not sign, modify trust policy, approve PM UAT, write Git, contact GitHub, deploy, or access a database.

## Invocation

From the reviewed collector source, using absolute paths:

```text
node --experimental-strip-types scripts/observe-release-lint.ts --policy <external-policy.json> --baseline <baseline-checkout> --candidate <candidate-checkout>
```

The policy file must resolve outside the collector source and both target checkouts. The collector checkout must not overlap either target. The host configuration is the reviewed `eslint.config.mjs` in the collector source; the command never loads the target checkout's config or plugins. Both target commits must contain the policy-pinned `eslint.config.mjs` and `package-lock.json` bytes. The collector config and lockfile must match the same fingerprints.

Policy v1 retains the original single-config behavior. Policy v2 adds a separate host-owned browser JavaScript profile; it does not change the project's ordinary ESLint configuration.
Both discovery and lint workers set the host-controlled ESLint option `allowInlineConfig: false`. Standard source directives such as `eslint-disable`, `eslint-disable-next-line`, inline rule overrides and `global` declarations therefore cannot suppress a configured rule or add a permitted global. Rules and globals must come from the reviewed host configuration. This can expose diagnostics previously hidden by source directives; it does not change the project's ordinary ESLint configuration.

The option controls standard ESLint inline configuration, not arbitrary comments interpreted independently by plugins or parsers. A protected host must review its complete config, plugins and dependencies separately; this option alone does not establish host identity, full source coverage or trusted evidence.

Policy shape (values below are placeholders, not production policy):

```json
{
  "schema": "smartkpi.lint-observation-policy.v1",
  "repository": {"name": "owner/repository", "id": 1},
  "candidateSha": "<40 lowercase hex characters>",
  "baselineSha": "<40 lowercase hex characters>",
  "criticalPaths": ["scripts/verify-release-evidence.ts"],
  "lintPaths": ["scripts/verify-release-evidence.ts"],
  "nonCodeDispositions": [],
  "configSha256": "<64 lowercase hex characters>",
  "lockfileSha256": "<64 lowercase hex characters>",
  "toolchainSha256": "<64 lowercase hex characters>"
}
```

For policy v2, use the same fields as v1, change the schema to `smartkpi.lint-observation-policy.v2`, and add both required lowercase SHA-256 fields:

```json
{
  "browserProfileSourceSha256": "<64 lowercase hex characters>",
  "browserProfileSha256": "<64 lowercase hex characters>"
}
```

The first pin covers the host profile file's bytes. The second covers canonical JSON of the selected paths, language options, globals, rules, engine options and Node, ESLint, espree, @eslint/js and globals version strings. Object keys are sorted recursively; array order is preserved and non-JSON values are rejected. The profile uses host dependencies and enables recommended JavaScript rules for exactly these classic browser scripts:

- `integrations/smartkpi/permissions.js`
- `integrations/smartkpi/pm-auth.js`
- `integrations/smartkpi/pm-operations.js`
- `integrations/smartkpi/script.js`
- `integrations/smartkpi/pm-bridge.js`

Approved globals are scoped to their applicable paths; neither `SmartKpiAdmin` nor `module` is added to suppress a finding. Policy v2 requires an adapter that verifies and reports both profile pins. The local adapter checks them before and after each worker, and the worker checks the profile it loads before and after its analysis. A missing or mismatched identity fails closed. The target checkout's config, plugins and code are not loaded as lint configuration.
`lintPaths` is the explicit reviewed union of paths for both commits, not a checkout glob. The collector independently derives configured paths from each verified Git tree using its own ESLint config: a tracked path is configured only when it is not ignored and has at least one active rule. It compares the union with `lintPaths` before computing totals. A missing or extra declared path, malformed discovery result or discovery failure leaves `lint` and unknown diagnostic counts null and returns `UNVERIFIED`. Each declared path must occur in at least one tracked tree; the analyzer must return one unique result for each applicable path.

`criticalPaths` must be nonempty and each must exist in the candidate. A changed or critical path absent from analyzer coverage leaves the result incomplete. For an explicitly reviewed Markdown or CSS path only, `nonCodeDispositions` may contain `{path, reason, evidenceReference}`; executable files cannot be silently classified as non-code. An ignored or unconfigured analyzer path is not counted as zero warnings. Discovery only proves completeness under the selected config; it does not prove that the config covers all executable source. Policy v1 does not add iframe JavaScript coverage. Policy v2 discovers the configured union of the original host config and the browser profile for each Git tree, then routes each applicable file to exactly one analyzer. A path claimed by both configs in one tree is rejected; the same path present in both baseline and candidate trees is normal. Missing, extra, duplicate, ambiguous or malformed inventory or analyzer results fail closed rather than being counted twice or as zero.

The five-file profile is not a claim of coverage for all JavaScript, HTML, or other executable sources. In the local fixture used during design, the profile exposed 26 errors in script.js and two in permissions.js; these are lint findings, not proof that every finding is a runtime defect, and are not waived. The host policy owner must independently establish the approved full lint inventory and critical paths; a caller-provided policy is not proof of either. The tool reports deleted paths as changed; a deleted critical path or an uncovered deleted path remains unverified. A baseline must be an ancestor of the candidate.

## Output and limits

When observations can be computed, JSON includes candidate/base SHA, tree and source SHA-256 fingerprints, file and analyzer inventories, changed paths, missing coverage and diagnostic counts. `policyFileSha256` is the hash of the policy file bytes; `policySha256` hashes the normalized policy object serialized by this implementation. `claimedToolchainSha256` is a policy claim, not proof that the installed toolchain matches it. Missing counts are `null`, including repository totals when a required target path lacks coverage; `evidence` is always `null`. Stable reason codes avoid echoing source contents, policy contents, environment variables or keys.

The collector compares Git tree entries, ordinary index flags and actual regular-file bytes with raw blobs before and after lint. It rejects symlinks, submodules, escaping/case-colliding or unsupported paths, and uses fixed read-only Git arguments with replace objects and fsmonitor disabled. Discovery and lint run in terminable workers with a 120-second deadline, a 768 MiB old-generation limit and a 4 MiB result limit; the collector config and lockfile hashes are checked before and after each worker; v2 also verifies both browser profile pins in the parent and worker. Input policy is limited to 64 KiB, Git output and file reads are bounded, and output is capped at 1 MiB. These are point-in-time checks; an adversarial concurrent process can still change and restore files between checks.

Both target commits still need the policy-pinned primary config and lockfile, so a baseline with different bytes is not made compatible by v2. The local db9c3cc checkout used for smoke checks is a fixture, not an approved release baseline. Version strings and the profile fingerprint do not attest every installed dependency byte or protect against concurrent changes restored between checks.
The CLI removes nonessential environment variables before loading the collector. A protected host must also sanitize the environment **before Node starts**, independently verify the collector, config and complete dependency tree/image, restrict filesystem/network access, and establish repository identity through separately controlled acquisition or verification. Git SHA and a checkout's remote URL do not prove repository ownership. This local package does not implement that host preflight or a signer; a future authorized package must provide them before any signed lint receipt can be issued.
