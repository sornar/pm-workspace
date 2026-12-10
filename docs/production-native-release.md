# Production PostgreSQL release operations

These commands run on the trusted release host for SmartKPI releases that already have an open native database generation. Start with an active assignment window and the two verified, unaliased Production deployments from the [release host procedure](production-release-host.md). Run the exact G1–G6 preflight for the same pair. Initial activation from the legacy compatibility generation has its own database and external effect reconciliation procedure.

Keep `SMARTKPI_PRODUCTION_HOST_FILE` and the permits outside the checkout. Supply `SMARTKPI_PRODUCTION_OPERATOR_DATABASE_URL` from approved host custody. The authenticated login is `postgres` on the configured Supabase project, through its direct connection or its session pooler on port 5432 with verified TLS. The database transaction switches to `pm_cutover_owner` and calls the installed native cutover functions. Use the existing CA configuration for the project. Provisioning the six incoming startup logins and supplying the runtime connection strings to staging are separate authorized operations.

## Follow the database and routing phases

| Step | Required state | Signed PostgreSQL operation and result |
| --- | --- | --- |
| Fence the incumbent | Its immutable deployment serves Production and owns the open native `baseEpoch`. Both staged writer cohorts have passed runtime binding. | `native-close-primary` uses `fenceEpoch = baseEpoch`. It checks all pending effects and holds, registers both verified cohorts if both are absent, and commits the cutoff. |
| Route the primary | The database is closed at `baseEpoch`. | Pass the returned witness file and SHA-256 to the release host's `promote` permit. Wait for actual `ROUTE_VERIFIED` under the same lease and closed epoch. |
| Open the primary | The route journal and live canonical readback agree on the immutable primary. | `native-reopen-primary` uses `fenceEpoch = baseEpoch`. It opens the primary cohort at `baseEpoch + 1`. Supply the opened witness to the host's live verification. |
| Fence for rollback after primary activation | The primary owns the open `baseEpoch + 1`. | `native-close-fallback` uses `fenceEpoch = baseEpoch + 1`. It checks drain and verifies the eligible incoming fallback cohort. |
| Verify the existing fence for rollback before primary activation | The database remains closed at `baseEpoch`. The canonical alias serves the incumbent or the staged primary. | `native-close-fallback` uses `fenceEpoch = baseEpoch` and signs `existingFence` with the actual exact canonical deployment and the previously verified cutoff. It reads the database and produces a fresh rollback witness from the existing cutoff. |
| Route and open the fallback | Rollback's closed witness is verified. | Use the host `rollback` permit and wait for exact `ROUTE_VERIFIED`. Use `native-reopen-fallback` with the same closed `fenceEpoch` before running live rollback verification. |

The permit envelope is the same Ed25519 envelope used by the release host. Its authorized `operation` must be one of the four native operations. The signed `smartkpi.production-native-permit.v1` payload includes the release ID, provider, exact release pair, lease, verification references and `operatorLogin`. It also includes `baseEpoch`, `fenceEpoch`, `writerValidThrough`, `predecessor` and `staged.primary` and `staged.fallback`. Each cohort includes its immutable `deployment`, `candidate`, and three writers. Each writer includes `store`, `login`, its exact PostgreSQL `oid` as a decimal string, and the observed runtime `identitySha256`. The identity fingerprint is SHA-256 of the UTF-8 JSON array `[store, "postgres", login]`. The existing-fence rollback also includes `existingFence.canonical` with the candidate and deployment and `existingFence.cutoff` with `epoch`, `highWater` and `closedAt`.

## Run and recover

```powershell
node --experimental-strip-types scripts/operate-production-native.ts apply C:/approved-release/native-permit.json
node --experimental-strip-types scripts/operate-production-native.ts reconcile C:/approved-release/native-permit.json
```

`VERIFIED` includes the observed phase, epoch, cutoff, immutable witness path and digest. `BLOCKED` occurs before the command dispatches a transition. A concurrent lock or an unresolved admission, external dispatch or inherited hold blocks a transition. Resolve uncertain effects with separate operational evidence before rechecking.

`OUTCOME_UNCONFIRMED` leaves the original intent on disk. Use `reconcile` with the same signed permit to read the database, even when its lease has expired. An exact unchanged state produces `NOT_APPLIED`. If the lease and preflight are still current, `retry` with that same permit can attempt the action once after fresh serialized readback confirms it did not apply. It preserves the earlier intent. A changed fence, registry, route or ambiguous result requires the trusted operator’s reconciliation before further writes. The shared host lock recovery procedure applies if the process dies while holding the host lock.
