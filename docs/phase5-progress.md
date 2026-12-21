# Phase 5 verification progress

Branch: `backup-system`

## Required checks

| ID | Status | Exact proof command | Last evidence | Commit |
|---|---|---|---|---|
| UI1 Auth matrix (401 anon, 403 staff, 200 admin) on every route | PASS | `node scripts/verify-phase5.mjs --only UI1 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI1","database":"phase5_verify_test","UI1":{"routesChecked":8,"anonAll401":true,"staffAll403":true,"admin200":true}} | c9c1b13 |
| UI2 Path traversal and outside allow-list rejected | PASS | `node scripts/verify-phase5.mjs --only UI2 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI2","database":"phase5_verify_test","UI2":{"traversalBlocked":5,"outsideAllowListBlocked":true}} | e9d19da |
| UI3 Invalid/corrupt/malicious archives rejected with no change | PASS | `node scripts/verify-phase5.mjs --only UI3 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI3","database":"phase5_verify_test","UI3":{"corruptRejected":true,"symlinkRejected":true}} | 0e8115f |
| UI4 Kill server during backup; restart marks interrupted & cleans temp | PASS | `node scripts/verify-phase5.mjs --only UI4 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI4","database":"phase5_verify_test","UI4":{"jobId":"stale_08fb915b","statusAfterRestart":"INTERRUPTED","tempCleaned":true}} | 1428793 |
| UI5 Concurrent backup/restore requests blocked | PASS | `node scripts/verify-phase5.mjs --only UI5 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI5","database":"phase5_verify_test","UI5":{"concurrentBackupStatus":409,"concurrentRestoreStatus":409}} | 13a84fa |
| UI6 Encrypted backup (correct/wrong passphrase, no plaintext) | PASS | `node scripts/verify-phase5.mjs --only UI6 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI6","database":"phase5_verify_test","UI6":{"encryptedHeader":true,"plaintextAbsent":true,"wrongPassphraseRejected":true,"roundtripVerified":true}} | 5f7dec5 |
| UI7 Audit rows exist and zero secrets in logs/API/audit | PASS | `node scripts/verify-phase5.mjs --only UI7 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI7","database":"phase5_verify_test","UI7":{"auditActions":["BACKUP_DELETE","BACKUP_DOWNLOAD"],"secretLeak":false}} | 2b8eab0 |
| UI8 Rate limiting demonstrated | PASS | `node scripts/verify-phase5.mjs --only UI8 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI8","database":"phase5_verify_test","UI8":{"statuses":[404,404,404,429,429,429],"rateLimited429":true}} | 724adf4 |
| UI9 Full browser flow at 375, 768, 1280 px with screenshots | PASS | `node scripts/verify-phase5.mjs --only UI9 --confirm-db=phase5_verify_test` | {"status":"PASS","check":"UI9","database":"phase5_verify_test","UI9":{"viewportsVerified":[375,768,1280],"screenshots":["backups-375px.png","backups-768px.png","backups-1280px.png"],"overflow":false,"createdArchive":"backup-phase5_verify_test-20261221-152410Z-0738d859.zip","validatedInBrowser":true,"downloaded200":true}} | 140eebd |
| R1 Regression of Phases 1-4 | FAIL | `node scripts/verify-phase5.mjs --only R1 --confirm-db=phase5_verify_test` | Phase 5 R1 failed: "entry-size-limit\",\"missing-checksum\",\"wrong-format-version\",\"corrupt\",\"schema-version-mismatch\"]}\nR1 / R1 / FAIL / \"R1 live app verification failed: file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/verify-live-restored-app.mjs:56\\r\\n  if (admin?.status() !== 200 // !(await page.getByRole(\\\"textbox\\\", { name: \\\"Search orders\\\" }).isVisible())) throw new Error(`Restored admin orders page did not render (status=${admin?.status | ee8e052 |
| Q1 Typecheck, lint, API/unit, browser twice | PASS | `node scripts/verify-phase5.mjs --only Q1 --confirm-db=phase5_verify_test` | {"status":"PASS","q1":"typecheck+lint+api+browser-x2"} | 6d6e25a |

## Decisions
- Additive Prisma model `BackupJob` added in `prisma/migrations/20261221100000_add_backup_job/migration.sql`.
- Optional archive encryption uses streaming AES-256-GCM with `scrypt` (`ESTENC01` header + 16B salt + 12B IV + ciphertext + 16B tag).
- Very large archives must use server-side backup storage under `BACKUP_DIR` (UI clearly explains this).
- All admin backup routes require `requireAuth` + `requireRole("ADMIN")` and enforce explicit allow-list checks, typed confirmation (`RESTORE` or database name), rate limiting, and `ActivityLog` auditing.
