# Backup, Restore & Migration System: AI Handoff File

**Purpose.** This file lets any AI coding agent (Claude Code, Codex, Cursor, Gemini, etc.) continue this project from exactly where the last agent stopped, with no other context. Read it fully before touching anything. Copy it into the repo as `docs/BACKUP-SYSTEM-HANDOFF.md` and keep it updated.

**How to start any new session:** paste this single instruction to the AI:

> Read `docs/BACKUP-SYSTEM-HANDOFF.md` completely, then read `docs/phase3-progress.md` (or the progress file of the current phase), and continue the work from where it stopped, following every rule in the handoff file. Do not stop or write a final report until every REQUIRED check of the current phase is PASS, unless a rule in section 4 lets you stop.

---

## 1. Project context

- **App:** "Epic Store", a Next.js e-commerce store platform for Bangladeshi store owners (WooCommerce-style admin panel). Mostly used on mobile phones. Code lives in the `store-app` folder (Windows, drive `E:`).
- **Stack:** Next.js (App Router), TypeScript, Prisma **6.19.3**, MySQL/MariaDB. Local dev database is **MariaDB 10.4.32 (XAMPP)**. The production server's database may be MySQL 8 or MariaDB (unknown yet), so all SQL must work on **both MariaDB 10.4 and MySQL 8**. Do not use `JSON_TABLE`.
- **Scale target:** stores run for 5 to 6 years, 30 to 40 orders/day normally, hundreds per day in peak season. One store can reach 100,000+ orders. A 100,000-order benchmark database exists locally (`store_db_bench`, about 1.33 million rows including about 1.08 million `OrderSearchToken` rows).
- **Admin panel UI language:** English only. No Bangla text in UI strings.
- **Storage:** the app supports Local filesystem storage (absolute upload folder path + public base URL) and S3-compatible Object Storage (endpoint, region, bucket, access key, secret key, public base URL).
- **Secrets stored (encrypted) in the database:** payment gateway secrets (bKash, Nagad, SSLCommerz), Meta and TikTok tokens, SMTP password, S3 keys. A restore on a new server needs the old encryption key to re-encrypt them (Phase 4).

## 2. The goal (WPvivid-like system)

Build a production-ready **Full Website Backup, Restore & Migration System** inside the existing project:

- Full backup of the database and all uploaded files (Local or S3), as one verified, portable archive.
- Restore on the same or another server, with validation, automatic pre-restore backup, staged database swap, and automatic rollback on any failure.
- Migration between providers: Local to Local, Local to S3, S3 to Local, S3 to S3, with a different path, bucket, endpoint, prefix or domain at the destination.
- Safe handling of domain/URL changes and encrypted secrets.
- Admin dashboard UI, security hardening and audit logging.
- Never report success for an incomplete backup or restore; no fake progress.

Phases:

| Phase | Scope | Status |
|---|---|---|
| 0 | Analysis and plan (`docs/backup-system-plan.md`) | DONE |
| 1 | Backup engine: database export, local file backup, ZIP, manifest, checksums, `verify-backup` | DONE and verified |
| 2 | Restore (local storage): validation, pre-restore backup, staged swap, rollback, lock, maintenance mode | DONE and verified |
| 3 | S3 provider + chosen-destination restore + cross-provider migration + journal rollback | **IN PROGRESS** (see section 6) |
| 4 | Domain/URL rewrite and encrypted-secret handling | TODO |
| 5 | Admin UI, API routes, security hardening, audit log, job state, optional archive encryption | TODO |
| 6 | Final audit, end-to-end drill, documentation | TODO |

## 3. Repository and git state

- **Branch:** `backup-system`. Never merge it. Never force-push. Commit after every completed item.
- **Known commits (newest last):** Phase 1 verified `7f68aa8`; Phase 2 verified `aafb220`; Phase 3 provider/S3-backup work `38fb774`; restore-destination work `eceb214`; guard/journal/retry work `80149749`; M1 to M4 migration fix `5b14bfa`; MariaDB-outage checkpoint `687bafe`. Run `git log --oneline -15` to see the real latest state; trust git over this list.
- **Existing building blocks (reuse them, never duplicate or rewrite working code):**
  - `scripts/create-backup.mjs`, `scripts/restore-backup.mjs`, `verify-backup` CLI
  - `scripts/lib/backup-archive.mjs` (ZIP writing with `yazl`, reading with `yauzl`, checksums, limits)
  - `scripts/lib/storage-provider.mjs` (`LocalStorageProvider`, `S3StorageProvider`), `scripts/lib/storage-migration.mjs`, `scripts/lib/restore-storage.mjs`, `scripts/lib/restore-lock.cjs`
  - `api/lib/storage.ts` (app storage URL handling with configurable S3 prefix and addressing style), `api/server.ts` (maintenance responses, startup stale-restore recovery)
  - Guarded helpers: `scripts/guarded-prisma-migrate-deploy.mjs` and the shared test-database guard
  - Restore journals live in `backups/restore-journals/` (no secrets inside)
  - Docs: `docs/backup-system-plan.md`, `docs/restore-runbook.md`, `docs/deploy-runbook.md`, `docs/dev-environment-notes.md`
- **Never commit:** `backups/`, `.env`, any file containing secrets.

## 4. Rules (these are mandatory for every session and every phase)

### 4.1 Data safety
1. **Never run anything against the database `store_db` except where the owner explicitly says so.** All tests, seeds, benchmarks and restores use disposable databases whose names end in `_test` or `_bench` (examples: `store_db_test`, `store_db_phase1_test`, `store_db_bench`, `store_db_bench_20k`).
2. The owner says the local databases contain no important data (the store has not been used yet). On the **local** MariaDB you may drop, recreate or reset any local database or table when it helps. This permission does NOT extend to any remote or production database.
3. Keep every `--confirm-db=<name>` guard exactly as built. Every script that writes must print the target host and database name (no passwords) and require a matching `--confirm-db=<name>`, otherwise it exits doing nothing. Seed, test and benchmark scripts refuse any name that does not end in `_test` or `_bench`. A shared test guard refuses to run tests whose effective `DATABASE_URL` does not end in `_test`/`_bench`. Always set `DATABASE_URL` to a disposable database before running a test, browser suite or script (the `.env` default points to `store_db`; this caused near-misses).
4. Never delete existing data before the new data is validated. Restore must be rollback-safe.

### 4.2 Secrets
5. Never print or store secrets (DB password, S3 keys, encryption keys, tokens) in logs, reports, archives, journals, progress files or git. Search for them as part of verification.
6. Never use real S3 credentials; the owner will not provide any. Test S3 with a local emulator (a local MinIO binary if obtainable, otherwise the in-process mock/test server). Always state which results came from an emulator or mock.

### 4.3 Environment (Windows) gotchas. These caused many lost hours
7. **Never run plain `npm install`, `npm ci`, `npm run build`, `npm run prisma:generate`**, or anything that triggers `prisma generate` through npm. The root `package.json` has `"postinstall": "prisma generate"` and `build` runs `prisma generate`; on this Windows machine that fails with `EPERM: operation not permitted, rename ... query_engine-windows.dll.node.tmp`. If installs are ever necessary: `npm ci --ignore-scripts` (restores locked versions) or `npm install --ignore-scripts <package>@<exact version>` (pick a version at least two weeks old, report it).
8. **Run the Prisma CLI only as:** `node node_modules\prisma\build\index.js <command>` (the `.bin` shortcut may be missing; never run `npx prisma ...`, which tries to download Prisma 8).
9. **Never upgrade Prisma (stay on 6.19.3)** or any package. Never run `npm audit fix` (especially never `--force`). The 11 existing audit advisories are known and left alone until Phase 6.
10. **Never delete `node_modules\.prisma`.** If the Prisma client breaks, tell the owner; do not improvise.
11. **If a command fails with EPERM, stop, write it in the progress file, and tell the owner.** The owner then closes the editor and all terminals, and restarts the PC if needed, and runs `node node_modules\prisma\build\index.js generate` himself.
12. You may stop leftover **project** Node processes by exact ProcessId after logging them (command line containing the project folder, or `next dev`, `prisma studio`, `tsx`, `nodemon`, `esbuild`, `api/server`). Never stop your own process chain (walk up from `$PID`), MariaDB/MySQL, the editor, browsers, or antivirus. Stop every process you start when you finish.
13. **Do not start or stop MariaDB.** The owner starts it from the XAMPP Control Panel (it does not start automatically after the PC restarts or sleeps). If port 3306 is unreachable, write that in the progress file and stop (see 4.5).
14. Long commands: run them in the background writing to a log file and poll the log; the 15-minute rule applies to a step that makes no progress, not to a healthy long run (a 100k-order restore takes about 4 to 5 minutes).

### 4.4 Engineering
15. SQL must run on MariaDB 10.4 and MySQL 8 (no `JSON_TABLE`; recursive CTEs, JSON extraction, `INSERT IGNORE`, joins, grouped aggregates, `RENAME TABLE`, consistent snapshots are fine). Say what could not be run on MySQL 8.
16. Stream everything (flat memory). Measured baseline for comparison: backup about 96 MiB and restore about 95 MiB peak RSS on the 100k-order database with `--max-old-space-size=64`.
17. No placeholder code, no fake success, no fake progress. Do not weaken, delete or skip a test to make it pass; find the cause and fix the product code (unless the test is provably wrong, and then say why).
18. Follow the existing code style and design system. UI text in English only. Do not change unrelated features.
19. A backup or restore that is incomplete must be marked failed, exit non-zero, and clean up partial files.
20. Check your claims. **Never claim a check is verified unless you ran it and saw it pass.**

### 4.5 When you may stop
You may stop early ONLY for: (a) MariaDB unreachable, (b) a Windows EPERM error, (c) your budget, context or usage limit is running out, (d) a step with no progress for about 15 minutes. In every case: commit, update the progress file with the exact next step, and say: `Phase N NOT finished; continue from docs/phaseN-progress.md`. Otherwise keep going until every REQUIRED check of the phase passes.

### 4.6 Progress file protocol (so any AI can resume)
- Each phase has `docs/phaseN-progress.md`. It lists every REQUIRED check ID with status (TODO / PASS / FAIL), the exact command that proves it, the last evidence line (numbers, hashes, timings) and the commit hash.
- At the start of every run read it first; update and commit it after EVERY completed check or fix.
- Each phase has one automated runner, `scripts/verify-phaseN.mjs` with npm script `verify:phaseN` (no lifecycle hooks). It runs all required checks on fresh disposable `_test` databases and temp folders, starts and stops its own emulator and app server, prints a table (ID, name, PASS/FAIL, evidence), writes `backups/verify-phaseN-result.json` (git-ignored), supports `--only <ID,...>` and `--skip-slow`, exits non-zero on any failure, and begins with a **read-only connection probe that fails fast** (before any retries) if MariaDB is unreachable.

### 4.7 Final report format (only when the phase is fully PASS)
1) What was built or fixed in this run, 2) files changed, 3) the full check table with evidence (copied from the runner output), 4) the allowed NOT VERIFIED list, 5) known limitations, 6) new dependencies (if any) with versions and audit results, 7) commit hash. Then say exactly: `Phase N verified. Ready for Phase N+1`. If anything required is FAIL or NOT VERIFIED, say so at the top and do NOT write that sentence.

## 5. Manual steps that only the owner can do

- Start MariaDB (XAMPP Control Panel, MySQL, Start; green with port 3306) before any database-backed run and whenever it stops.
- Close VS Code and all terminals before a long run; keep the PC from sleeping.
- If EPERM appears: close everything, restart the PC, and BEFORE opening anything run, from the project folder `E:\Mohiuddin\Programimg hero\Vibe Code\Woocommerce\store-app`: `node node_modules\prisma\build\index.js generate` then `node -e "require('@prisma/client'); console.log('ok')"` (must print `ok`).
- If `node_modules\.bin` shortcuts are missing: `npm ci --ignore-scripts`, then run the Prisma generate command above.
- Before touching any real server database (later): take a manual backup stored outside the PC, test on a `_test` copy on the server first, run during low traffic, and read the database name on screen before every command (`--confirm-db`).

## 6. Phase 3: current state and what remains

**Goal.** S3 provider, backup of S3-mode stores, restore with a chosen destination (Local or S3), cross-provider migration, object journal rollback, storage-settings cutover after verification.

**Done and verified so far.**
- Storage provider interface with Local and S3 providers (paginated listing of 2,500 objects, prefix isolation, 50 MiB multipart streaming with flat memory, retries for HTTP 500, connection reset and timeouts, SHA-256 verification).
- S3-mode backup (objects under the configured prefix archived, archive verification checks remote object count and bytes).
- Restore CLI options: `--storage-dest local|s3`, `--files-dest`, S3 endpoint/region/bucket/prefix options (credentials only from environment variables or an interactive prompt), `--public-base-url`, `--on-conflict abort|skip-identical|overwrite`; preflight, collision checks, journal rollback, stale-lock recovery that replays the journal, settings encrypted into the staging database and cut over with the table swap.
- Guards: test-database guard, `--confirm-db`, journal in `backups/restore-journals/`.
- **M1 to M4** passed on disposable clones: Local to Local, Local to S3, S3 to Local, S3 to S3 (table counts, destination settings, app boot, restored image HTTP 200). M3 found an S3-to-Local object-placement bug that is fixed and committed.
- Stale-restore recovery at app start (kills at import, after old-DB preservation and after swap each recovered to a consistent state).

**Last blocker.** The runner hit `ECONNREFUSED 127.0.0.1:3306` because MariaDB was not running. Next step recorded: add the fail-fast read-only probe, then rerun after the owner starts MariaDB.

### Phase 3 REQUIRED checks (status lives in `docs/phase3-progress.md`)

| ID | Check |
|---|---|
| M1 to M4 | Restore CLI migration matrix end to end: Local to Local, Local to S3, S3 to Local, S3 to S3 (different bucket or prefix): SHA-256 of every file/object equals source; per-table row counts match; restored app boots; storage settings point to the new destination; restored image HTTP 200 from the new destination |
| P1 to P7 | Preflight failures cause ZERO changes (compare database counts, storage listings and settings before and after): missing credentials, wrong bucket, unreachable endpoint, unwritable destination, destination outside the allow-list, key collision with `abort`, and `skip-identical` and `overwrite` behaviors |
| F1 to F4 | Failure injection with journal rollback: fail (a) during object writes, (b) after objects written but before the database swap, (c) after the swap but before settings cutover, (d) kill the process at each point, then start the app and let recovery run. After each: database and settings as before, objects created by this restore removed, pre-existing and overwritten objects intact, maintenance flag cleared, app works |
| D1 | `--dry-run` for every combination changes nothing |
| S1 | Storage settings update only after verification (evidence from F1 to F4) |
| L1 | Concurrent restore blocked; stale lock from a killed restore recovered |
| A1 | Malicious and corrupt archives rejected before any change (traversal, absolute and drive paths, backslashes, symlink, compression ratio, entry and size limits, missing checksums, wrong format version, schema-version mismatch) |
| T1 | Maintenance mode: HTTP 503 with `Retry-After` during restore; cleared after success, failure and kill |
| W1 | Windows ACLs: verify with `icacls` that restore-journal files and folders are not readable by other users beyond owner, SYSTEM and Administrators; if code only sets POSIX modes, set effective Windows ACLs (via `icacls`, no new packages) and prove it |
| G1 | Secret scan of every log, report, archive, journal and progress file for test S3 keys and the database password: zero matches |
| X1 | 100,000-order database: backup and restore (Local to Local; Local to S3 on the emulator if within the limit), flat memory (backup about 96 MiB, restore about 95 MiB), times per phase |
| R1 | Regression of Phases 1 and 2: seeded backup, verify, tamper (flipped byte must FAIL verification), interruption cleanup, confirmation guards, rollback, malicious archives, memory, app boot against a restored database |
| Q1 | `npx tsc --noEmit`, `npx tsc -p tsconfig.server.json --noEmit`, lint (0 errors), unit and API tests on `_test` databases, browser suites (Orders, Products, Overview, Admin navigation, PWA) twice each |

**Order of work for the next run:** (1) build or finish `scripts/verify-phase3.mjs` with the fail-fast probe and re-prove M1 to M4 through it; (2) P1 to P7, F1 to F4, D1, S1, L1, A1, T1, W1, G1; (3) X1 and R1; (4) Q1; (5) one full from-scratch run of `verify:phase3` and one more Q1.

**Allowed to stay NOT VERIFIED (state once, do not try):** real S3 with real credentials, MySQL 8, ZIP64 above 4 GB. Everything else is REQUIRED.

**Known limitation to carry forward.** Absolute media URLs already stored in database records keep pointing to the old location until Phase 4. Newly generated URLs follow the restored storage settings.

## 7. Phase 4 (domain/URL migration and encrypted secrets)

Create `docs/phase4-progress.md`, `scripts/verify-phase4.mjs` and follow section 4.

Build:
1. **URL rewriting** based on the inventory in `docs/backup-system-plan.md` (every column or JSON field with an absolute URL or file path). No blind global replace: match the old base URL only as an exact prefix on a URL boundary; rewrite JSON structurally; leave external URLs and look-alike domains untouched (`example.com.evil.com`, `notexample.com`); handle http to https and trailing slashes; idempotent; `--dry-run` reporting counts per table, column and rule without writing. Apply it inside the restore transaction or staging area so Phase 2/3 rollback covers it.
2. **Encrypted secrets.** The old encryption key is supplied securely at restore time (environment variable or prompt, never a command-line argument, never stored); values are decrypted and re-encrypted with the new server's key. Missing or wrong old key: fail cleanly with the database unchanged (or mark settings "needs re-entry" if the plan chose that). Never write half-converted secrets.
3. **Post-restore handling.** Invalidate old sessions as the plan decided; warn that push subscriptions may stop if VAPID keys differ; generate a post-restore checklist file (callback URLs for bKash, Nagad, SSLCommerz; Meta and TikTok domain verification; Google Search Console; DNS/HTTPS).

REQUIRED checks:
- U1: fixture with the old domain in product images, category images, banners, settings and JSON fields; after restore with a new domain every intended field is rewritten (counts per column).
- U2: external URLs and look-alike domains untouched.
- U3: second run changes 0 rows; `--dry-run` writes nothing.
- U4: with the correct old key each secret type decrypts and re-encrypts correctly (compare to known test plaintext without printing it); with a wrong or missing key restore fails cleanly, database unchanged.
- U5: restored image URLs return HTTP 200 from a local test server for a domain change and for a storage-path change.
- U6: old sessions invalidated as designed; post-restore checklist file generated with the callback URLs found in settings.
- G1: no plaintext secrets or keys in logs, reports, archives, journals.
- R1/Q1: regression of Phases 1 to 3 and the typecheck/lint/test/browser suite.

## 8. Phase 5 (admin UI, API, security)

Create `docs/phase5-progress.md`, `scripts/verify-phase5.mjs` and follow section 4. **This phase needs a Prisma schema change** (an additive job-state table). Before the run starts, the owner must close all editors and terminals and run `node node_modules\prisma\build\index.js generate` himself; the agent must apply the additive migration only to `_test` databases through the guarded helper and put the production steps in the runbook.

Build:
1. **API routes** (for example `/api/admin/backups/...`): create backup, list, details, authenticated streaming download, delete, validate archive, restore, job status. **Administrator only** (staff and anonymous refused); rate limiting; input validation; no user-controlled filesystem paths (destinations must match the configured allow-list).
2. **Job state** persisted in the database (queued, running, completed, failed, interrupted) with real per-phase progress; on server start stale "running" jobs are marked interrupted and temp files cleaned; only one backup or restore at a time.
3. **Backup dashboard:** Create Full Backup, live progress, status, size, date, database and storage info, history, integrity badge, errors, download, delete with confirmation.
4. **Restore interface:** choose a server-side backup or upload an archive (sensible size limit, streamed or chunked; very large archives must use the server-side path, and the UI must say so); manifest preview; destination storage (Local path or S3); domain change; old encryption key input (never stored); "Validate" first with dry-run result; explicit typed confirmation (database name or the word RESTORE) before the destructive step; progress from real job state; clear distinction between backup/restore in progress, completed and failed. Mobile first, follow the existing admin design system, English text only.
5. **Optional archive encryption:** passphrase-based, streaming (AES-256-GCM with a scrypt-derived key); passphrase never stored or logged; wrong passphrase fails before any change.
6. **Audit log:** every backup, download, delete, validate and restore (success or failure) in the existing Activity Log with the admin identity and no secrets. Safe download headers; no guessable public URLs; temp files always cleaned.

REQUIRED checks:
- UI1: unauthenticated 401, staff 403, administrator success, on every route.
- UI2: path traversal in API parameters and destinations outside the allow-list rejected.
- UI3: invalid, corrupted and malicious archives rejected with clear UI messages and no data change.
- UI4: kill the server during a backup; after restart the job shows interrupted or failed and temp files are cleaned.
- UI5: concurrent backup or restore requests blocked with a clear message.
- UI6: encrypted backup: correct passphrase restores; wrong passphrase fails before any change; plaintext absent from the encrypted archive.
- UI7: audit rows exist for each action; API responses, logs and audit rows contain no secrets.
- UI8: rate limiting demonstrated.
- UI9: full flow in a real browser on a `_test` database at 375, 768 and 1280 px (create backup, real progress, download, validate, restore, app works afterwards), with screenshots saved; if no browser can run, mark NOT VERIFIED.
- R1/Q1: regression of Phases 1 to 4 plus typecheck, lint, unit/API tests and browser suites.

## 9. Phase 6 (final audit and documentation)

No new features: verify, fix defects, document.
1. **End-to-end drill:** full backup of `store_db_bench` (100,000 orders) in Local mode, restore into a brand-new `_test` database and a brand-new storage folder with a different absolute path and a different domain; compare per-table row counts, sampled rows, every file checksum, rewritten URLs, secrets decrypting, and the app working (dashboard, orders list, search, product images, admin login). Repeat for the S3 scenarios (emulator or mock), Local to S3 and S3 to Local.
2. Re-run every check of Phases 1 to 5, the production build steps without the npm lifecycle (`npm run build:api` and `node node_modules\next\dist\bin\next build`, never `npm run build`), and all automated tests.
3. Review the whole branch diff for debug code, hardcoded paths or credentials, secrets in logs, missing input validation, unauthorised routes, temp files not cleaned, and any change to unrelated features. Fix findings.
4. Write `docs/backup-restore-runbook.md`: environment variables, server requirements (disk, memory, permissions, `mysqldump` optional), exact production steps (backup first, guarded `prisma migrate deploy` with `--confirm-db`, restore, post-restore checklist), step-by-step migration to a new server, rollback, scheduling backups, troubleshooting, and a short plain-language section for store owners.
5. Review the 11 existing `npm audit` advisories (6 moderate, 5 high, in Prisma's `@prisma/config`, `deepmerge-ts`, `effect`, `prisma`; Next's `postcss`; and `eslint`, `file-entry-cache`, `flat-cache`, `glob`, `rimraf`); only apply non-breaking fixes, and only if all tests still pass. Never `--force`.
6. List known limitations (real S3, MySQL 8 if not run, ZIP64, and anything else unverified).

Final status must be exactly one of: "Fully implemented and verified", "Implemented with some unverified scenarios" (list them), "Partially implemented", or "Blocked" (state why).

## 10. Quick reference

**Fail-fast health probe (read-only):**
```
node -e "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient({datasources:{db:{url:process.env.DATABASE_URL}}});p.\$queryRaw\`SELECT 1\`.then(()=>{console.log('db ok');process.exit(0)}).catch(e=>{console.error('db unreachable');process.exit(2)})"
```
(Set `DATABASE_URL` to a `_test` database first.)

**Safe command patterns on this machine:**

| Need | Use | Never |
|---|---|---|
| Prisma generate/CLI | `node node_modules\prisma\build\index.js generate` | `npx prisma ...`, `npm run prisma:generate`, `npm run build` |
| Install deps | `npm ci --ignore-scripts` | `npm install`, `npm audit fix --force`, upgrading Prisma |
| Production build check | `npm run build:api` + `node node_modules\next\dist\bin\next build` | `npm run build` |
| Tests | with `DATABASE_URL` pointing to a `_test` DB plus matching `--confirm-db` | the `.env` default (`store_db`) |
| Large database clean-up | `DROP DATABASE` | row-by-row or cascading deletes (very slow) |

**Done means:** the runner for the phase prints all REQUIRED checks as PASS, the progress file says so, everything is committed on `backup-system`, and the final report ends with `Phase N verified. Ready for Phase N+1`.