# Phase 6 verification progress

Branch: `backup-system`

Phase 6 closes with a 100k local end-to-end restore drill, the Local/S3 emulator matrix, both production build commands, a branch and dependency review, and a fresh full run of `verify:all`.

| ID | Check | Status | Evidence | Commit |
|---|---|---|---|---|
| E1 | 100,000-order Local backup and restore drill, three consecutive runs | PASS | {"runs":[{"targetDb":"phase6_verify_test","tablesMatched":33,"totalMatchedRows":1598662,"orders":100000,"archiveBytes":29162621,"backupMs":42070,"backupPeakRssMiB":92.6,"restoreMs":150647,"restorePeakRssMiB":117.7,"dashboard":200,"ordersList":200,"orderSearch":200},{"targetDb":"phase6_verify_test","tablesMatched":33,"totalMatchedRows":1598662,"orders":100000,"archiveBytes":29162616,"backupMs":39046,"backupPeakRssMiB":91.5,"restoreMs":150056,"restorePeakRssMiB":102.1,"dashboard":200,"ordersList":200,"orderSearch":200},{"targetDb":"phase6_verify_test","tablesMatched":33,"totalMatchedRows":159866 | 63cf2b8 |
| E2 | Local/S3 emulator migration matrix M1-M4 | PASS | {"migrationMatrix":"PASS","s3Mode":"in-process test emulator","evidence":"M1-M4 SHA-256, row counts, restored settings and app checks in Phase 3 runner"} | 9db85a9 |
| B1 | API and Next production builds | PASS | {"apiBuild":"PASS","nextBuild":"PASS"} | 768ff04 |
| A1 | Branch diff and npm audit review | PASS | {"diffCheck":"PASS","npmAuditExitCode":1,"vulnerabilities":{"info":0,"low":0,"moderate":1,"high":6,"critical":0,"total":7},"advisoryPackages":["@prisma/config","deepmerge-ts","effect","mysql2","next","postcss","prisma"],"versions":{"prisma":{"baseline":"6.19.3","current":"6.19.3"},"@prisma/config":{"baseline":"6.19.3","current":"6.19.3"},"deepmerge-ts":{"baseline":"7.1.5","current":"7.1.5"},"effect":{"baseline":"3.21.0","current":"3.21.0"},"next":{"baseline":"15.5.31","current":"15.5.31"},"postcss":{"baseline":"8.5.28","current":"8.5.28"},"mysql2":{"baseline":"3.24.5","current":"3.24.5"}},"adv | dc09ee4 |
| V1 | Full Phases 1-5 `verify:all` run | PASS | {"verifyAll":"PASS","summary":"{\"statuses\":[404,404,404,429,429,429],\"rateLimited429\":true}}\nUI9 / UI9 / PASS / {\"status\":\"PASS\",\"check\":\"UI9\",\"database\":\"phase6_verify_test\",\"UI9\":{\"viewportsVerified\":[375,768,1280],\"screenshots\":[\"backups-375px.png\",\"backups-768px.png\",\"backups-1280px.png\"],\"overflow\":false,\"createdArchive\":\"backup-phase6_verify_test-20261222-123446Z-c0d16b1a.zip\",\"validatedInBrowser\":true,\"downloaded200\":true}}\nR1 / R1 / PASS / {\"status\":\"PASS\",\"regressed\":\"phases-1-to-4\"}\nQ1 / Q1 / PASS / {\"status\":\"PASS\",\"q1\":\"typech | 55ef776 |

Allowed external scenarios that may remain unverified: real S3 credentials/provider, MySQL 8, ZIP64 archives or entries above 4 GB. The Local-to-S3 and S3-to-Local migration matrix uses the in-process emulator, not a real provider.

## Initial evidence

- The first 100k drill attempt stopped before restore because `store_db_bench` lacked the additive Phase 5 `BackupJob` migration. `scripts/guarded-prisma-migrate-deploy.mjs --confirm-db=store_db_bench` applied it; this changed only the disposable benchmark DB.
- The next drill exposed a stale expected storage-root path. The fixture's manifest declares the `products` subfolder, and the code correctly restores the configured root as `<destination>/products`; the test was corrected to assert that exact path.
- One complete Local 100k drill then passed; evidence will be refreshed by the Phase 6 runner for three consecutive runs.
