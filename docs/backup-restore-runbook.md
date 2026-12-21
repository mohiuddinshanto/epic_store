# Backup, Restore & Migration Runbook

## 1. Plain-Language Guide for Store Owners

- **What a Full Backup saves:** Every order, customer, product, category, setting, and uploaded image (Local or S3) inside one verified `.zip` file (optionally encrypted as `.zip.enc`).
- **Safety first:** Before restoring, the system checks the archive for tampering, puts the storefront briefly into maintenance mode (`HTTP 503`), takes an automatic pre-restore backup, imports into a separate staging database, verifies every table and row count, and automatically rolls back if anything goes wrong.
- **After a restore:** Everyone is signed out and must sign in again. Update payment gateway callback URLs (bKash, Nagad, SSLCommerz) if your domain changed. A generated post-restore checklist tells you exactly which URLs to check.
- **Very large stores (100,000+ orders):** Always keep backups on the server disk under `BACKUP_DIR` rather than uploading through the browser.

## 2. Environment Variables

| Variable | Purpose | Required |
|---|---|---|
| `DATABASE_URL` | MySQL / MariaDB connection string | Yes |
| `APP_ENCRYPTION_KEY` | At least 32 chars; encrypts `StoreConfig` secrets (payments, SMTP, courier, storage, AI) | Yes |
| `SETTINGS_ENC_KEY` | At least 32 chars; encrypts `TrackingSetting` secrets (GA4, Meta, TikTok) | Yes |
| `BACKUP_DIR` | Directory where backup archives, journals, and checklists are stored (default: `./backups`) | Recommended |
| `UPLOADS_DIR` | Local uploads root directory (default: `./public/uploads`) | Recommended |
| `RESTORE_ALLOWED_ROOTS` | Semicolon-separated list of absolute paths allowed as `--files-dest` | Recommended |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | S3-compatible credentials passed only via environment (never CLI args) | Only for S3 restore |
| `OLD_APP_ENCRYPTION_KEY` / `OLD_SETTINGS_ENC_KEY` | Previous server keys supplied only via environment during cross-key restore | Only when keys change |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web push keys (if changed after restore, users must resubscribe) | Optional |
| `BACKUP_RATE_LIMIT_MAX` | Per-admin write rate limit per minute on backup routes (default: `10`) | Optional |

> **Never commit `.env` or `backups/`. Never pass secrets or encryption keys as command-line arguments.**

## 3. Server Requirements

- **Database:** MariaDB 10.4+ or MySQL 8+ (all SQL avoids `JSON_TABLE`). `mysqldump` is **optional** (the engine streams directly over `mysql2`).
- **Memory:** Streaming design runs comfortably with `--max-old-space-size=64`. Measured on 100,000 orders (1.4M `OrderSearchToken` rows): backup peak RSS **93.4 MiB** (~41s), restore peak RSS **109.7 MiB** (~145s).
- **Disk space:** Free space must cover staging DB + pre-restore backup + final archive + extracted media (minimum ~2x uncompressed size + headroom).
- **Permissions:** Backup and `backups/restore-journals/` folders must be readable only by the service user (POSIX `0700`/`0600`; Windows `icacls` restricted to owner, SYSTEM, and Administrators).

## 4. Production Deployment Steps (Phase 5 Migration)

1. Take a full verified backup first and copy it off-server:
   ```powershell
   node --max-old-space-size=64 --expose-gc scripts/create-backup.mjs --confirm-db=<prod_db> --out E:\secure-backups
   node --max-old-space-size=64 --expose-gc scripts/verify-backup.mjs E:\secure-backups\<archive.zip>
   ```
2. Apply the additive `BackupJob` migration using the guarded helper (prints host & DB, requires exact `--confirm-db`):
   ```powershell
   node scripts/guarded-prisma-migrate-deploy.mjs --confirm-db=<prod_db>
   ```
3. Regenerate Prisma client safely on Windows:
   ```powershell
   node node_modules\prisma\build\index.js generate
   node -e "require('@prisma/client'); console.log('ok')"
   ```
4. Build without npm lifecycle hooks:
   ```powershell
   npm run build:api
   node node_modules\next\dist\bin\next build
   ```
5. Restart the server cleanly.

## 5. CLI Backup, Verification & Restore

### Create and Verify
```powershell
node --max-old-space-size=64 --expose-gc scripts/create-backup.mjs --confirm-db=<db> --out <backup-dir>
node --max-old-space-size=64 --expose-gc scripts/verify-backup.mjs <backup-dir>\<archive.zip>
```

### Dry-Run First (Zero Changes)
```powershell
node scripts/restore-backup.mjs --archive <archive.zip> --confirm-db=<db> --storage-dest local --files-dest <abs-path> --public-base-url https://new.example.com/uploads --on-conflict skip-identical --dry-run
```

### Restore & Migrate to a New Server / Domain / Storage Provider
Set `OLD_APP_ENCRYPTION_KEY`, `OLD_SETTINGS_ENC_KEY`, and (for S3 destination) `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` in the shell environment — never on the command line:

```powershell
# Local -> Local with domain rewrite
node --max-old-space-size=64 --expose-gc scripts/restore-backup.mjs `
  --archive <archive.zip> `
  --confirm-db=<target_db> `
  --storage-dest local `
  --files-dest <abs-upload-path> `
  --old-base-url https://old.example.com/uploads `
  --public-base-url https://new.example.com/uploads `
  --on-conflict skip-identical

# Local or S3 -> S3 destination
node --max-old-space-size=64 --expose-gc scripts/restore-backup.mjs `
  --archive <archive.zip> `
  --confirm-db=<target_db> `
  --storage-dest s3 `
  --files-dest <abs-stage-path> `
  --s3-endpoint https://s3.provider.example `
  --s3-region us-east-1 `
  --s3-bucket new-bucket `
  --s3-prefix uploads/products `
  --public-base-url https://cdn.new.example.com/uploads/products `
  --on-conflict skip-identical
```

## 6. Post-Restore Checklist & Rollback

- Inspect the generated file under `backups/post-restore-checklists/post-restore-<db>-*.md`.
- Update callback/webhook URLs for **bKash**, **Nagad**, and **SSLCommerz**.
- Update **Meta** & **TikTok** domain verification and **Google Search Console** if the domain changed.
- Confirm **DNS**, **HTTPS**, product images (`HTTP 200`), order search, and admin login.
- **Automatic rollback:** Failures before cutover drop staging tables and replay `backups/restore-journals/` to remove created S3 objects and restore overwritten objects. Killed processes are auto-recovered on next server boot.
- **Manual rollback:** Retained `restore_old_*` database, prior local file folder (`*.restore-old-*`), and the pre-restore archive are printed in the JSON output for operator review.

## 7. Scheduling Backups

Schedule a daily cron / Windows Task Scheduler job running `scripts/create-backup.mjs` with `--confirm-db=<db>`, verify with `scripts/verify-backup.mjs`, optionally encrypt with `scripts/lib/archive-encryption.mjs`, and copy off-server with retention rotation.

## 8. Troubleshooting

- **Windows `EPERM` on `query_engine-windows.dll.node`:** Stop Node processes, close editors/terminals (restart PC if needed), then run `node node_modules\prisma\build\index.js generate`. Never use plain `npm install`, `npm ci`, `npm run build`, or `npx prisma`.
- **Stale maintenance `HTTP 503`:** Start the server (or re-run restore) to trigger `recoverStaleRestoreLock`. If `RECOVERY_REQUIRED` is logged, inspect `backups/restore-journals/` and verify `restore_old_*` tables before removing the lock file.
- **Wrong encryption key:** Restore fails cleanly with the database unchanged; re-run with the exact `OLD_APP_ENCRYPTION_KEY` / `OLD_SETTINGS_ENC_KEY`.
- **Wrong archive passphrase:** Decryption fails before touching the database; verify the passphrase and retry.

## 9. Known Limitations & Unverified Scenarios

- **Real S3 with live cloud credentials:** NOT VERIFIED (verified against a local in-process S3-compatible emulator/mock server).
- **MySQL 8 live server:** NOT VERIFIED (all SQL verified on MariaDB 10.4.32 and written without `JSON_TABLE` for MySQL 8 compatibility).
- **ZIP64 archives above 4 GB:** NOT VERIFIED (archives are written with `forceZip64Format: true` and streamed, but no >4 GB end-to-end test archive was generated on disk).
- **Single-node rate limiter:** `api/lib/rate-limit.ts` is in-memory; swap for Redis if horizontally scaled.
