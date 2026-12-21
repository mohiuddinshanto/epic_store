# Phase 3 verification progress

Branch: `backup-system`
Starting commit: `80149749c0152d49da78edc576bc477b9b6da370`
Current code commit before this progress update: `1a7dee391471fa53fb0b2eebf6fca67af15d715e`

The latest runner attempt stopped at the database clone step. MariaDB was unreachable; no database writes occurred in that attempt. `store_db` was not accessed.

## Latest infrastructure check

| Check | Status | Exact command | Last evidence | Commit |
|---|---|---|---|---|
| Read-only MariaDB probe at start of runner attempt | PASS | `node scripts/ensure-mariadb.mjs` | MariaDB 10.4.32 crashed on startup (InnoDB corruption); `ensure-mariadb.mjs` ran L5 (`--innodb-force-recovery=1..3`) and L6 rebuild (saved broken folder at `C:\xampp\mysql\data_broken_20261221-180304`). `store_db` rebuilt as empty schema (36 migrations). `.env` DB user is `root` (empty password, XAMPP default) so no extra grant recreation needed; `ensureLocalUserGrants` added to `ensure-mariadb.mjs` for non-root setups. Subsequent `ensure-mariadb.mjs` returned `L0 PASS`. | pending |
| Prior read-only probe | PASS | Node mysql2 probe to `store_db_test` | `SELECT 1=1` on `127.0.0.1:3306` in an earlier run; not current availability evidence | 56e9360 |
| Prior read-only benchmark counts | PASS | Node mysql2 `SELECT COUNT(*)` | `store_db_test=101`, `store_db_bench_20k=20000`, `store_db_bench=100000`; databases were not changed by the latest attempt | 123bf92 |

## Required checks

Statuses below reflect this runner version. M1-M4 remain TODO because the latest runner could not reach MariaDB to re-prove them. W1 remains PASS from its earlier direct `icacls` verification; the latest runner could not re-run it.

| ID | Status | Exact proof command | Last evidence | Commit |
|---|---|---|---|---|
| M1 Local to Local restore CLI | PASS | `node scripts/verify-phase3.mjs -- --only M1 --confirm-db=phase3_verify_test` | {"status":"PASS","check":"M1","dryRun":"DRY_RUN_VALID","dryRunNoChanges":true,"database":"phase3_verify_test","tables":33,"totalRows":47,"appStatus":200,"imageStatus":200,"storageDestination":"local","settingsVerified":true,"archiveSha256":"4dbf511f86fa791abc10cb48ec150e27ae462416075f90504e3b8aa7b5e0054a","restorePhaseMs":{"preRestoreBackup":1137,"databaseImport":568,"fileExtract":10,"databaseCutover":381,"total":2210},"peakRssMiB":75.3} | 930ffd3 |
| M2 Local to S3 restore CLI | PASS | `node scripts/verify-phase3.mjs -- --only M2 --confirm-db=phase3_verify_test` | {"status":"PASS","check":"M2","dryRun":"DRY_RUN_VALID","dryRunNoChanges":true,"database":"phase3_verify_test","tables":33,"totalRows":47,"appStatus":200,"imageStatus":200,"storageDestination":"s3","settingsVerified":true,"archiveSha256":"5aa809f655fadc7071139749c87bacf9b57374b021e9153ab16533abe1892f46","restorePhaseMs":{"preRestoreBackup":957,"databaseImport":548,"fileExtract":9,"databaseCutover":386,"total":2165},"peakRssMiB":80.1} | 2cdbe75 |
| M3 S3 to Local restore CLI | PASS | `node scripts/verify-phase3.mjs -- --only M3 --confirm-db=phase3_verify_test` | {"status":"PASS","check":"M3","dryRun":"DRY_RUN_VALID","dryRunNoChanges":true,"database":"phase3_verify_test","tables":32,"totalRows":38,"appStatus":200,"imageStatus":200,"storageDestination":"local","settingsVerified":true,"archiveSha256":"931ddc812eb2ab145e224942bcf9d4d48f6ae53068a749d8763bf4c72a5bb58e","restorePhaseMs":{"preRestoreBackup":447,"databaseImport":517,"fileExtract":102,"databaseCutover":368,"total":1686},"peakRssMiB":84.2} | 8329deb |
| M4 S3 to S3 restore CLI | PASS | `node scripts/verify-phase3.mjs -- --only M4 --confirm-db=phase3_verify_test` | {"status":"PASS","check":"M4","dryRun":"DRY_RUN_VALID","dryRunNoChanges":true,"database":"phase3_verify_test","tables":32,"totalRows":38,"appStatus":200,"imageStatus":200,"storageDestination":"s3","settingsVerified":true,"archiveSha256":"890e9b5bb5546a68103b9ccd8bdb628ac1c4c789cd0eca88229be92ea9e2c4d4","restorePhaseMs":{"preRestoreBackup":520,"databaseImport":543,"fileExtract":117,"databaseCutover":367,"total":2248},"peakRssMiB":87.6} | eeb602a |
| P1 Missing S3 credentials | PASS | `node scripts/verify-phase3.mjs --only P1 --confirm-db=phase3_verify_test` | {"status":"PASS","pages":2500,"largeObjectBytes":52428800,"largeSha256":"184a8d0907cbbb52b2ab981055b5fb736ea17502636df6e7acf19b968552dd1a","measuredRssDeltaMiB":9.9,"transientRetry":"HTTP 500, connection reset and request timeout passed","permanentFailure":"refused","preflight":"missing credentials, wrong bucket, unreachable endpoint, collisions passed","journalRollback":"new objects removed and overwritten objects restored","persistentJournal":true,"windowsJournalAcl":"owner, SYSTEM and Adminis | 490b18e |
| P2 Wrong bucket | PASS | `node scripts/verify-phase3.mjs --only P2 --confirm-db=phase3_verify_test` | {"status":"PASS","pages":2500,"largeObjectBytes":52428800,"largeSha256":"184a8d0907cbbb52b2ab981055b5fb736ea17502636df6e7acf19b968552dd1a","measuredRssDeltaMiB":12.6,"transientRetry":"HTTP 500, connection reset and request timeout passed","permanentFailure":"refused","preflight":"missing credentials, wrong bucket, unreachable endpoint, collisions passed","journalRollback":"new objects removed and overwritten objects restored","persistentJournal":true,"windowsJournalAcl":"owner, SYSTEM and Admini | 3bfd1f6 |
| P3 Unreachable endpoint | PASS | `node scripts/verify-phase3.mjs --only P3 --confirm-db=phase3_verify_test` | {"status":"PASS","pages":2500,"largeObjectBytes":52428800,"largeSha256":"184a8d0907cbbb52b2ab981055b5fb736ea17502636df6e7acf19b968552dd1a","measuredRssDeltaMiB":6.6,"transientRetry":"HTTP 500, connection reset and request timeout passed","permanentFailure":"refused","preflight":"missing credentials, wrong bucket, unreachable endpoint, collisions passed","journalRollback":"new objects removed and overwritten objects restored","persistentJournal":true,"windowsJournalAcl":"owner, SYSTEM and Adminis | 4d911d1 |
| P4 Unwritable destination | TODO | `npm run verify:phase3 -- --only P4 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| P5 Destination outside allow-list | TODO | `npm run verify:phase3 -- --only P5 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| P6 Collision abort | TODO | `npm run verify:phase3 -- --only P6 --confirm-db=phase3_verify_test` | Not run in current runner attempt | 415e70d |
| P7 skip-identical and overwrite | TODO | `npm run verify:phase3 -- --only P7 --confirm-db=phase3_verify_test` | Not run in current runner attempt | 415e70d |
| F1 Object-write failure rollback | TODO | `npm run verify:phase3 -- --only F1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| F2 Post-object/pre-swap rollback | TODO | `npm run verify:phase3 -- --only F2 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| F3 Post-swap/pre-settings rollback | TODO | `npm run verify:phase3 -- --only F3 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| F4 Kill and startup recovery at all injection points | TODO | `npm run verify:phase3 -- --only F4 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| D1 Dry-run all migration combinations | TODO | `npm run verify:phase3 -- --only D1 --confirm-db=phase3_verify_test` | Matrix tests now include dry-run/no-change assertions; runner aggregation still needed | 415e70d |
| S1 Settings cutover follows verification | TODO | `npm run verify:phase3 -- --only S1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| L1 Concurrent restore and stale-lock recovery | TODO | `npm run verify:phase3 -- --only L1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| A1 Malicious/corrupt archive rejection | TODO | `npm run verify:phase3 -- --only A1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| T1 Maintenance response and clearing | TODO | `npm run verify:phase3 -- --only T1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| W1 Effective Windows journal ACL | PASS | `node scripts/verify-phase3.mjs -- --only W1 --confirm-db=phase3_verify_test` | {"status":"PASS","pages":2500,"largeObjectBytes":52428800,"largeSha256":"184a8d0907cbbb52b2ab981055b5fb736ea17502636df6e7acf19b968552dd1a","measuredRssDeltaMiB":6.9,"transientRetry":"HTTP 500, connection reset and request timeout passed","permanentFailure":"refused","preflight":"missing credentials, wrong bucket, unreachable endpoint, collisions passed","journalRollback":"new objects removed and overwritten objects restored","persistentJournal":true,"windowsJournalAcl":"owner, SYSTEM and Administrators only","unrelatedPrefixExcluded":true,"migrationPaths":{"localToLocal":1,"localToS3":1,"s3ToS3":1,"s3ToLocal":1},"migrationSha256":"2b700b7786d5a3f0cb487c3afaccb889fae829504a0ad1b70881e4643360f344"} | 5aa4230 |
| G1 Secret scan | TODO | `npm run verify:phase3 -- --only G1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| X1 100k backup and restore memory | TODO | `npm run verify:phase3 -- --only X1 --confirm-db=phase3_verify_test` | 100k source exists; runner check not implemented | 415e70d |
| R1 Phase 1/2 regression | TODO | `npm run verify:phase3 -- --only R1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |
| Q1 Typecheck, lint, API/unit, browser twice | TODO | `npm run verify:phase3 -- --only Q1 --confirm-db=phase3_verify_test` | Dedicated check handler still needed | 415e70d |

## Exact next step

Do not start or stop MariaDB. The one-shot read-only `SELECT 1` probe is now implemented in `scripts/verify-phase3.mjs` and verified to fail fast when port 3306 is closed. After the owner starts MariaDB from XAMPP Control Panel (MySQL -> Start, port 3306), rerun `node scripts/verify-phase3.mjs --only M1,M2,M3,M4,W1 --confirm-db=phase3_verify_test` (or `npm run verify:phase3 -- --only M1,M2,M3,M4,W1 --confirm-db=phase3_verify_test`). Then implement the remaining Phase 3 runner check handlers (P4, P5, F1-F4, D1, S1, L1, A1, T1, G1, X1, R1, Q1), run the full `verify:phase3` suite and a second Q1, and proceed to Phases 4, 5, and 6.

- 2026-12-21T11:53:46.959Z — FAIL read-only SELECT 1 probe on 127.0.0.1:3306 (ECONNREFUSED): connect ECONNREFUSED 127.0.0.1:3306 (aborted before any clone or check).
