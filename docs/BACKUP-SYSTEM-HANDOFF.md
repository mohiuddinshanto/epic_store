# Backup, Restore & Migration System: AI Handoff File (version 2)

**Purpose.** This file lets any AI coding agent (Claude Code, Codex, Cursor, Gemini CLI, etc.) take over this project at the exact point where the last agent stopped, and **finish all remaining work completely on its own**: start the local database when it is off, run every check itself, fix every failure, and move from phase to phase without asking questions. Read it fully before touching anything. Keep it in the repo (for example `docs/BACKUP-SYSTEM-HANDOFF.md`) and keep it updated.

**How to start any new session.** Paste this single instruction to the AI:

> Read `BACKUP-SYSTEM-HANDOFF.md` (search the project for `*HANDOFF*.md`) completely, then read the progress file of the current phase, and continue the work from where it stopped, following every rule in the handoff file. You are fully autonomous: do not ask me questions and do not wait for approval. Do not stop or write a final report until every REQUIRED check of every remaining phase is PASS, unless a rule in section 4.5 lets you stop.

---

## 1. Project context

- **App:** "Epic Store", a Next.js e-commerce store platform for Bangladeshi store owners (WooCommerce-style admin panel), mostly used on mobile phones. The code is in the `store-app` folder (Windows, drive `E:`).
- **Stack:** Next.js (App Router), TypeScript, Prisma **6.19.3**, MySQL/MariaDB. Local dev database: **MariaDB 10.4.32 from XAMPP**. The production database may be MySQL 8 or MariaDB (unknown), so all SQL must work on **both MariaDB 10.4 and MySQL 8**. Do not use `JSON_TABLE`.
- **Scale target:** stores run for 5 to 6 years, 30 to 40 orders/day normally, hundreds per day in peak season, so one store can reach 100,000+ orders. A 100,000-order benchmark database exists locally (`store_db_bench`, about 1.33 million rows including about 1.08 million `OrderSearchToken` rows).
- **Admin panel UI language:** English only. No Bangla text in UI strings.
- **Storage:** Local filesystem (absolute upload folder path + public base URL) or S3-compatible Object Storage (endpoint, region, bucket, access key, secret key, public base URL).
- **Secrets stored (encrypted) in the database:** payment gateway secrets (bKash, Nagad, SSLCommerz), Meta and TikTok tokens, SMTP password, S3 keys. A restore on a new server needs the old encryption key to re-encrypt them (Phase 4).
- **Owner's statement:** the store has not been used yet; the local databases contain no data that matters, and the owner does not need manual backups of local data.

## 2. The goal (WPvivid-like system)

Build a production-ready **Full Website Backup, Restore & Migration System** inside the existing project:

- Full backup of the database and all uploaded files (Local or S3) as one verified, portable archive.
- Restore on the same or another server, with validation, automatic pre-restore backup, staged database swap, and automatic rollback on any failure.
- Migration between providers: Local to Local, Local to S3, S3 to Local, S3 to S3, with a different path, bucket, endpoint, prefix or domain at the destination.
- Safe handling of domain/URL changes and encrypted secrets.
- Admin dashboard UI, security hardening and audit logging.
- Never report success for an incomplete backup or restore; no fake progress.

**Status table. Update it (and commit) whenever a phase is verified.**

| Phase | Scope | Status |
|---|---|---|
| 0 | Analysis and plan (`docs/backup-system-plan.md`) | DONE |
| 1 | Backup engine: database export, local files, ZIP, manifest, checksums, `verify-backup` | DONE and verified |
| 2 | Restore (local storage): validation, pre-restore backup, staged swap, rollback, lock, maintenance mode | DONE and verified |
| 3 | S3 provider + chosen-destination restore + cross-provider migration + journal rollback | DONE and verified |
| 4 | Domain/URL rewrite and encrypted-secret handling | DONE and verified |
| 5 | Admin UI, API routes, security hardening, audit log, job state, optional archive encryption | DONE and verified |
| 6 | Final audit, end-to-end drill, documentation | DONE; required checks pass, external scenarios listed in section 9 |

## 3. Repository and git state

- **Branch:** `backup-system`. Never merge it. Never force-push. Commit after every completed item.
- **Known commits (oldest to newest):** Phase 1 verified `7f68aa8`; Phase 2 verified `aafb220`; Phase 3 provider/S3-backup `38fb774`; restore destination work `eceb214`; guard/journal/retry `80149749`; M1 to M4 migration fix `5b14bfa`; outage checkpoint `687bafe`; fail-fast probe and first handoff file `bee7808`. **Run `git log --oneline -15` and trust git over this list.**
- **Existing building blocks (reuse; never duplicate or rewrite working code):**
  - `scripts/create-backup.mjs`, `scripts/restore-backup.mjs`, the `verify-backup` CLI
  - `scripts/lib/backup-archive.mjs` (ZIP writing with `yazl`, reading with `yauzl`, checksums, limits)
  - `scripts/lib/storage-provider.mjs` (`LocalStorageProvider`, `S3StorageProvider`), `scripts/lib/storage-migration.mjs`, `scripts/lib/restore-storage.mjs`, `scripts/lib/restore-lock.cjs`
  - `api/lib/storage.ts` (storage URL handling with configurable S3 prefix and addressing style), `api/server.ts` (maintenance responses, startup stale-restore recovery)
  - `scripts/guarded-prisma-migrate-deploy.mjs` and the shared test-database guard
  - `scripts/verify-phase3.mjs` (runner started, with the fail-fast probe)
  - Restore journals live in `backups/restore-journals/` (no secrets inside)
  - Docs: `docs/backup-system-plan.md`, `docs/restore-runbook.md`, `docs/deploy-runbook.md`, `docs/dev-environment-notes.md`, `docs/phase3-progress.md`
- **Never commit:** `backups/`, `.env`, any file containing secrets.

## 4. Rules (mandatory for every session and every phase)

### 4.1 Data safety
1. **Never run anything against the database `store_db`** (the app's local database), except the single exception in section 4.3.3 (empty-schema rebuild after a MariaDB data-folder rebuild). All tests, seeds, benchmarks and restores use disposable databases whose names end in `_test` or `_bench` (for example `store_db_test`, `store_db_phase1_test`, `store_db_bench`, `store_db_bench_20k`, `phase3_verify_test`).
2. On the **local** MariaDB you may drop, recreate or reset any local test database or table when it helps. This permission never extends to a remote or production database.
3. Keep every `--confirm-db=<name>` guard exactly as built. Every script that writes prints the target host and database name (no passwords) and requires a matching `--confirm-db=<name>`, otherwise it exits doing nothing. Seed, test and benchmark scripts refuse any name not ending in `_test` or `_bench`. The shared test guard refuses to run tests whose effective `DATABASE_URL` does not end in `_test`/`_bench`. **Always set `DATABASE_URL` to a disposable database before running any test, browser suite or script** (the `.env` default points to `store_db`; this caused near-misses).
4. Never delete existing data before the new data is validated. Restore must be rollback-safe.

### 4.2 Secrets
5. Never print or store secrets (database password, S3 keys, encryption keys, tokens) in logs, reports, archives, journals, progress files or git. Search for them as part of verification.
6. Never use real S3 credentials; the owner will not provide any. Test S3 with a local emulator (a local MinIO binary if obtainable, otherwise the in-process mock/test server). Always state which results came from an emulator or mock.

### 4.3 Environment (Windows) and MariaDB

**Windows and npm gotchas (they cost many hours before):**
1. **Never run plain `npm install`, `npm ci`, `npm run build`, `npm run prisma:generate`**, or anything that triggers `prisma generate` through npm. The root `package.json` has `"postinstall": "prisma generate"` and `build` runs `prisma generate`; on this machine that fails with `EPERM: operation not permitted, rename ... query_engine-windows.dll.node.tmp`. If installs are truly necessary: `npm ci --ignore-scripts` or `npm install --ignore-scripts <package>@<exact version>` (a version at least two weeks old, reported).
2. **Run the Prisma CLI only as** `node node_modules\prisma\build\index.js <command>`. Never `npx prisma ...` (it tries to download Prisma 8; the `.bin` shortcut may be missing).
3. **Never upgrade Prisma (stay on 6.19.3)** or any package. Never `npm audit fix`, especially never `--force`.
4. **Never delete `node_modules\.prisma`.** If the Prisma client breaks, see 4.5 (EPERM).
5. You may stop leftover **project** Node processes by exact ProcessId after logging them (command line containing the project folder, or `next dev`, `prisma studio`, `tsx`, `nodemon`, `esbuild`, `api/server`). Never stop your own process chain (walk up from `$PID`), the editor, browsers, antivirus, or any Windows system process. Stop every process you start when you finish (**exception: MariaDB, which you leave running**).
6. Long commands: run them in the background writing to a log file and poll the log; the 15-minute rule applies to a step that makes no progress, not to a healthy long run (a 100k-order restore takes about 4 to 5 minutes).

**MariaDB: you manage it yourself (this replaces the old rule that said never to start it).** The owner will not start it for you. Build `scripts/ensure-mariadb.mjs` (Phase 3, step 0) implementing the ladder below, call it at the start of every session, at the start of every runner, before every long check, and whenever a connection error `ECONNREFUSED` appears mid-run; after it brings the database back, re-run the interrupted check from scratch. Ladder:

- **L0 Discover and probe.** Find the XAMPP root: the path of a running `mysqld.exe` (`Get-CimInstance Win32_Process`), else `xampp\mysql\bin\mysqld.exe` on `C:`, `D:`, `E:` (and `xampp-control.exe`'s folder). Probe port 3306 with a short TCP connect and a read-only `SELECT 1` on a `_test` database (connect timeout 3 seconds). If it answers, you are done (never stop or restart a healthy instance).
- **L1 Hung instance.** If a XAMPP `mysqld.exe` process (path inside `xampp\mysql\bin`) exists but the port does not answer for 60 seconds, stop that exact PID, then go to L2. Never stop a MariaDB that answers.
- **L2 Start it** the way the XAMPP Control Panel does: `Start-Process -FilePath "<xampp>\mysql\bin\mysqld.exe" -ArgumentList "--defaults-file=<xampp>\mysql\bin\my.ini","--standalone","--console" -WindowStyle Hidden`, with output redirected to a log file in the temp folder, detached so it survives your process. Do not use the `.bat` files (they run in the foreground). Never edit `my.ini`, never install or change Windows services.
- **L3 Wait and verify.** Poll the port for up to 60 seconds, then run the `SELECT 1` probe. If OK, continue working.
- **L4 Port conflict.** If port 3306 is held by a process that is not the XAMPP `mysqld.exe` (for example a Windows MySQL service), do not touch it. Write the finding (process name and PID) in the progress file and stop (a legitimate stop reason, section 4.5).
- **L5 Start fails.** Read the last 60 lines of the XAMPP error log (`<xampp>\mysql\data\mysql_error.log` or `*.err`), classify, and record the (secret-free) excerpt in the progress file. For InnoDB crash-recovery or "doesn't exist in engine" errors, retry once each with `--innodb-force-recovery=1`, then `2`, then `3` passed as a command-line argument (never edit config). If it starts, it is read-only-ish and the data is disposable, so go straight to L6 to rebuild cleanly.
- **L6 Rebuild the local data folder.** The owner has confirmed the local data does not matter. Only inside the XAMPP MySQL folder: make sure MariaDB is not running; **rename** (never delete) `<xampp>\mysql\data` to `data_broken_<yyyyMMdd-HHmmss>`; create a fresh `data` folder by copying the contents of `<xampp>\mysql\backup` (the default system schemas that XAMPP ships); start with L2/L3. Because the default `mysql` grant table has no project user, connect locally as `root` with the XAMPP default empty password (do not change the root password, `my.ini`, Windows services, or `.env`) and recreate the user and password expected by `.env`'s `DATABASE_URL` (read from the file, never printed or logged) for hosts `localhost` and `127.0.0.1`, with `ALL PRIVILEGES` on `store_db`, `store_db_test`, `store_db_bench`, `store_db_bench_20k`, `store_db_phase1_test`, `phase3_verify_test`, and any `*_test`/`*_bench`/`restore_stage_*`/`restore_old_*` database. Then recreate what you need: `store_db_bench` (re-run the existing fast bulk seed, which takes a few minutes), and the app's `store_db` as an **empty schema only** through `scripts/guarded-prisma-migrate-deploy.mjs` with `--confirm-db=store_db` (this is the one allowed touch of `store_db`; never write data into it). Test databases are recreated by the runners. Record the broken folder's path in the progress file so the owner can delete it later. If L6 also fails, write the evidence in the progress file and stop.
- Leave MariaDB running when you finish. Never stop or restart it while it is healthy. Never touch anything outside the XAMPP MySQL folder.

**Prisma generate needed (only if a phase changes `prisma/schema.prisma`, expected in Phase 5):** stop the project processes (4.3.5), then run `node node_modules\prisma\build\index.js generate` once. If it succeeds, verify with `node -e "require('@prisma/client'); console.log('ok')"`. If it fails with EPERM, stop (4.5). Never delete `node_modules\.prisma` and never loop on retries.

### 4.4 Engineering
7. SQL must work on MariaDB 10.4 and MySQL 8 (recursive CTEs, JSON extraction, `INSERT IGNORE`, joins, grouped aggregates, `RENAME TABLE`, consistent snapshots are fine; no `JSON_TABLE`). Say what could not be run on MySQL 8.
8. Stream everything (flat memory). Baseline for comparison: backup about 96 MiB and restore about 95 MiB peak RSS on the 100k-order database with `--max-old-space-size=64`.
9. No placeholder code, no fake success, no fake progress. Do not weaken, delete or skip a test to make it pass; find the cause and fix the product code (unless the test is provably wrong, and then say why in the progress file).
10. Follow the existing code style and design system. UI text in English only. Do not change unrelated features.
11. A backup or restore that is incomplete is marked failed, exits non-zero, and cleans up partial files.
12. **Never claim a check is verified unless you ran it and saw it pass.**

### 4.5 Autonomy and the only reasons to stop
You are fully autonomous. Do not ask the owner questions; do not wait for approval between steps or phases. When something is ambiguous choose the safest option consistent with the plan, and record the decision with its reason under "Decisions" in the progress file. When a phase is fully verified, update the status table in this file, commit, and start the next phase immediately.

You may stop early ONLY for: (a) the MariaDB ladder in 4.3 failed at L4 or L6, (b) a Windows EPERM error, (c) your budget, context or usage limit is running out, (d) a step with no progress for about 15 minutes. In every case: commit, update the progress file with the exact next step (and the evidence), and say: `Phase N NOT finished; continue from docs/phaseN-progress.md`.

On **EPERM**: stop. The owner will close the editor and all terminals, restart the PC if needed, and run `node node_modules\prisma\build\index.js generate` himself, then start a new session.

### 4.6 Progress file protocol (so any AI can resume)
- Each phase has `docs/phaseN-progress.md`: every REQUIRED check ID with status (TODO / PASS / FAIL), the exact command that proves it, the last evidence line (numbers, hashes, timings), the commit hash, and a "Decisions" section.
- At the start of every run read it first; update and commit it after EVERY completed check or fix.
- Each phase has one automated runner `scripts/verify-phaseN.mjs` with npm script `verify:phaseN` (no lifecycle hooks). It runs all required checks on fresh disposable `_test` databases and temp folders, starts and stops its own emulator and app server, prints a table (ID, name, PASS/FAIL, evidence), writes `backups/verify-phaseN-result.json` (git-ignored), supports `--only <ID,...>` and `--skip-slow`, exits non-zero on any failure, and begins by calling `scripts/ensure-mariadb.mjs`.
- Keep outputs concise to save budget; commit often.

### 4.7 Self-verification discipline (you check your own work)
1. After a fix, re-run the failing check with `--only`; when all pass individually, run the whole runner from scratch on fresh databases.
2. Run the critical checks (backup and verify, restore rollback, failure injection, maintenance mode) **three times in a row** to detect flakiness; all three must pass.
3. At the end of each phase do a "fresh-eyes audit": re-read the phase requirements in this file line by line and tick each one against a piece of evidence; anything without evidence is not done.
4. Before declaring a phase verified: `git status` clean, no leftover processes (except MariaDB), no leftover temp folders or throw-away databases (drop disposable `_test` databases created by runners; keep `store_db_bench`, `store_db_bench_20k`), secret scan done (G1).
5. At the very end, build `scripts/verify-all.mjs` (npm script `verify:all`) that runs the runners of Phases 1 to 5 plus Q1 and prints one table; the last run must be all PASS.

### 4.8 Final report format (only when the phase is fully PASS)
1) What was built or fixed in this run, 2) files changed, 3) the full check table with evidence (copied from the runner output), 4) the allowed NOT VERIFIED list, 5) known limitations, 6) new dependencies (if any) with versions and audit results, 7) commit hash. Then say exactly: `Phase N verified. Ready for Phase N+1`. If anything required is FAIL or NOT VERIFIED, say so at the top and do NOT write that sentence. After Phase 6, give the final status exactly as in section 9.

## 5. What the owner may still have to do (kept to a minimum)

- Start the AI session with the instruction at the top of this file. Nothing else is needed for MariaDB (you manage it, 4.3).
- Only if EPERM appears: close the editor and all terminals, restart the PC, and BEFORE opening anything run, from `E:\Mohiuddin\Programimg hero\Vibe Code\Woocommerce\store-app`: `node node_modules\prisma\build\index.js generate` then `node -e "require('@prisma/client'); console.log('ok')"` (must print `ok`).
- If `node_modules\.bin` shortcuts are missing: `npm ci --ignore-scripts`, then the generate command above.
- Optional comfort: keep the PC from sleeping during long runs; keep the XAMPP Control Panel open.
- Before touching a real server database (after this project): take a manual backup stored outside the PC, test on a `_test` copy on the server first, run during low traffic, and read the database name on screen before every command (`--confirm-db`).

## 6. Phase 3: current state and what remains

**Goal.** S3 provider, backup of S3-mode stores, restore with a chosen destination (Local or S3), cross-provider migration, object-journal rollback, storage-settings cutover after verification.

**Done and verified so far.**
- Storage providers (Local, S3): paginated listing of 2,500 objects, prefix isolation, 50 MiB multipart streaming with flat memory, retries (HTTP 500, connection reset, timeout), SHA-256 verification.
- S3-mode backup (objects under the configured prefix archived; archive verification checks remote object count and bytes).
- Restore CLI: `--storage-dest local|s3`, `--files-dest`, S3 endpoint/region/bucket/prefix options (credentials only from environment variables or an interactive prompt), `--public-base-url`, `--on-conflict abort|skip-identical|overwrite`; preflight, collision checks, journal rollback, stale-lock recovery that replays the journal, storage settings encrypted into the staging database and cut over with the table swap.
- Guards: test-database guard, `--confirm-db`, journal in `backups/restore-journals/`.
- **M1 to M4** passed on disposable clones earlier (Local to Local, Local to S3, S3 to Local, S3 to S3: table counts, destination settings, app boot, restored image HTTP 200). An S3-to-Local object-placement bug found by M3 is fixed and committed.
- **W1** (Windows ACLs on journal files) passed earlier.
- Stale-restore recovery at app start (kills at import, after old-DB preservation, and after swap recovered to a consistent state).
- Fail-fast `SELECT 1` probe added to `scripts/verify-phase3.mjs` (exits before any clone or check when the database is unreachable).

**Previous blocker.** MariaDB was not running, and the old rules forbade starting it. Now you start it yourself (4.3).

**Step 0 for the next run:** build `scripts/ensure-mariadb.mjs`, make the runner call it instead of only probing, prove it (stop MariaDB cleanly through the XAMPP binaries only for this test, or simulate a down port with a closed port setting, then show that the script brings it back and the probe passes), commit.

### Phase 3 REQUIRED checks (status lives in `docs/phase3-progress.md`)

| ID | Check |
|---|---|
| M1 to M4 | Restore CLI migration matrix end to end: Local to Local, Local to S3, S3 to Local, S3 to S3 (different bucket or prefix): SHA-256 of every file/object equals the source; per-table row counts match; restored app boots; storage settings point to the new destination; restored image HTTP 200 from the new destination (re-prove through the runner) |
| P1 to P7 | Preflight failures cause ZERO changes (compare database counts, storage listings and settings before and after): missing credentials, wrong bucket, unreachable endpoint, unwritable destination, destination outside the allow-list, key collision with `abort`, and `skip-identical` and `overwrite` behaviors |
| F1 to F4 | Failure injection with journal rollback: fail (a) during object writes, (b) after objects written but before the database swap, (c) after the swap but before settings cutover, (d) kill the process at each point, then start the app and let recovery run. After each: database and settings as before, objects created by this restore removed, pre-existing and overwritten objects intact, maintenance flag cleared, app works |
| D1 | `--dry-run` for every combination changes nothing |
| S1 | Storage settings update only after verification (evidence from F1 to F4) |
| L1 | Concurrent restore blocked; stale lock from a killed restore recovered |
| A1 | Malicious and corrupt archives rejected before any change (traversal, absolute and drive paths, backslashes, symlink, compression ratio, entry and size limits, missing checksums, wrong format version, schema-version mismatch) |
| T1 | Maintenance mode: HTTP 503 with `Retry-After` during restore; cleared after success, failure and kill |
| W1 | Windows ACLs: with `icacls`, restore-journal files and folders are not readable by other users beyond owner, SYSTEM and Administrators (already PASS; re-prove through the runner) |
| G1 | Secret scan of every log, report, archive, journal and progress file for test S3 keys and the database password: zero matches |
| X1 | 100,000-order database: backup and restore (Local to Local; Local to S3 on the emulator if within the limit), flat memory (backup about 96 MiB, restore about 95 MiB), times per phase |
| R1 | Regression of Phases 1 and 2: seeded backup, verify, tamper (a flipped byte must FAIL verification), interruption cleanup, confirmation guards, rollback, malicious archives, memory, app boot against a restored database |
| Q1 | `npx tsc --noEmit`, `npx tsc -p tsconfig.server.json --noEmit`, lint (0 errors), unit and API tests on `_test` databases, browser suites (Orders, Products, Overview, Admin navigation, PWA) twice each |

**Order of work:** (0) `ensure-mariadb.mjs`; (1) finish `scripts/verify-phase3.mjs` and re-prove M1 to M4 and W1 through it; (2) P1 to P7, F1 to F4, D1, S1, L1, A1, T1, G1; (3) X1 and R1; (4) Q1; (5) one full from-scratch run of `verify:phase3` plus the three-times flakiness runs (4.7), then the fresh-eyes audit.

**Allowed to stay NOT VERIFIED (state once, do not try):** real S3 with real credentials, MySQL 8, ZIP64 above 4 GB. Everything else is REQUIRED.

**Known limitation carried forward.** Absolute media URLs already stored in database records point to the old location until Phase 4. Newly generated URLs follow the restored storage settings.

## 7. Phase 4: domain/URL migration and encrypted secrets

Create `docs/phase4-progress.md` and `scripts/verify-phase4.mjs`; follow section 4.

Build:
1. **URL rewriting** based on the inventory in `docs/backup-system-plan.md` (every column or JSON field that stores an absolute URL or path). No blind global replace: match the old base URL only as an exact prefix on a URL boundary; rewrite JSON structurally; leave external URLs and look-alike domains untouched (`example.com.evil.com`, `notexample.com`); handle http to https and trailing slashes; idempotent; `--dry-run` reports counts per table, column and rule without writing. Apply it inside the restore transaction or staging area so the Phase 2 and 3 rollback covers it.
2. **Encrypted secrets.** The old encryption key is supplied securely at restore time (environment variable or prompt; never a command-line argument; never stored); values are decrypted and re-encrypted with the new server's key. Missing or wrong old key: fail cleanly with the database unchanged (or mark the settings "needs re-entry" if the plan chose that). Never write half-converted secrets.
3. **Post-restore handling.** Invalidate old sessions as the plan decided; warn that push subscriptions may stop if the VAPID keys differ; generate a post-restore checklist file (callback URLs for bKash, Nagad, SSLCommerz; Meta and TikTok domain verification; Google Search Console; DNS/HTTPS).

REQUIRED checks:
- U1: fixture with the old domain in product images, category images, banners, settings and JSON fields; after restore with a new domain every intended field is rewritten (counts per column).
- U2: external URLs and look-alike domains untouched.
- U3: a second run changes 0 rows; `--dry-run` writes nothing.
- U4: with the correct old key each secret type decrypts and re-encrypts correctly (compare to known test plaintext without printing it); with a wrong or missing key restore fails cleanly and the database is unchanged.
- U5: restored image URLs return HTTP 200 from a local test server for a domain change and for a storage-path change.
- U6: old sessions invalidated as designed; post-restore checklist generated with the callback URLs found in the settings.
- G1: no plaintext secrets or keys in logs, reports, archives, journals.
- R1/Q1: regression of Phases 1 to 3 and the typecheck, lint, tests and browser suites.

## 8. Phase 5: admin UI, API routes, security

Create `docs/phase5-progress.md` and `scripts/verify-phase5.mjs`; follow section 4. **This phase needs a Prisma schema change** (an additive job-state table): apply the migration only to `_test` databases through the guarded helper, regenerate the client per the "Prisma generate needed" paragraph in 4.3, and write the production steps into the runbook.

Build:
1. **API routes** (for example `/api/admin/backups/...`): create backup, list, details, authenticated streaming download, delete, validate archive, restore, job status. **Administrator only** (staff and anonymous refused); rate limiting; input validation; no user-controlled filesystem paths (destinations must match the configured allow-list).
2. **Job state** persisted in the database (queued, running, completed, failed, interrupted) with real per-phase progress; on server start stale "running" jobs are marked interrupted and temp files cleaned; only one backup or restore at a time.
3. **Backup dashboard:** Create Full Backup, live progress, status, size, date, database and storage info, history, integrity badge, errors, download, delete with confirmation.
4. **Restore interface:** choose a server-side backup or upload an archive (sensible size limit, streamed or chunked; very large archives must use the server-side path, and the UI must say so); manifest preview; destination storage (Local path or S3); domain change; old encryption key input (never stored); "Validate" first with the dry-run result; explicit typed confirmation (database name or the word RESTORE) before the destructive step; progress from real job state; clear distinction between backup/restore in progress, completed and failed. Mobile first, follow the existing admin design system, English text only.
5. **Optional archive encryption:** passphrase-based, streaming (AES-256-GCM with a scrypt-derived key); the passphrase is never stored or logged; a wrong passphrase fails before any change.
6. **Audit log:** every backup, download, delete, validate and restore (success or failure) goes into the existing Activity Log with the admin identity and no secrets. Safe download headers; no guessable public URLs; temp files always cleaned.

REQUIRED checks:
- UI1: unauthenticated 401, staff 403, administrator success, on every route.
- UI2: path traversal in API parameters and destinations outside the allow-list rejected.
- UI3: invalid, corrupted and malicious archives rejected with clear UI messages and no data change.
- UI4: kill the server during a backup; after restart the job shows interrupted or failed and temp files are cleaned.
- UI5: concurrent backup or restore requests blocked with a clear message.
- UI6: encrypted backup: the correct passphrase restores; a wrong passphrase fails before any change; plaintext is absent from the encrypted archive.
- UI7: audit rows exist for each action; API responses, logs and audit rows contain no secrets.
- UI8: rate limiting demonstrated.
- UI9: full flow in a real browser on a `_test` database at 375, 768 and 1280 px (create backup, real progress, download, validate, restore, app works afterwards), screenshots saved; if no browser can run, mark NOT VERIFIED.
- R1/Q1: regression of Phases 1 to 4 plus typecheck, lint, unit/API tests and browser suites.

## 9. Phase 6: final audit and documentation

No new features: verify, fix defects, document.
1. **End-to-end drill:** full backup of `store_db_bench` (100,000 orders) in Local mode, restore into a brand-new `_test` database and a brand-new storage folder with a different absolute path and a different domain; compare per-table row counts, sampled rows, every file checksum, rewritten URLs, secrets decrypting, and the app working (dashboard, orders list, search, product images, admin login). Repeat for the S3 scenarios (emulator or mock), Local to S3 and S3 to Local.
2. Re-run every check of Phases 1 to 5 via `verify:all`, the production build steps without the npm lifecycle (`npm run build:api` and `node node_modules\next\dist\bin\next build`; never `npm run build`), and all automated tests.
3. Review the whole branch diff for debug code, hardcoded paths or credentials, secrets in logs, missing input validation, unauthorised routes, temp files not cleaned, and changes to unrelated features. Fix findings.
4. Write `docs/backup-restore-runbook.md`: environment variables, server requirements (disk, memory, permissions, `mysqldump` optional), exact production steps (backup first, guarded `prisma migrate deploy` with `--confirm-db`, restore, post-restore checklist), step-by-step migration to a new server, rollback, scheduling backups, troubleshooting, and a short plain-language section for store owners.
5. Review the 11 existing `npm audit` advisories (6 moderate, 5 high, in Prisma's `@prisma/config`, `deepmerge-ts`, `effect`, `prisma`; Next's `postcss`; and `eslint`, `file-entry-cache`, `flat-cache`, `glob`, `rimraf`); apply only non-breaking fixes, only if all tests still pass. Never `--force`.
6. List known limitations (real S3, MySQL 8 if not run, ZIP64, anything else unverified).

Final status must be exactly one of: "Fully implemented and verified", "Implemented with some unverified scenarios" (list them), "Partially implemented", or "Blocked" (state why).
### Final verification result (2026-12-22)

**Implemented with some unverified scenarios.** The Phase 6 runner completed a fresh `verify:all` run successfully; Phase 6 checks E1, E2, B1, A1 and V1 are PASS in `docs/phase6-progress.md`. E1 completed three consecutive Local 100,000-order backup/restore drills (33 tables, 1,598,662 rows matched each run; archives about 29.16 MB; backup peak RSS about 91–93 MiB; restore peak RSS about 102–118 MiB). V1 reran all Phase 1–5 suites successfully.

Not verified: real S3 service and credentials (the migration matrix uses the in-process emulator), MySQL 8 (local SQL verification used MariaDB 10.4), and ZIP64 archives or individual entries above 4 GB. `npm audit` reported 7 advisories (1 moderate, 6 high, 0 critical) across `@prisma/config`, `deepmerge-ts`, `effect`, `mysql2`, `next`, `postcss`, and `prisma`; all versions match the baseline lockfile and no new packages were added. Per the no-upgrade rule, none were changed. The damaged XAMPP data directory was preserved at `C:\xampp\mysql\data_broken_20261222-164317`; only disposable databases were rebuilt or seeded during verification, and `store_db` was not accessed.

## 10. Quick reference

**Fail-fast health probe (read-only; set `DATABASE_URL` to a `_test` database first):**
```
node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();p.\$queryRaw\`SELECT 1\`.then(()=>{console.log('db ok');process.exit(0)}).catch(e=>{console.error('db unreachable');process.exit(2)})"
```

**Safe command patterns on this machine:**

| Need | Use | Never |
|---|---|---|
| Prisma generate / CLI | `node node_modules\prisma\build\index.js generate` | `npx prisma ...`, `npm run prisma:generate`, `npm run build` |
| Install dependencies | `npm ci --ignore-scripts` | `npm install`, `npm audit fix --force`, upgrading Prisma |
| Production build check | `npm run build:api` + `node node_modules\next\dist\bin\next build` | `npm run build` |
| Tests | with `DATABASE_URL` pointing to a `_test` database plus the matching `--confirm-db` | the `.env` default (`store_db`) |
| Large database clean-up | `DROP DATABASE` | row-by-row or cascading deletes (very slow) |
| MariaDB down | `scripts/ensure-mariadb.mjs` (ladder in 4.3) | editing `my.ini`, installing services, stopping a healthy instance |

**Done means:** the runner for the phase prints every REQUIRED check as PASS (including three consecutive clean runs of the critical checks), the progress file says so, the fresh-eyes audit is complete, everything is committed on `backup-system`, and the final report ends with `Phase N verified. Ready for Phase N+1`. The whole project is done when `verify:all` is all PASS and the Phase 6 final status is given.