# Phase 4 verification progress

Branch: `backup-system`

## Required checks

| ID | Status | Exact proof command | Last evidence | Commit |
|---|---|---|---|---|
| U1 Domain/URL rewrite across inventory columns | FAIL | `node scripts/verify-phase4.mjs --only U1 --confirm-db=phase4_verify_test` | node:internal/modules/run_main:107      triggerUncaughtException(      ^    Error: Unknown column 'id' in 'field list'      at rewriteDatabaseUrls (file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/lib/url-rewriter.mjs:219:39)      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)      at async file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/test-phase4-migration.mjs:190:20 {    code: 'ER_BAD_FIELD_ERROR | 689e521 |
| U2 External URLs and look-alikes untouched | FAIL | `node scripts/verify-phase4.mjs --only U2 --confirm-db=phase4_verify_test` | node:internal/modules/run_main:107      triggerUncaughtException(      ^    Error: Unknown column 'id' in 'field list'      at rewriteDatabaseUrls (file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/lib/url-rewriter.mjs:219:39)      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)      at async file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/test-phase4-migration.mjs:190:20 {    code: 'ER_BAD_FIELD_ERROR | 9a9c0f1 |
| U3 Idempotency and dry-run writes nothing | FAIL | `node scripts/verify-phase4.mjs --only U3 --confirm-db=phase4_verify_test` | node:internal/modules/run_main:107      triggerUncaughtException(      ^    Error: Unknown column 'id' in 'field list'      at rewriteDatabaseUrls (file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/lib/url-rewriter.mjs:219:39)      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)      at async file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/test-phase4-migration.mjs:190:20 {    code: 'ER_BAD_FIELD_ERROR | 3e92a4f |
| U4 Secret decrypt/re-encrypt and wrong/missing key failure | PASS | `node scripts/verify-phase4.mjs --only U4 --confirm-db=phase4_verify_test` | {"status":"PASS","check":"U4","database":"phase4_verify_test","U4":{"missingKeyRefused":true,"wrongAppKeyRefused":true,"wrongTrackingKeyRefused":true,"dbUnchangedOnFailure":true,"storeConfigReencrypted":5,"trackingReencrypted":3},"G1":{"secretCandidatesChecked":15,"matches":0}} | c08f0f7 |
| U5 Restored image URLs HTTP 200 after domain and path change | FAIL | `node scripts/verify-phase4.mjs --only U5 --confirm-db=phase4_verify_test` |    "path": "products/audit-must-stay-untouched.png",        "reason": "database media reference has no readable local file"      },      {        "rootId": "root-001",        "path": "products/cats/c1.png",        "reason": "database media reference has no readable local file"      },      {        "rootId": "root-001",        "path": "products/products/fixture/deep/product.png",        "reason": "database media reference has no readable local file"      },      {        "rootId": "root-001",    | b353057 |
| U6 Old sessions invalidated and post-restore checklist generated | TODO | `node scripts/verify-phase4.mjs --only U6 --confirm-db=phase4_verify_test` | Not yet run | pending |
| G1 Secret scan | TODO | `node scripts/verify-phase4.mjs --only G1 --confirm-db=phase4_verify_test` | Not yet run | pending |
| R1 Regression of Phases 1-3 | TODO | `node scripts/verify-phase4.mjs --only R1 --confirm-db=phase4_verify_test` | Not yet run | pending |
| Q1 Typecheck, lint, API/unit, browser twice | TODO | `node scripts/verify-phase4.mjs --only Q1 --confirm-db=phase4_verify_test` | Not yet run | pending |

## Decisions
- Old encryption keys (`OLD_APP_ENCRYPTION_KEY`, `OLD_SETTINGS_ENC_KEY`) are accepted only via environment variables (never CLI args, never persisted, never logged).
- If `OLD_APP_ENCRYPTION_KEY` is omitted and `APP_ENCRYPTION_KEY` can decrypt all existing rows, the restore proceeds seamlessly (backward compatible with Phase 2/3 same-key restores).
- If ANY encrypted column fails decryption during re-encryption, the restore aborts BEFORE writing a single row (atomic pre-validation in `stageDb`).
- Historical/audit/rendered email fields (`ActivityLog`, `OrderDeletionAudit`, `FailedEmail`) are never URL-rewritten.
