# Backup system independent audit

Audit updated 2026-12-24 on branch `backup-system`. This records evidence collected in this workspace. No deployment, external MySQL, production database, or live S3 provider was exercised. Authenticated admin routes were tested through an isolated local Express harness.

## Current consolidation status — 2026-12-25

**READY AFTER HOSTING CONFIRMATION.** The latest continuation added a Passenger entry point, persistent-path checks, first-run setup-token protection, and fail-closed restore provenance. No cPanel host or production database was used. Earlier sections remain a chronological evidence ledger, with newer results below taking precedence.

External backup archive upload is disabled. Production restore requires a completed `BackupJob` record for the configured database and matching recorded SHA-256 digests for both the archive and its unencrypted content. The server-side digest record restricts restore to archives generated and recorded by this deployment; archive-internal checksums alone still do not authenticate origin. Production restore is disabled until the host confirms database staging privileges and persistent recovery storage.

## Status summary — historical snapshot from 2026-12-24

| Area | Status | Evidence |
|---|---|---|
| Fresh MariaDB setup | PASS | XAMPP MariaDB 10.4.32 initialized with its bundled `mysql_install_db.exe`; the prior directory was preserved at `C:\xampp\mysql\data_recovery_20261224-134854`. |
| Startup and restart stability | PASS | A test row survived a clean MariaDB shutdown and restart. SQL queries and port 3306 succeeded before and after restart. |
| XAMPP Control Panel Stop/Start | PASS | On 2026-12-24, the panel Stop control stopped the XAMPP `mysqld.exe` and port 3306 closed. The panel Start control relaunched it; port 3306, `SELECT VERSION()` and the existing restart marker all succeeded. The recovery directory remained present. |
| Local app database connectivity | PASS | The configured local `store_db` connected; all 37 repository migrations were applied through `guarded-prisma-migrate-deploy.mjs` with exact local confirmation. No backfill was run. |
| Backup creation and archive verification | PASS | `scripts/test-backup-integration.mjs` on `store_db_test` passed with a 48-row fixture across 37 migrations, 3 nested files, verified checksums, and tamper rejection. |
| Archive upload endpoint, cleanup and UI | PASS | Authenticated HTTP tests accepted and listed a valid archive, rejected a malformed ZIP, and aborted an in-progress multipart upload. New temporary upload files were absent after both failure cases; an existing legitimate archive stayed byte-identical and no unexpected archive was published. |
| Account-password reauthentication | PASS | Through the authenticated restore route, a wrong password returned 401 and the correct temporary test-account password was accepted; the isolated restore completed and the final job was recorded as COMPLETED. |
| Restore and rollback | PASS | `scripts/test-restore-failures.mjs --case=ALL` passed cases F1, storage/file rollback failures, F2, F3, post-completion boundary C, rename rollback case A and concurrency/recovery L1. |
| Interrupted restore recovery | PASS | `scripts/test-restore-kill-phases.mjs` passed process kills during import, after old tables were preserved, after database swap and after file promotion; data and files were restored in each case. |
| Recovery journal and repeated recovery | PASS | Restore failure suite verified retained lock after rollback failure, stale recovery, cleared lock after success and repeated recovery paths. Invalid recovery metadata is now rejected before database operations. |
| SQL import allow-list | PASS | `scripts/test-restore-sql-allowlist.mjs` accepted 9 allowed and rejected 8 unsafe statements. |
| Malicious SQL end-to-end | PASS | Ran `scripts/test-restore-sql-import-malicious.mjs` with `DATABASE_URL` explicitly set to `store_db_test`. All 11 crafted SQL archives were rejected; unrelated fixture contents, schema list and user count were unchanged for each. The valid restore control case passed. The test created/dropped only `_test` fixture databases; it did not target `store_db`. |
| Security regression script | PASS | Executed now: `scripts/test-security-fixes.mjs` passed CORS, CSRF Origin, upload guard, account-password verification, job acquisition, credential argv, symlink source guard, no-stack logging and fail-closed rewrite checks. The symlink item is source-level evidence only. |
| Windows junction/reparse point | PASS | A temporary Windows junction was created; Node `lstat` identified it as a symbolic-link/reparse entry. No MariaDB or project archive directory was involved. |
| Windows symbolic link | BLOCKED | A prior safe temp-directory symbolic-link creation returned `EPERM`. No permission or system security settings were changed, and the operation was not retried. |
| Download TOCTOU | PASS | A test-only authenticated route callback replaced a validated archive path with a same-size outside marker file. Before the fix, the HTTP response returned the outside bytes (reproduced defect). After binding the response to a validated open file handle and checking device/inode/size, the same replacement attempt returned the original authorized bytes. |
| Runbooks | PASS | Restore runbook now documents fresh XAMPP setup, local migrations, upload, password reauthentication, cutover, locks, journals and recovery limits. Backup runbook was updated to match route behavior and the `MYSQL_PWD` limitation. |
| Migration and backfill inventory | PASS | All migration directories and both applicable backfill scripts are inventoried below. Inventory does not imply they ran in production. |
| Node syntax and TypeScript | PASS | `node --check` passed on changed restore modules/tests; `tsc --noEmit` and server `tsc -p tsconfig.server.json --noEmit` both exited 0. |
| Full application/browser suite | NOT VERIFIED | No browser suite or full server deployment was run. The backup API routes were exercised in an isolated Express HTTP harness; the fresh `store_db` has no seeded admin/store content. |
| Live S3, MySQL 8, production deployment | NOT VERIFIED | No external credentials or production deployment were used. |

## MariaDB evidence

The old log showed Aria `last_log_page (1,0x4000)` below `checkpoint page (1,0x8000)`, followed by failed Aria plugin registration. It also reported that `mysql.plugin` could not be opened and aborted plugin initialization. The directory contained stale system and InnoDB files. This is the direct observed startup failure; the logs do not establish the original event that damaged the Aria/system-table state.

After confirming no XAMPP MariaDB process or port listener, the old directory was renamed intact. The bundled 10.4.32 initializer created a new data directory. The configured `store_db` was then created and migrated locally. A separate `fresh_setup_test.restart_check` row was queried before and after a clean MariaDB restart. The preserved old directory has not been deleted.

## Security and restore observations

- Backup and restore route handlers require an authenticated ADMIN role. Upload names are generated server-side; the client filename is sanitized and never used as a path.
- ZIP validation reuses `verifyBackupArchive`, including safe entry names, duplicate rejection, symlink entry rejection, size/ratio limits, required metadata and checksums.
- Cookie-authenticated state-changing API requests require a trusted Origin. This complements CORS; bearer-authenticated requests do not rely on cookies for CSRF protection.
- Backup/restore job creation uses a database named lock and a unique active-job check. The security regression script passed the source-level atomicity check.
- Restore failures no longer collapse a failed table inspection into an empty list. Recovery journal identity fields are validated before recovery can rename or drop temporary databases.
- Legacy `backup-db.mjs` and `restore-db.mjs` no longer place the database password in command-line arguments. `MYSQL_PWD` remains observable to privileged local process/environment inspection and is not a complete secret boundary.
- Download streaming now uses the already-open file handle after identity checks, so replacement of the archive path after validation does not redirect the stream. The race was reproduced before the fix and retested after it.
- Junction/reparse detection passed with a temporary junction. Native Windows symbolic-link behavior remains blocked by EPERM; no privilege bypass was attempted.
- The end-to-end malicious SQL test itself drops/recreates its explicit target and named unrelated/routine fixtures. It was run only with `DATABASE_URL` set to `store_db_test`, which ends in `_test`; `store_db` was not reset or used by that test.

## Chronological Prisma migration inventory

All 37 directories below were found in `prisma/migrations`. During this task, they were applied to the new local `store_db` and to isolated `store_db_test`; this is not evidence of production application.

1. `20260904114252_init`
2. `20260904120000_add_storage_config`
3. `20260905154938_add_show_on_home`
4. `20260905173335_add_long_description`
5. `20260906110759_add_home_page_config`
6. `20260907090101_add_navigation_config`
7. `20260907164053_add_order_sent_status`
8. `20260908132939_add_product_image_gallery`
9. `20260908204653_add_product_variations`
10. `20260909173838_add_hero_banner_config`
11. `20260911125203_add_category_image`
12. `20260912162433_add_newsletter_subscriber_and_customizable_sections`
13. `20260913055605_add_checkout_form`
14. `20260913060000_order_status_v2`
15. `20261011000000_add_listing_indexes`
16. `20261014000000_add_product_manage_stock`
17. `20261015000000_add_auth_tokens`
18. `20261016000000_add_shipping_config`
19. `20261016010000_add_failed_email`
20. `20261016020000_add_newsletter_unsubscribe`
21. `20261103000000_add_media_asset`
22. `20261104000000_product_multiple_categories`
23. `20261105000000_abandoned_checkout`
24. `20261105010000_order_soft_delete_audit`
25. `20261201000000_push_subscriptions`
26. `20261205120000_add_tracking_settings`
27. `20261215100000_add_hold_order_status`
28. `20261216100000_add_order_status_history`
29. `20261216110000_add_product_weight`
30. `20261216120000_add_order_follow_up_date`
31. `20261217000000_admin_push_delivery_events`
32. `20261217120000_activity_log_product_soft_delete`
33. `20261218100000_order_checkout_idempotency`
34. `20261220100000_order_attribution_and_scale`
35. `20261220110000_order_search_tokens`
36. `20261220120000_staff_order_categories`
37. `20261221100000_add_backup_job`

## Backfill inventory

| Script | Declared targets in source | Execution in this task |
|---|---|---|
| `scripts/backfill-order-attribution.mjs` | `test` or `main`; test mode derives a `_test` database, main mode uses the configured database and exact confirmation. | NOT RUN |
| `scripts/backfill-order-categories.mjs` | `test`, `bench` or `main`; non-main targets must end in `_test`/`_bench`, main uses configured database and exact confirmation. | NOT RUN |

No other `backfill*` script exists under `scripts/` in this workspace.

## Test results and limits

Executed in this final verification: XAMPP panel Stop/Start and restart-marker verification; archive-structure adversarial test against an existing `store_db_test` archive; malicious SQL end-to-end test against `store_db_test`; authenticated upload success, invalid ZIP rejection, interrupted upload cleanup and preservation check; download TOCTOU exploit and fixed retest; Windows junction detection; `scripts/test-security-fixes.mjs`; SQL allow-list unit test; changed-script Node syntax checks; both TypeScript checks.

Previously passed in the earlier task (not rerun now): backup integration and archive tamper detection; authenticated wrong-password rejection and correct-password restore completion; restore failure matrix; interrupted restore kill phases; guarded local migrations; full MariaDB restart persistence check.

Not verified: full browser suite, external S3 and MySQL 8. Windows symbolic-link creation is blocked by EPERM. No Windows permission changes were attempted.

## Historical readiness decision — 2026-12-24 (superseded)

**Ready for normal local development after adding local seed/admin data as needed. Not production-ready.** XAMPP panel Stop/Start, MariaDB persistence, isolated malicious SQL rejection, upload failure cleanup and the tested download replacement race all have runtime evidence. Remaining limits are Windows symbolic links blocked by EPERM, untested external services and the full browser suite. No deployment claim is made.

## Independent review reassessment — 2026-12-24

This section is the independent review requested on 2026-12-24. It supersedes earlier readiness conclusions above where they conflict. Earlier test claims are retained as history and were not treated as evidence for this reassessment.

### Scope and repository state

- Actual branch: `backup-system`.
- `git diff main...backup-system` covers 127 changed paths (18,883 insertions and 1,926 deletions in the command output). The review focused on the backup and restore implementation, API routes, their supporting storage/archive/locking modules, and relevant test scripts; it was not a security review of all unrelated application changes in the branch.
- Working tree before review: 11 modified tracked files and 6 untracked files, including `docs/independent-audit.md`, `scripts/lib/restore-sql-import.mjs`, and five untracked security/restore test scripts. `git diff --cached --stat` was empty. Working-tree and untracked files were inspected as part of the relevant backup/restore scope and preserved.
- No application code was changed. This document is the only file changed by this review.

### Findings

#### HIGH — Restore SQL allow-list permits reads from other schemas

**Affected code:** `scripts/lib/restore-sql-import.mjs`, `isAllowedRestoreStatement` (lines 29–30); called for each parsed statement by `scripts/restore-backup.mjs` (`runSql`, line 163; SQL parser begins at line 166).

The INSERT check validates only the destination table identifier at the start of the statement. It does not constrain the rest of the SQL to the exporter’s `INSERT ... VALUES` form. A statement such as `INSERT INTO Product (id) SELECT id FROM store_db.Product` is therefore accepted by the predicate. I independently evaluated the predicate and it returned `true` for an INSERT with a schema-qualified source.

A crafted archive can copy data from another schema into the staging tables if the restore MariaDB account has read access to that schema. After staging promotion, the copied data becomes live in the target database. This defeats the intended staging-only SQL boundary and can expose unrelated database contents through the restored application. Direct writes to another schema were not demonstrated; the concrete issue is cross-schema reads and data import.

**Required fix:** Parse/validate the full INSERT grammar and permit only the exact generated `INSERT INTO <unqualified table> (<columns>) VALUES (...)` form. Reject `SELECT`, `ON DUPLICATE KEY UPDATE`, qualified identifiers, and other clauses. Add a regression test that asserts schema-qualified `INSERT ... SELECT` is rejected.

#### MEDIUM — Backup is published before verification completes

**Affected code:** `scripts/create-backup.mjs`, lines 166–169.

The completed partial archive is renamed to its final `.zip` name before `verifyBackupArchive` runs. A normal verification failure removes the final file in the catch path, but a process or machine termination between the rename and verification leaves an unverified archive with a normal final name. The listing endpoint can expose it; it is marked unverified unless a completed job record exists, and restore independently validates archives before use. This is not evidence of silent successful backup, but it creates a misleading/incomplete artifact after interruption.

**Required fix:** Verify the partial archive first, then atomically rename it into the published final name. Keep failure metadata separate and ensure the publication step cannot replace an existing valid archive.

#### INFORMATIONAL — Archive checksums do not authenticate archive origin

**Affected code:** `scripts/lib/backup-archive.mjs`, `verifyBackupArchive` and `assertManifestCounts`.

The archive verifies SHA-256 values stored inside the same archive. This detects accidental corruption but does not establish who created the archive: an editor able to alter an archive can change its SQL and regenerate its checksum index and counts. The restore SQL allow-list is a separate safety boundary and currently has the HIGH gap above. There is no detached signature or keyed authentication in the reviewed format.

**Recommended remediation:** If archives may cross an untrusted storage or upload boundary, sign the manifest/checksum index with a key kept outside the archive and verify the signature before accepting restore input. Keep the SQL grammar restriction regardless of signatures.

### Explicit security questions

1. **Can backup silently lose data?** No such behavior was demonstrated. The exporter compares selected and exported row counts, rejects unsupported non-base objects, and aborts when storage warnings exist. Runtime backup verification was blocked in this review because MariaDB was unavailable. The publication-before-verification issue can leave an unverified final-name artifact after a hard interruption.
2. **Can restore destroy original data?** The inspected flow preserves old tables and files and has rollback/recovery logic. Its runtime reliability was not independently verified in this review because MariaDB was unavailable. The HIGH SQL issue can still cause bad data to be promoted if a crafted archive passes import and later checks.
3. **Can malicious archives be accepted?** Yes. The static predicate accepts cross-schema `INSERT ... SELECT`; checksums stored inside the archive are not authenticity protection. Runtime end-to-end tests were blocked.
4. **Is rollback reliable?** NOT VERIFIED in this review. Prior reports describe passing failure-injection tests, but they were not rerun and do not replace this review’s runtime evidence.
5. **Are admin endpoints adequately protected?** Static inspection found admin role/auth middleware on the reviewed backup routes, restore password reauthentication with rate limiting, and a cookie-mutation Origin check. The source-based regression script passed. This is PARTIAL evidence; full deployed HTTP/auth/CSRF behavior was not exercised in this review.
6. **Are Windows filesystem protections sufficient?** PARTIAL. The download handler rejects symlinks, checks real-path containment, and streams from an opened handle with identity checks. Restore destination paths have lexical and physical containment checks. Native Windows symlink/reparse race behavior was not exercised in this review.
7. **Which tests could not be performed?** Database-backed backup integration, restore rollback/failure injection, interrupted restore, malicious SQL end-to-end, and actual database/table identity checks. The configured isolated `store_db_test` connection failed with `ECONNREFUSED` at `127.0.0.1:3306`. `Get-Service` showed no registered MySQL/MariaDB service, so no existing service was available to start. No repair or data-directory operation was attempted.
8. **What must be fixed before deployment?** Fix the HIGH SQL allow-list issue and add a regression test. Verify the restore failure matrix against an isolated `_test` database once MariaDB is available. Address publication ordering before relying on backup artifacts after abrupt process termination.

### Test evidence collected in this review

| Test | Result | Evidence |
|---|---|---|
| `node scripts/test-restore-sql-allowlist.mjs` | PASS | Executed: 9 allowed and 8 rejected cases passed. This test does not cover `INSERT ... SELECT`; the independent predicate probe accepted a cross-schema SELECT form. |
| `node scripts/test-security-fixes.mjs` | PASS | Executed source-level regression checks for CORS, CSRF Origin, upload/admin checks, reauthentication, job locking, credential argv, symlink guard source, log redaction, and URL rewrite error handling. The symlink check tolerates inability to create a symlink and therefore is not runtime proof of rejection. |
| `scripts/test-backup-integration.mjs --database=store_db_test --confirm-db=store_db_test` | BLOCKED | `DATABASE_URL` was explicitly set to the isolated `store_db_test` target. MariaDB connection returned `ECONNREFUSED` on `127.0.0.1:3306` before fixture changes. |
| Database service availability | BLOCKED | No MySQL/MariaDB Windows service or `mysqld` process was registered/running. Per instructions, no repair or initialization was attempted. |
| Restore failure, process-kill, archive SQL end-to-end and API HTTP tests | NOT VERIFIED | Not run because the required MariaDB endpoint was unavailable. Historical results above are not counted as current independent evidence. |

### Verdict

**NOT SAFE TO DEPLOY.** The restore SQL allow-list has a concrete cross-schema read/import gap, and critical restore/rollback behavior could not be independently runtime-verified during this review. Do not deploy until the SQL grammar is narrowed and the isolated restore failure suite passes. Backup can detect ordinary corruption, but archive-internal checksums do not prove authenticity.

## Finding remediation follow-up — 2026-12-24

This follow-up records code and unit-test work performed after the independent reassessment above. It preserves the original findings and prior test results; the database-backed restore matrix was not rerun.

### Changes made

- `scripts/lib/restore-sql-import.mjs` now parses the complete exporter INSERT form: quoted unqualified table identifier, quoted columns, and comma-separated literal-only `VALUES` tuples. It consumes the entire statement and rejects SELECT forms, qualified names, duplicate columns, malformed values, unexpected clauses, and trailing statements.
- `scripts/restore-backup.mjs` now checks INSERT destinations against the table names in the verified archive manifest and checks the full ordered column list against the staging table metadata before executing each INSERT.
- `scripts/create-backup.mjs` now verifies the completed partial archive before publication.
- `scripts/lib/backup-publication.mjs` publishes with a same-directory atomic hard link, which fails on an existing destination instead of replacing it, then removes the partial name. This gives no-clobber atomic publication on supported filesystems. If hard links are unavailable, publication fails closed and the existing final path is untouched.
- Added `scripts/test-backup-publication.mjs` for verification failure, pre-publication interruption, successful publication, destination collision, and partial cleanup.
- Expanded `scripts/test-restore-sql-allowlist.mjs` with the cross-schema SELECT regression and malformed/trailing statement cases.

### Verification evidence

| Command | Result | Evidence |
|---|---|---|
| `node scripts/test-restore-sql-allowlist.mjs` | PASS | Executed. The exact previously accepted `INSERT INTO Product (id) SELECT id FROM store_db.Product` shape is explicitly rejected. Exporter-style multi-row VALUES with escaped text and binary values is accepted. |
| `node scripts/test-backup-publication.mjs` | PASS | Executed. Verification failure and injected interruption left no final archive and cleaned the new partial. Successful verification published the archive. A collision preserved the pre-existing archive byte-for-byte and removed only the new partial. |
| `node --check scripts/lib/restore-sql-import.mjs` | PASS | Executed. |
| `node --check scripts/restore-backup.mjs` | PASS | Executed. |
| `node --check scripts/lib/backup-publication.mjs` | PASS | Executed. |
| `node --check scripts/create-backup.mjs` | PASS | Executed. |
| `node scripts/test-security-fixes.mjs` | PASS | Executed source-level regression suite; all listed checks passed. |
| `node node_modules/typescript/bin/tsc --noEmit` | PASS | Executed, exit code 0. |
| `node node_modules/typescript/bin/tsc -p tsconfig.server.json --noEmit` | PASS | Executed, exit code 0. |
| `git diff --check` | PASS | Executed, exit code 0; Git emitted existing LF/CRLF normalization notices only. |
| Database-backed backup/restore tests | NOT RUN | No database was accessed in this follow-up. The prior review found MariaDB unavailable (`ECONNREFUSED` on port 3306 and no registered service); no repair, initialization, or service/data-directory operation was performed. |

### Authenticity limitation and current disposition

Archive authenticity is **not implemented**. Embedded SHA-256 checksums still detect accidental corruption only; an editor can modify archive data and regenerate the in-archive checksum index. No external signing key or deployment key-provisioning mechanism exists in the reviewed configuration, and this follow-up did not invent or store one. Deployments that accept archives from untrusted sources must provision an external signing key and require signature verification as a separate deployment requirement. SQL grammar validation remains necessary even with signatures.

The HIGH SQL allow-list finding is fixed at source and covered by a passing regression test. Backup publication ordering is fixed and covered by a passing no-clobber publication test. Full restore/rollback integration remains unverified because no database-backed tests ran in this follow-up. Production deployment is therefore still **NOT SAFE TO DEPLOY** based on this evidence; the runtime restore failure matrix and deployment-specific archive trust policy still require verification.

## Final independent verification — 2026-12-24

This section records a further independent verification. Only this audit document was modified during this verification. Existing application edits, untracked files, and backup archives were preserved.

### Repository and scope

- Branch confirmed as `backup-system`.
- Working tree at review start contained 12 modified tracked files and 8 untracked files; the staged diff was empty. The relevant untracked SQL/publication modules and tests were read directly. The branch comparison `main...backup-system` covered 127 paths; the full branch contains unrelated application work and was not all security-audited here.
- The working diff confirmed the restore SQL parser is invoked in `runSql` for every statement emitted by `importSql` (each semicolon-delimited statement and the final unterminated tail). The complete statement is checked before execution.
- No application code was changed during this final verification.

### SQL validator verification

The allow-list unit script and independent predicate probes rejected cross-schema and unqualified `INSERT ... SELECT`, qualified destination names, `ON DUPLICATE KEY UPDATE`, extra statements, trailing clauses, comment insertion, malformed quoting, and absent tables. Missing and reordered column lists were also rejected against the expected staging column order. Exporter-style multi-row VALUES with escaped quotes and binary literals was accepted. The exact historical bypass `INSERT INTO Product (id) SELECT id FROM store_db.Product;` was rejected.

One format strictness gap remains: an independent probe found that a raw newline inside a quoted string literal is accepted, although `mysql.escape` in the exporter emits it as an escaped sequence. This remains inside a SQL string literal and the probe did not demonstrate statement execution or schema escape, but it means the validator accepts a non-canonical form beyond the exact exporter output. This is an informational parser-conformance issue that should be closed before claiming exact-format validation.

### Publication verification

- The publication unit test passed on this Windows host. Its successful publication path exercised Node's `fs.link` on the current temporary filesystem.
- An independent temporary-directory concurrency probe had two verified partial files publish to one final name: exactly one succeeded, the other received `EEXIST`, and the final bytes matched the winning verified input.
- An injected missing-parent link failure returned `ENOENT`, removed only its new partial file, and left the already-published archive bytes unchanged.
- The unit test covered verification failure, interruption before publication, successful publication, existing-name collision, and partial cleanup. No existing backup archive was used or changed.
- A real process kill in the narrow interval after link creation was not performed. Source ordering establishes that the final path points to the already-verified inode before the partial path is removed; the final archive should therefore remain the verified bytes if the process stops in that interval. This remains source-level reasoning, not crash-injection evidence.
- Windows hard-link support was verified only on the current temporary filesystem (`process.platform` reported `win32`). The configured deployment `BACKUP_DIR` filesystem was not identified or tested. Filesystems without hard-link support fail closed.

### Backward compatibility and archive trust

The SQL exporter format itself was not changed. Source inspection shows it emits quoted unqualified table/column names and literal-only `VALUES` tuples, which the new validator accepts. This supports compatibility for archives produced by the repository's existing exporter. A pre-fix archive was not restored end to end in this verification because the database suite did not complete; runtime compatibility remains unverified.

The admin API accepts archive uploads only from authenticated ADMIN users; there is no anonymous upload route in the inspected backup endpoints. Archives can also be supplied through the server's local backup directory. No detached signature or external-key verification exists. Embedded SHA-256 checksums establish ZIP payload consistency against the in-archive index, not cryptographic authenticity or trusted origin. Deployments that treat an administrator, host-side file source, or imported archive as untrusted must provision an external signing key and enforce signature verification before restore. No key was generated or stored in this task.

### Database-backed test results

Before database tests, both restore test scripts were inspected. They require an explicit confirmation and call `assertDisposableTestDatabase`; their nested backup and restore commands inherit the exact test URL. The only database target used was `store_db_test`. `store_db` was not accessed. No migrations or backfills were run.

MariaDB was initially listening. The first `scripts/test-restore-failures.mjs --case=ALL --confirm-db=store_db_test` attempt, with `DATABASE_URL` explicitly set to `store_db_test`, failed with `ECONNRESET` during the initial table-count read. The existing XAMPP MariaDB binary was started once using its existing `my.ini`; port 3306 became available. The same guarded suite then ran but exited FAIL at case C: the test's `assert.notDeepEqual(afterComplete, beforeComplete)` failed because the restored fixture's table-count map equalled the pre-restore map. The script reached that assertion after its earlier F1, storage rollback, file rollback, F2, and F3 checks had returned without assertion failures; this does not make the overall matrix a PASS.

A separate `scripts/test-restore-failures.mjs --case=A --confirm-db=store_db_test` run also exited FAIL. Its assertion expected the target schema to be empty after the injected rollback failure, but the target still contained the fixture tables. The test output did not expose the child restore process's reason, so this result does not establish whether the assertion or restore path is at fault. Case A and rollback reliability remain unverified.

After that run, `mysqld.exe` remained as a process but port 3306 had no listener. No further database tests were run. `scripts/test-restore-kill-phases.mjs` was therefore **BLOCKED**, and process-kill recovery, repeated recovery, successful restore, old-backup runtime compatibility, and complete original row/file preservation were not independently verified. No database initialization or repair was attempted.

### Commands and results in this verification

| Command | Result | Notes |
|---|---|---|
| `node scripts/test-restore-sql-allowlist.mjs` | PASS | 10 allowed and 20 rejected checks; explicit historical cross-schema bypass rejection. |
| `node scripts/test-backup-publication.mjs` | PASS | Failure, pre-publication interruption, success, collision preservation, and cleanup cases passed. |
| Independent temporary publication concurrency/failure probe | PASS | On `win32`, one concurrent publisher succeeded, one got `EEXIST`; missing-parent publication failed closed with `ENOENT`. |
| Independent SQL parser edge probes | PASS with noted conformance gap | Nine malicious forms rejected; missing/reordered columns and absent manifest table rejected. Raw newline inside a SQL string was accepted as a non-canonical literal form. |
| `node --check scripts/lib/restore-sql-import.mjs` | PASS | Executed. |
| `node --check scripts/restore-backup.mjs` | PASS | Executed. |
| `node --check scripts/lib/backup-publication.mjs` | PASS | Executed. |
| `node --check scripts/create-backup.mjs` | PASS | Executed. |
| `node node_modules/typescript/bin/tsc --noEmit` | PASS | Exit code 0. |
| `node node_modules/typescript/bin/tsc -p tsconfig.server.json --noEmit` | PASS | Exit code 0. |
| `git diff --check` | PASS | Exit code 0; Git printed LF/CRLF normalization notices. |
| `node scripts/test-security-fixes.mjs` | NOT RUN | Its symlink check catches every creation error, including EPERM, instead of stopping immediately as required by this review. No symlink attempt was made. |
| `node scripts/test-restore-failures.mjs --case=ALL --confirm-db=store_db_test` | FAIL | First attempt: ECONNRESET. Second attempt: stopped at case C assertion described above. |
| `node scripts/test-restore-failures.mjs --case=A --confirm-db=store_db_test` | FAIL | Target-empty assertion failed; child restore reason was not emitted by the test. |
| `node scripts/test-restore-kill-phases.mjs` | BLOCKED | MariaDB stopped listening after the failure-matrix attempts; no process-kill suite was run after that point. |

### Final verdict

**NOT SAFE TO DEPLOY.** The cross-schema INSERT bypass is independently rejected and no-clobber publication behavior passed Windows temporary-filesystem tests. However, the database restore matrix produced failures, the process-kill suite and pre-fix archive restore remain unverified, raw newline literals remain outside the exact exporter form, and the deployment backup filesystem and archive authenticity policy are not verified. Resolve the restore-test failures, close the parser-conformance gap, run restore/recovery tests on the isolated `_test` database, and provision external signature verification wherever archive origins are not fully trusted before reconsidering deployment.

## Final master-task verification — 2026-12-24

This section records the subsequent master-task work. It supersedes prior test statuses only for the exact cases listed here. The existing working tree was already dirty; no unrelated changes were reset. All database-backed scripts launched in this pass were explicitly targeted to `store_db_test`. `store_db` was not accessed. No migrations or backfills were run, no package or build commands were run, and the existing XAMPP MariaDB process (PID 28664) was not stopped or replaced.

### Findings and remediation

- Three pre-restore media warnings were traced to the `StoreConfig` local media root pointing at a stale or deleted test fixture folder. The references were the featured-category SVG, home desktop hero PNG, and nested product PNG. The backup collector correctly rejected missing local files. Test harnesses now create their fixture media and point the test configuration at that fixture for the operation, then restore the prior configuration when no recovery lock remains. Fixture bytes match the integration fixture so `skip-identical` behavior is tested against the same content. This changed test setup only; the collector warning behavior was not weakened.
- The earlier restore Case C and Case A failures now pass in the full failure matrix. Case C confirms the post-completion boundary and cleared lock. Case A records the injected cutover/rollback failure, preserves the journal and old database, then verifies recovery restores the original rows and clears the lock.
- Test harness issues in the API suite were corrected: same-origin requests now carry `Origin`, restore requests include account reauthentication, the rate-limit scenario runs under its intended test limit, and temporary screenshots plus test records are scoped to the disposable fixture.
- The SQL parser’s previously observed acceptance of a raw newline inside a quoted string was closed in this pass. `readLiteral` now rejects raw CR/LF characters, and the allow-list test includes a raw-newline regression case. Escaped exporter output remains accepted.

### Executed test evidence

| Test | Status | Result |
|---|---|---|
| Backup integration against `store_db_test` | PASS | Exported fixture rows and three local media files, verified archive checksums/counts, and rejected tampering. |
| Backup publication | PASS | Verification failure/interruption left no published final archive; successful publish worked; collision preserved the existing archive byte-for-byte and cleaned only the new partial. |
| SQL import allow-list | PASS | 10 allowed and 21 rejected cases; historical cross-schema `INSERT ... SELECT` bypass and raw-newline literal rejected. |
| Backup path mapping | PASS | Valid nested, Unicode and Bengali paths copied; expected missing/unreadable source warnings reported. |
| Backup process interruption | PASS | Controlled backup child termination left no final archive or success marker and cleaned the new temporary file. |
| Restore archive validation | PASS | Traversal, absolute/drive/backslash paths, symlink entry, size/ratio excess, missing checksum, wrong format and corrupt archive rejected. |
| Restore failure matrix (`--case=ALL`) | PASS | F1, storage and file rollback, F2, F3, C, A, controlled interruption/recovery D, and L1 concurrency/recovery passed. Case A verified original table data after recovery. |
| Restore process-kill phases | PASS | Kills during import, after old database preservation, after database swap, and after file promotion recovered database and file contents. |
| Restore preflight (`P4`–`P7`) | PASS | Invalid destinations, collision, skip-identical and overwrite behaviors matched expected database/file change boundaries. |
| Restore storage matrix M1–M4 | PASS | Local→local, local→S3 mock, S3 mock→local, and S3 mock→S3 mock completed with application and image HTTP checks. These were mocks, not a live provider. |
| Admin API/UI suite UI1–UI9 | PASS | Auth/role checks, path and archive rejection, restart cleanup, active-job conflict, encryption flow, audit redaction, rate limiting and 375/768/1280px browser checks passed. |
| TypeScript checks | PASS | `node node_modules/typescript/bin/tsc --noEmit` and `node node_modules/typescript/bin/tsc -p tsconfig.server.json --noEmit`, both exit 0. |
| Startup-recovery test | NOT VERIFIED | The test did not start. The first wrapper failed at PowerShell/JavaScript quoting; the next runner stored in `%TEMP%` could not resolve the project-local `dotenv` package. No database operation occurred in either attempt. A later attempt to stage a workspace runner was rejected before process creation. |
| Restore-maintenance HTTP test | NOT VERIFIED | Not run; it requires a prepared archive, running application, and controlled restore sequence. |
| Malicious SQL end-to-end script | BLOCKED | Not run because its source performs migrations and drops/creates unrelated or hardcoded schemas/users, outside this task’s safety rules. Unit-level SQL parser coverage passed. |
| Native Windows symlink test | BLOCKED | Not run. Prior evidence records EPERM for native symlink creation; this task required immediate stop on EPERM. No permission change or retry was attempted. Junction evidence remains from the earlier audit. |
| Live S3, MySQL 8, >4 GB ZIP64 | NOT VERIFIED | No authorized live provider or MySQL 8 endpoint was configured; no multi-gigabyte archive was created. |

### Operational and security limits

- No in-application scheduler or automatic retention/deletion policy was found. Scheduling and rotation are external operator responsibilities. The runbook now states this explicitly and warns operators to keep restore journals, locks, retained schemas and old file trees out of routine rotation.
- Archive-internal checksums are not signatures. Trusted-origin verification is unavailable in the current format. If uploads or host-side archive sources are not fully trusted, external signing and verification must be provisioned before restore.
- The server-side API and UI suite passed using isolated local harnesses and S3 mocks. This does not establish production deployment behavior or real-provider compatibility.
- The final review did not execute the complete unrelated application/browser suite. Restore startup recovery and maintenance HTTP remain unverified. Therefore deployment readiness remains **NOT READY** even though the previously failing restore matrix, media setup, interruption, and API/UI cases now pass.

### Final master-task verdict

**NOT READY FOR DEPLOYMENT.** The tested local backup, failure-injection, recovery and mocked storage paths passed against `store_db_test`, and TypeScript checks passed. Remaining blockers/limits are the unverified startup-recovery and maintenance HTTP suites, no malicious SQL end-to-end run under the task’s no-migrations/no-unrelated-schema rules, no native Windows symlink evidence because EPERM must not be retried, no archive authenticity mechanism for untrusted origins, and no live S3/MySQL 8/ZIP64 verification. This is not a production deployment approval.

## Remaining-task verification — 2026-12-24

This is the latest continuation. All SQL test connections and child database scripts were configured for `store_db_test` or a generated `_test` database. `store_db` was not accessed. No migration, backfill, package operation, build, branch operation or MariaDB restart was performed.

### Startup recovery and maintenance

- Source review confirmed `server.js` calls `recoverStaleRestoreLock` before listening. Its outer HTTP middleware retries stale recovery before each request and returns `503` with `Retry-After: 60` unless recovery reports `NO_LOCK`, `RECOVERED` or `COMPLETED`. `RECOVERY_REQUIRED`, `LOCK_UNREADABLE`, and active locks retain the gate. `/ready` is also behind the gate while a lock remains.
- The startup test completed a prior run with three controlled kills (during import, after original database preservation, and after database swap). Each boot recovered the restore, preserved the pre-restore order count, and logged successful stale recovery. The maintenance HTTP test passed success, injected rollback, and killed-after-swap scenarios: storefront/API requests received 503 while locked and returned 200 after recovery or rollback. These runs occurred before the later recovery guard and expanded startup-test changes.
- A new `scripts/test-restore-recovery-guards.mjs` regression was run against `store_db_test`. With a missing old schema and an original table absent from both target and old schemas, recovery returned `RECOVERY_REQUIRED` twice, retained the lock and stage data, and did not drop the stage schema. A malformed lock returned `LOCK_UNREADABLE` and remained present. The synthetic lock and stage database were removed only after those assertions passed.
- The recovery implementation was changed to check that every journaled original table remains in either the target or old schema before it drops either temporary schema. This closes the missing-old-database data-loss path.
- The startup script was then expanded to test clean startup, interrupted rollback recovery, invalid-journal startup gating, and startup after a completed recovery. That expanded run exited `1`. The wrapper did not preserve the child diagnostic; the temp evidence folder is `C:\Users\muhiu\AppData\Local\Temp\remaining-startup-test-qL0VNC`. It contains the generated `fixture.zip`, a sanitized `.failed.json` from backup fixture setup, and temporary upload directories. The exact failing assertion is therefore **NOT VERIFIED**. No recovery lock remained after the attempt.
- At final check, the existing `mysqld.exe` process PID 28664 remained, but port 3306 had no listener. Per task rules, no new server process was started. No further database-backed startup/maintenance tests were run after the expanded suite failed.

### Malicious SQL test safety review

The original `scripts/test-restore-sql-import-malicious.mjs` was not executed. Source inspection found it:

- invokes `scripts/migrate-deploy.mjs` against its target;
- hardcodes `sqlsec_unrelated_20261223_test` and `sqlsec_routine_20261223_test`, drops and recreates them, and creates tables plus a stored procedure there;
- includes crafted `CREATE USER`, `GRANT`, and `SET GLOBAL general_log` statements;
- reads `mysql.user`; and
- cleanup drops the target, both hardcoded schemas, and any schemas matching its broad `restore_*`/`sqlsec_*` patterns.

A separate `scripts/test-restore-sql-import-malicious-isolated.mjs` harness was added. It clones only `store_db_test` into a uniquely generated `_test` database, runs no migrations, and limits crafted SQL references to that same disposable target. It performs no user or global setting operations and checks the full target snapshot after each rejection. The harness was **NOT RUN** because the MariaDB port stopped listening. It removes only its uniquely generated target after all assertions pass and refuses cleanup while a recovery lock or newly created restore schema remains.

### Windows path and archive authenticity

- `scripts/test-restore-archive-validation.mjs` was extended and run with the generated archive fixture. It rejected parent traversal, absolute paths, drive paths, backslash paths, UNC paths, symlink metadata, decompression/entry limits, missing checksums, wrong format and corruption. Existing destination conflict behavior remains covered by the earlier passing P6 preflight test.
- Encoded `%2e%2e` is treated as literal text by archive/storage key mapping; no URL decode occurs in extraction key handling. The key validator test passed. This does not verify native Windows symlink/reparse races. Native symlink creation remains blocked by prior EPERM evidence and was not attempted again.
- SHA-256 checksums and table/file counts detect ordinary corruption and inconsistency against the archive’s own manifest. They do not authenticate archive origin. An editor can replace payload, manifest counts and checksum index together. If uploaded or host-side archives are not fully trusted, deployment needs an external signing/verification key flow; none is configured here.

### Latest statuses

| Item | Status | Evidence |
|---|---|---|
| Recovery missing-original guard | PASS | `node scripts/test-restore-recovery-guards.mjs --confirm-db=store_db_test`, run through a project-local dotenv wrapper; stage data and lock preserved on repeated recovery, malformed journal reported. |
| Earlier startup recovery scenarios | PASS (historical) | Three controlled interruption phases recovered on startup. This predates the latest changes to the recovery guard and expanded startup script. |
| Earlier maintenance HTTP scenarios | PASS (historical) | 503/Retry-After while restore active, 200 after successful restore, rollback and stale recovery. Not rerun after the recovery guard change because the database listener was unavailable. |
| Expanded startup recovery suite | FAIL / NOT VERIFIED | Runner exited 1; wrapper suppressed the child diagnostic. Preserve the retained temp fixture and resolve this with MariaDB available before relying on the new scenarios. |
| Isolated malicious SQL E2E harness | NOT VERIFIED | Safe test harness added, but no listener was available to run it. Original unsafe harness remains unexecuted. |
| UNC, traversal, archive symlink metadata and encoded-key checks | PASS | Archive validation test run against the temporary verified archive; encoded traversal remains literal and is not URL-decoded. |
| Archive origin authentication | NOT IMPLEMENTED | Current format has only archive-internal checksums. External signing remains a deployment requirement when sources are untrusted. |
| TypeScript/syntax/diff checks | PASS | `node --check` passed on 19 relevant scripts/modules; `tsc --noEmit`, server `tsc -p tsconfig.server.json --noEmit`, and `git diff --check` exited 0. Git printed LF/CRLF normalization notices. |

### Current deployment decision

**NOT READY FOR DEPLOYMENT.** The new recovery guard passed its isolated regression, and path validation passed its expanded archive test. The expanded startup suite failed without captured diagnostics; maintenance was not rerun after the recovery change; the isolated malicious-SQL E2E harness is unrun; and no native symlink or archive signature verification is available. The database listener is currently unavailable and was not restarted.

## Final targeted verification — 2026-12-25

This continuation supersedes the preceding statuses only for the tests listed here. The pre-existing working tree was preserved. No migration, backfill, package install, build, process-kill test, full restore matrix, commit, merge, push, or branch switch was run. Every database operation targeted `store_db_test` or a uniquely generated `sqlsafe_*_test` clone sourced read-only from `store_db_test`. `store_db` was not accessed.

### Startup failure and recovery guard

- The retained startup run had not reached a recovery assertion. The restore child exited before `IMPORT_DATABASE` because its automatic pre-restore backup found the three database-referenced media files missing from the stale `StoreConfig` root. The child exited 1 with no signal and reported `RESTORE_FAILED`; its target was not modified. The wrapper combined child stdout and stderr, so the original run did not retain separate streams.
- `scripts/test-restore-startup-recovery.mjs` now records restore child stdout, stderr, exit code, and signal separately. It prepares a temporary media root for its automatic backup and restores the prior setting only after the recovery lock clears.
- The recovery guard rejects cutover journal metadata without valid original/staged table lists. `restore-backup.mjs` carries those lists through later cutover phases so legitimate recovery keeps the identities needed by the guard.
- Recovery guard regression and the expanded startup suite passed. Startup results covered clean startup, interruption during import, after old database preservation, after database swap, ordinary rollback recovery, invalid journal gating, and startup after recovery. Order count remained 7 in each database recovery case. The startup suite was run in the prior continuation; it was not rerun in this final task.

### Malicious SQL E2E

The isolated harness was reviewed and corrected to avoid querying the global schema-name list, use only its uniquely generated disposable target plus read-only source `store_db_test`, run no migrations, and clean up only its own target after all checks pass. It does not query `mysql.user`, create users or grants, or change global settings. Failure evidence is retained.

The harness passed all four payloads. Each restore child exited 1 and the target snapshot remained unchanged:

| Payload | Rejection layer | Expected reason |
|---|---|---|
| Cross-schema `INSERT ... SELECT` | Archive SQL row-count validation | `Generated INSERT statement has no VALUES clause` |
| Qualified destination | Archive table-count validation | `INSERT has no table count declaration` |
| Unqualified `INSERT ... SELECT` | Archive SQL row-count validation | `Generated INSERT statement has no VALUES clause` |
| `ON DUPLICATE KEY UPDATE` | Restore SQL import allow-list | `Restore SQL statement is not allowed` |

For the duplicate-key case, the test adjusted the archive’s SQL byte count, row declaration, manifest counts, and checksums so archive verification passed and the SQL import allow-list itself rejected the statement. Archive-internal checksums establish consistency, not origin authenticity.

### Maintenance HTTP without process-kill tests

The production server and test now use the same extracted maintenance middleware. The targeted test uses ordinary restore completion and ordinary rollback completion; it contains no process-kill scenario.

| Scenario | During restore | After outcome |
|---|---|---|
| Successful restore | Storefront 503; API 503; `Retry-After: 60` | Storefront 200; API 200 |
| Ordinary injected rollback | Storefront 503; API 503; `Retry-After: 60` | Storefront 200; API 200 |
| Stale `RESTORE_COMPLETE` journal | Recovery finalized and lock cleared | Storefront 200; API 200 |
| Invalid stale journal | Storefront 503; API 503; `Retry-After: 60`; lock retained | Returned to 200 after the test removed its synthetic lock |

This does not reverify interrupted-process recovery. The earlier seven-scenario startup suite is reported separately above.

### Disposable media and backup completeness

- A read-only inspection of `store_db_test` found its configured local media root missing and all three referenced files absent.
- A backup attempt against that intentionally incomplete state failed closed with exactly three storage warnings and removed its partial archive.
- `scripts/test-backup-integration.mjs` passed with three fixture media files, 115 exported rows, archive verification `VERIFIED`, and tamper rejection. The fixture setup was temporary and restored the prior `StoreConfig`; the persistent `store_db_test` media configuration therefore remains incomplete.
- No storage warning was ignored and no validation was disabled.

### Security review and limits

- Backup authentication and ADMIN authorization, restore password reauthentication, cookie-mutation Origin checks, and route-level rate limiting remain supported by the earlier source review and security regression evidence. They were not re-exercised in this task.
- Backup publication verifies the partial archive before publication and uses no-clobber atomic publication, based on the earlier targeted publication tests. Restore archive path validation, checksum/count validation, SQL allow-listing, stage/original table identity checks, and recovery lock behavior remain in place.
- Local storage collection fails closed on missing/unreadable referenced files. Remote storage behavior was tested with mocks in earlier work; no live S3 provider was exercised here.
- Windows traversal and ZIP symlink metadata rejection have prior runtime coverage. Native Windows symlink/reparse race behavior remains unverified because native symlink creation previously returned `EPERM`; no permission change or retry was attempted.
- There is no archive signature. A party able to edit an archive can replace SQL, manifests, and in-archive checksums together. Before accepting archives from untrusted uploaders or host-side sources, deployment needs a documented trust policy and detached signature verification. A future design should sign a canonical manifest/checksum digest with a private key stored outside the archive, identify the signing key and algorithm in the archive, verify against explicitly trusted public keys before any extraction or database operation, and define key rotation and revocation. Signatures were not implemented here.
- Live S3, MySQL 8, ZIP64 archives above 4 GiB, native Windows symlink races, and the unrelated full application/browser suite remain unverified. The full restore failure matrix was not rerun.

### Final decision

**NOT READY FOR DEPLOYMENT.** Targeted malicious SQL, recovery-guard, startup-recovery, no-kill maintenance, and fixture backup checks have passing evidence as scoped above. Remaining blockers include absent archive-origin authentication where sources are untrusted, the persistent incomplete `store_db_test` media configuration, unverified external-provider/engine/browser behavior, and the native Windows symlink limitation. No production readiness claim is made.

## Final consolidation assessment — 2026-12-25

This section is the current deployment assessment. Earlier sections are retained as dated evidence; where an earlier status differs, use this section and the “Final targeted verification” section above. The latest continuation evidence is limited to the tests explicitly marked “yes” in the matrix. A historical pass is not a fresh pass.

### Repository scope and change handling

- Branch: `backup-system`. The pre-existing working tree had 20 modified tracked files and 12 untracked files. No changes were discarded, staged, committed, merged, pushed, or moved to another branch.
- Reviewed the backup and restore route/UI changes, backup creation and publication, archive verification and SQL import, restore cutover and rollback, recovery journal/lock and startup/maintenance paths, local/remote storage validation, relevant test scripts, and both operator runbooks.
- This consolidation changed documentation only. No application behavior or database was changed in this pass.

### Archive trust boundary

The archive’s SHA-256 index, ZIP CRCs, and manifest row/file counts detect corruption and internal inconsistency. They do not authenticate the creator: someone who can edit an archive can alter its payload and regenerate its internal checksums and counts.

At the time of this earlier consolidation section, the upload route still accepted external archives. The cPanel continuation below disables that route and requires a completed server `BackupJob` record with matching archive/content digests for production restore. This local provenance check is not a detached signature.

Smallest recommended future design: detached Ed25519 signature over a canonical manifest and checksum-index digest. The signed data should include a format version and key ID. Keep the signing private key outside the repository and archive, preferably in a secret manager or HSM. Configure restore hosts with explicitly trusted public keys and verify the signature before extraction or any database operation. Define overlapping-key rotation, compromised-key revocation, and recovery/escrow procedures. No key or signing implementation was created in this task.

### Current test coverage matrix

| Test | Exact command | Last verified result | Rerun in latest continuation? | Remaining limitation |
|---|---|---|---|---|
| Malicious SQL end-to-end | `node scripts/test-restore-sql-import-malicious-isolated.mjs --source=store_db_test` | PASS: four crafted payloads rejected; disposable target snapshot unchanged after each. | Yes | Uses a uniquely generated `_test` clone and MariaDB 10.4. Does not establish MySQL 8 or production behavior. Do not run the older `test-restore-sql-import-malicious.mjs`; its broad cleanup and unrelated schema/user operations are unsafe for this task. |
| Maintenance HTTP, no process kill | `node scripts/test-restore-maintenance-no-kill.mjs <fixture.zip> --files-dest=<temporary-files> --confirm-db=store_db_test` | PASS: 503 plus `Retry-After: 60` while restore/rollback or invalid stale journal gates traffic; 200 after ordinary completion, rollback, recovery, or removal of the test-only synthetic lock. | Yes | Exercises the middleware shared with production in an isolated harness. Does not verify forced interruption recovery. |
| Backup integration | `node scripts/test-backup-integration.mjs --database=store_db_test --confirm-db=store_db_test` | PASS: 115 rows, three fixture media files, VERIFIED archive, tamper rejection. | Yes | Temporary fixture setup; persistent `store_db_test` media configuration remains incomplete. |
| Backup from incomplete media state | `node scripts/create-backup.mjs --confirm-db=store_db_test --database=store_db_test --out <temporary-output>` | Expected failure: three storage warnings; partial archive removed. | Yes | Confirms fail-closed behavior for this test database’s stale media references, not production storage state. |
| Recovery guard | `node scripts/test-restore-recovery-guards.mjs --confirm-db=store_db_test` | PASS: repeated missing-original recovery retained lock/stage data; malformed journal retained. | No | Earlier targeted pass. Full startup/recovery matrix was not rerun in the latest continuation. |
| Startup recovery scenarios | `node scripts/test-restore-startup-recovery.mjs <fixture.zip> --files-dest=<temporary-files> --confirm-db=store_db_test` | PASS in prior continuation: seven clean, interrupted, rollback, invalid-journal and post-recovery scenarios. | No | Includes process-kill cases and was intentionally not rerun under this task’s restriction. |
| SQL import allow-list | `node scripts/test-restore-sql-allowlist.mjs` | PASS in earlier verification, including cross-schema SELECT and raw-newline rejection. | No | Unit-level parser coverage; the isolated E2E provides the latest malicious payload evidence. |
| Atomic backup publication | `node scripts/test-backup-publication.mjs` | PASS in earlier verification: verification-before-publish, interruption cleanup and collision preservation. | No | Not rerun in this consolidation. |
| Archive validation/path checks | `node scripts/test-restore-archive-validation.mjs <fixture.zip>` | PASS in earlier verification for traversal, UNC, symlink metadata, limits, missing checksums and corruption. | No | Native Windows symlink/reparse race remains unverified; prior native symlink creation returned EPERM and was not retried. |
| Security source regression | `node scripts/test-security-fixes.mjs` | PASS in earlier verification. | No | Includes source-level checks; it is not complete deployed HTTP/auth evidence, and its symlink coverage is not runtime proof. |
| Full restore failure matrix | `node scripts/test-restore-failures.mjs --case=ALL` | Historical PASS recorded in earlier audit sections. | No | Not rerun in this task; current task explicitly leaves the full matrix unverified. |
| External/provider and platform coverage | No authorized live S3, MySQL 8, >4 GiB archive, or browser-suite command was run. | NOT VERIFIED | No | Live S3, MySQL 8, ZIP64 scale, full browser suite, and native Windows symlink races remain unverified. |

### Media fixture and operator recovery

The persistent `store_db_test` configuration points to a missing local media root and three missing referenced files. Keep missing-file validation enabled. For future isolated tests, create a new temporary root with fixture files matching the disposable database’s references, update only that database’s `StoreConfig` for the test, and restore the prior test setting only after the restore lock is clear. Do not try to recover old dummy media; this is disposable test state and says nothing about production media completeness.

For any `RECOVERY_REQUIRED`, unreadable lock, or incomplete original table set, preserve the lock, journal, target, stage/old schemas, and file/object rollback evidence. Keep maintenance responses active and inspect evidence before manual recovery. Do not clear the lock to make readiness pass.

### Security review summary and evidence limits

- Source review found authenticated ADMIN checks for backup and restore routes, password reauthentication with a rate limit for restore, Origin checks for cookie-authenticated mutations, and job concurrency protection. Earlier source/security regression evidence supports these controls; they were not all freshly exercised in this final continuation.
- Backup publication verifies before publishing and uses no-clobber publication, supported by earlier targeted tests. Archive path, manifest/count, and SQL import checks are present; malicious SQL E2E was freshly exercised as listed above.
- Restore stages and verifies data before cutover, records table identities in its journal, and preserves original table data before cleanup. Recovery guard and startup tests passed in the prior continuation; the full failure matrix and forced-interruption behavior were not rerun here.
- Local media collection fails closed on missing/unreadable referenced files. Remote storage evidence is mock-based; no live S3 provider was exercised.
- Legacy CLI helpers use `MYSQL_PWD`, avoiding a password in argv but remaining visible to sufficiently privileged local process/environment inspection. This is not a complete secret boundary.
- Archive signatures do not exist. Historical `store_db` setup/migration entries elsewhere in this document describe earlier work; during this final consolidation task, `store_db` was not accessed.

### Deployment blockers and next actions

**Critical blockers**

1. Decide and enforce the archive source trust policy. If externally supplied archives can be restored, implement and deploy signature verification before extraction/database activity. Until then, restrict restore inputs to server-generated, access-controlled archives and prevent untrusted uploads from becoming eligible for restore.
2. Before deployment, verify the exact deployment engine, storage provider, authentication wiring, and restore procedure in an authorized isolated environment. Current local/mock evidence does not establish production compatibility or recovery readiness.

**Important limitations**

1. Keep `store_db_test` isolated and use fresh temporary media fixtures for tests; its persistent media references are incomplete.
2. The full restore failure matrix and process-interruption tests were not rerun in this final continuation. Native Windows symlink/reparse races, live S3, MySQL 8, ZIP64 above 4 GiB, and the full browser suite remain unverified.
3. Keep the old broad-scope malicious SQL test script out of use; use the isolated harness for future authorized test runs.

**Future enhancement**

Implement the detached-signature/key lifecycle design above if archive sources cross the protected server boundary. No additional product features are required by this audit.

### Final deployment verdict

**NOT READY FOR DEPLOYMENT**

## cPanel preparation continuation — 2026-12-25

The shared-hosting review and deployment procedure are in [cpanel-deployment.md](cpanel-deployment.md). These changes prepare the code but do not establish compatibility with a particular cPanel package.

- Added `app.js` as Passenger's default startup filename; it delegates to the existing `server.js` startup and graceful shutdown flow.
- Production startup now requires writable, absolute `UPLOADS_DIR`, `BACKUP_DIR`, and `RESTORE_STATE_DIR` paths outside the application directory. Restore journal and lock storage use the persistent `RESTORE_STATE_DIR` when configured.
- First-run onboarding requires `INITIAL_ADMIN_SETUP_TOKEN` (minimum 32 characters) and is rate limited. Remove the token from host configuration after setup.
- Disabled external archive upload. Server-created backup records now store archive and unencrypted-content SHA-256 digests; production restore and dry-run require a matching completed backup record for the configured database and recheck the source and content digests in the CLI.
- Added `RESTORE_ENABLED`; production restore defaults off and should be enabled only after the provider confirms staging privileges, disk headroom, and durable recovery storage.
- Re-establishes the selected source backup's completed provenance record after a restore, because the restored database snapshot can predate that backup's completion update.
- Declared Node `>=20.9.0` in `package.json` and the lockfile. No dependency versions changed.
- No cPanel deployment, production database operation, migration, or database-backed test was run. A newly provisioned production database and explicit authorization are required for later migration and onboarding operations.

### cPanel assessment

**READY AFTER HOSTING CONFIRMATION**. Key unresolved items are Passenger/Node app availability, Node 20.9+ selection, SSH and environment-variable injection, MySQL grants for migrations and restore staging, persistent storage and quota, and process/cron limits. Restore stays disabled until those restore-specific requirements are confirmed. No deployment success is claimed.

## Hostinger Cloud Startup managed Node.js continuation — 2026-12-25

This section supersedes the cPanel hosting target above. The current host target is Hostinger hPanel Managed Node.js; the cPanel guide is historical and not applicable. Detailed operator steps and hPanel settings are in [hostinger-deployment.md](hostinger-deployment.md).

- Reviewed the current working tree without staging, discarding, committing, merging, pushing, switching branches, installing packages, running a production build, or accessing any database. The active branch remained `backup-system`; pre-existing edits and untracked files were preserved.
- `app.js` delegates once to `server.js`. Updated its comment to describe the Hostinger entry-point use.
- Production startup now requires a valid host-provided `PORT`, no longer falls back to port 3000 or hard-codes a production loopback host, and binds using Node's default interface unless an explicit `HOST` is provided. This is source-level compatibility only; actual Hostinger `PORT` and proxy behavior remain unverified.
- Startup rejects absolute data paths containing `hbuilds` or `public_html` in addition to requiring an absolute writable path outside the application directory. The change prevents known deployment-managed locations from being used for uploads, backups, or recovery journals. It does not prove any other path persists.
- Startup failure logging redacts the configured connection URL and listed secret environment values before emitting the startup stack/message. This is source-level evidence; Hostinger log behavior was not exercised.
- Hostinger's public Node.js guide documents supported Next.js, Node versions 18/20/22/24, `npm ci` for a lockfile, versioned deployment folders, overwrite of `hbuilds` and `public_html`, and rollback to earlier deployments. It does not document a persistent writable app-data volume for this account. No storage mount was invented.
- The local runtime is Node 24.15.0. Locked Next.js, Prisma, `sharp`, TypeScript, and `@next/bundle-analyzer` package engine metadata does not exclude Node 24, and safe syntax/type checks passed under that runtime. No production build was run.
- Existing media implementation supports local files and S3-compatible object storage under a product prefix. No Hostinger Object Storage bucket was confirmed; no object credentials, paths, or endpoint were created. Backup archives and restore journals still rely on local filesystem directories.
- Hostinger's public docs do not establish whether the managed build includes and retains dev dependencies. This matters because `npm run build` invokes TypeScript and `next.config.ts` imports `@next/bundle-analyzer` from devDependencies. No dependency/lockfile changes were made; hPanel confirmation is required.
- Documented fresh-database migration uses `scripts/guarded-prisma-migrate-deploy.mjs` with exact database-name confirmation, followed by `npm run build`. This is an operator procedure only; no database or migration command was run. Scoped database user privileges and MariaDB compatibility remain untested.
- Production restore remains disabled. No cron jobs were created. Current push and abandoned-checkout intervals are best-effort timers in the web process; no standalone scheduled backup job creates trusted restore provenance.
- Updated `.env.example` to remove cPanel-specific sample paths and document unset Hostinger storage paths pending provider confirmation. Added Hostinger guide and marked cPanel/deploy-runbook guidance as historical/non-applicable.

### Hostinger check status

| Check | Status | Notes |
|---|---|---|
| Source entry/startup and assigned-port logic | TESTED AND PASSED (source review) | `app.js` loads `server.js` once; production has no hard-coded public port. Not run under hPanel. |
| Managed-path rejection | TESTED AND PASSED (source review) | The three local persistent paths reject `hbuilds` and `public_html`. Real path permissions and persistence are unverified. |
| Startup secret redaction | TESTED AND PASSED (source review) | Startup logger redacts known values/DB URLs. No live host logs inspected. |
| Hostinger framework/build/deploy facts | TESTED AND PASSED (official documentation review) | Links and scope are documented in the deployment guide. Account-specific build behavior remains unconfirmed. |
| Hostinger persistent media/backup storage | HOSTINGER CONFIRMATION REQUIRED | No durable storage location or bucket was established. |
| npm devDependencies in build/runtime | HOSTINGER CONFIRMATION REQUIRED | Hostinger docs say `npm ci` with a lockfile; they do not state whether dev dependencies are included/retained. |
| Fresh MariaDB 10.5 schema/migration grants | NOT TESTED | No database operation was run. Must use a new empty production database after authorization. |
| Reverse proxy, HTTPS cookies, onboarding and APIs | NOT TESTED | No deployment was performed. Existing one-hop proxy trust requires real host smoke verification. |
| Restore / rollback recovery on host | NOT TESTED; restore disabled | The host's scoped DB grants and durable recovery storage are unconfirmed. |
| Cron | NOT TESTED; none configured | No inspected standalone app job warranted scheduling. |

### Current Hostinger readiness decision

**NOT READY FOR HOSTINGER DEPLOYMENT.** Persistent writable storage has not been confirmed, and build dependency handling, database grants/version, and reverse-proxy behavior have not been exercised on the actual hPanel app. Keep restore disabled. Do not point production at any guessed local path.
