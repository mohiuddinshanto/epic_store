# Phase 6 verification progress

Branch: `backup-system`

Phase 6 closes with a 100k local end-to-end restore drill, the Local/S3 emulator matrix, both production build commands, a branch and dependency review, and a fresh full run of `verify:all`.

| ID | Check | Status | Evidence | Commit |
|---|---|---|---|---|
| E1 | 100,000-order Local backup and restore drill, three consecutive runs | PASS | {"runs":[{"targetDb":"phase6_verify_test","tablesMatched":33,"totalMatchedRows":1598662,"orders":100000,"archiveBytes":29162402,"backupMs":40735,"backupPeakRssMiB":92.2,"restoreMs":146173,"restorePeakRssMiB":103.8,"dashboard":200,"ordersList":200,"orderSearch":200},{"targetDb":"phase6_verify_test","tablesMatched":33,"totalMatchedRows":1598662,"orders":100000,"archiveBytes":29162402,"backupMs":38925,"backupPeakRssMiB":90.9,"restoreMs":145507,"restorePeakRssMiB":102.8,"dashboard":200,"ordersList":200,"orderSearch":200},{"targetDb":"phase6_verify_test","tablesMatched":33,"totalMatchedRows":159866 | 0e30198 |
| E2 | Local/S3 emulator migration matrix M1-M4 | PASS | {"migrationMatrix":"PASS","s3Mode":"in-process test emulator","evidence":"M1-M4 SHA-256, row counts, restored settings and app checks in Phase 3 runner"} | 9db85a9 |
| B1 | API and Next production builds | FAIL | "Error: spawn EINVAL\n    at ChildProcess.spawn (node:internal/child_process:441:11)\n    at spawn (node:child_process:796:9)\n    at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/verify-phase6.mjs:31:19\n    at new Promise (<anonymous>)\n    at run (file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/verify-phase6.mjs:30:10)\n    at execute (file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/verify-phase6.mjs:72:23)\n    at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scri | eea6d09 |
| A1 | Branch diff and npm audit review | TODO | pending | pending |
| V1 | Full Phases 1-5 `verify:all` run | TODO | pending | pending |

Allowed external scenarios that may remain unverified: real S3 credentials/provider, MySQL 8, ZIP64 archives or entries above 4 GB. The Local-to-S3 and S3-to-Local migration matrix uses the in-process emulator, not a real provider.

## Initial evidence

- The first 100k drill attempt stopped before restore because `store_db_bench` lacked the additive Phase 5 `BackupJob` migration. `scripts/guarded-prisma-migrate-deploy.mjs --confirm-db=store_db_bench` applied it; this changed only the disposable benchmark DB.
- The next drill exposed a stale expected storage-root path. The fixture's manifest declares the `products` subfolder, and the code correctly restores the configured root as `<destination>/products`; the test was corrected to assert that exact path.
- One complete Local 100k drill then passed; evidence will be refreshed by the Phase 6 runner for three consecutive runs.
