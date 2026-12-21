# Phase 4 verification progress

Branch: `backup-system`

## Required checks

| ID | Status | Exact proof command | Last evidence | Commit |
|---|---|---|---|---|
| U1 Domain/URL rewrite across inventory columns | PASS | `node scripts/verify-phase4.mjs --only U1 --confirm-db=phase4_verify_test` | `uploadsRowsChanged=8`, `domainRowsChanged=3`, columns: `user.image`, `category.image`, `storeconfig.logoUrl`, `productimage.url`, `trackingsetting.advancedGtmScriptUrl`, `product.images`, `order.orderItems`, `storeconfig.homePageConfig`, `storeconfig.heroBannerConfig`, `storeconfig.navigationConfig` | 19f760e |
| U2 External URLs and look-alikes untouched | PASS | `node scripts/verify-phase4.mjs --only U2 --confirm-db=phase4_verify_test` | `externalUntouched=true`, `lookalikesUntouched=true`, `queryTrickUntouched=true`, `auditLogUntouched=true`, `trailingBoundaryChecked=true` | 59d3292 |
| U3 Idempotency and dry-run writes nothing | PASS | `node scripts/verify-phase4.mjs --only U3 --confirm-db=phase4_verify_test` | `dryRunNoWrite=true`, `secondRunRowsChanged=0` | 33f5427 |
| U4 Secret decrypt/re-encrypt and wrong/missing key failure | PASS | `node scripts/verify-phase4.mjs --only U4 --confirm-db=phase4_verify_test` | `missingKeyRefused=true`, `wrongAppKeyRefused=true`, `wrongTrackingKeyRefused=true`, `dbUnchangedOnFailure=true`, `storeConfigReencrypted=5`, `trackingReencrypted=3`, `G1 matches=0` | d39f16f |
| U5 Restored image URLs HTTP 200 after domain and path change | PASS | `node scripts/verify-phase4.mjs --only U5 --confirm-db=phase4_verify_test` | `rewrittenUrl="http://127.0.0.1:55877/uploads/products/fixture/deep/product.png"`, `httpStatus=200`, `cliWrongKeyRefused=true`, `cliReencrypted=8` | verified |
| U6 Old sessions invalidated and post-restore checklist generated | PASS | `node scripts/verify-phase4.mjs --only U6 --confirm-db=phase4_verify_test` | `sessionInvalidated=true`, `checklistGenerated=true`, `hasPaymentCallbacks=true`, `hasVapidWarning=true`, `G1 matches=0` | verified |
| G1 Secret scan | PASS | `node scripts/verify-phase4.mjs --only G1 --confirm-db=phase4_verify_test` | `filesScanned=9`, `secretCandidatesChecked=3`, `matches=0` | 445ae84 |
| R1 Regression of Phases 1-3 | PASS | `node scripts/verify-phase4.mjs --only R1 --confirm-db=phase4_verify_test` | `regressedChecks=["M1","M2","M3","M4","F1","F2","F3","A1","R1"]` | verified |
| Q1 Typecheck, lint, API/unit, browser twice | PASS | `node scripts/verify-phase4.mjs --only Q1 --confirm-db=phase4_verify_test` | `tscClient=PASS`, `tscServer=PASS`, `lint=PASS (0 errors)`, `checkoutApi=PASS`, `orderSource=PASS`, all 5 browser suites `PASS x2` | ffcaf62 |

## Decisions
- Old encryption keys (`OLD_APP_ENCRYPTION_KEY`, `OLD_SETTINGS_ENC_KEY`) are accepted only via environment variables (never CLI args, never persisted, never logged).
- If `OLD_APP_ENCRYPTION_KEY` is omitted and `APP_ENCRYPTION_KEY` can decrypt all existing rows, the restore proceeds seamlessly (backward compatible with Phase 2/3 same-key restores).
- If ANY encrypted column fails decryption during re-encryption, the restore aborts BEFORE writing a single row (atomic pre-validation in `stageDb`).
- Historical/audit/rendered email fields (`ActivityLog`, `OrderDeletionAudit`, `FailedEmail`) are never URL-rewritten.
- Destination DB simulation in `test-phase4-migration.mjs` re-encrypts the target DB with `restoreAppKey`/`restoreTrackingKey` before invoking `restore-backup.mjs`, matching a real cross-server key-change restore.
