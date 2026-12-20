# Full Website Backup, Restore and Migration System — Phase 0 Plan

**Scope:** analysis and design only. No feature code, migrations, or database changes were made for this document. The only database query was a read-only `information_schema.tables` query against `store_db_bench`; no connection was made to `store_db`.

## 1. Project, schema and persistence model

- The app is Next.js 15 with a custom Node/Express server: `server.js`, `api/server.ts`, and `app/api/[...path]/route.ts`. Prisma is the database ORM (`api/lib/prisma.ts`); `prisma/schema.prisma` has `provider = "mysql"` and `DATABASE_URL`. The local server is MariaDB 10.4; deployment DB is not established by this inspection.
- Prisma currently defines 33 application models: `User`, `Session`, `Account`, `Verification`, `NewsletterSubscriber`, `Address`, `StoreConfig`, `TrackingSetting`, `TrackingPurchaseEvent`, `Category`, `Product`, `ProductCategory`, `ProductImage`, `MediaAsset`, `ProductAttribute`, `AttributeValue`, `ProductVariation`, `VariationAttribute`, `Review`, `Wishlist`, `Coupon`, `Order`, `OrderSearchToken`, `OrderCategory`, `OrderStatusHistory`, `PushSubscription`, `PushNotificationEvent`, `OrderDeletionAudit`, `ActivityLog`, `FailedEmail`, and `AbandonedCheckout`. Prisma's `_prisma_migrations` is also required for schema provenance. Export/import should use a schema table inventory, not a hand-maintained partial list.
- Orders keep `shippingDetails` and `orderItems` in JSON, plus relational status history, category mapping and search tokens. Product/variation data is split across relational models and JSON fields. Settings are primarily singleton JSON fields on `StoreConfig`; tracking settings use `TrackingSetting`.
- Migration files are in `prisma/migrations/` (currently 36 directories). Backup metadata should record migration names and a schema/app compatibility identifier. Restore must reject an archive the target code cannot understand before mutation.

## 2. Persistent data locations

- **Database:** all models above, including customer/order PII, accounts and sessions, abandoned checkouts, tracking subscriptions/events, settings, activity records, and failed-email bodies. `OrderSearchToken` is derived from order/customer fields; see section 10.
- **Local media:** `api/lib/storage.ts` uses `UPLOADS_DIR`, defaulting to `<process.cwd()>/public/uploads`. Legacy static assets are served from that directory. Product media uses configured `storageConfig.folderPath` when local; current defaults/fallbacks include `public/uploads/products`. The absolute production local path is database-configured and deployment-specific; it cannot be inferred from the checkout alone.
- **S3-compatible media:** objects are written beneath key prefix `uploads/products/`. Endpoint, region, bucket, credentials and optional public base URL are in encrypted `StoreConfig.storageConfig`. The current provider discriminator is specifically `hostinger-object-storage`.
- **Other filesystem writes:** `scripts/backup-db.mjs` writes SQL files under `BACKUP_DIR`, default `./backups`; `api/lib/storage.ts` writes uploaded images; `scripts/optimize-existing-images.ts` can write optimized images. Application logs use stdout/stderr; `dev.log` and `dev.err.log` exist in this checkout but appear to be development capture files, not a configured app log sink. No other app-managed durable file store was found. Deployment logs and proxy logs are hosting-managed and outside this repo.
- Read-only local inventory: `public/uploads` had 12 files totaling 17,993,638 bytes. The `backups/` directory included one zero-byte dump and several small SQL files (largest observed 146,687 bytes); these are not representative of a production-scale store.

## 3. Storage layer

There is an existing partial abstraction in `api/lib/storage.ts`, not a general-purpose storage provider interface. Its exported functions are `imageContentType`, `isPersistentLocalStoragePath`, `getLocalProductsDirectory`, `readProductImage`, `isLocalConfig`, `isHostingerConfig`, `loadStorageConfig`, `uploadImage`, `listImages`, and `deleteImage`. It directly branches between local filesystem and Hostinger S3-compatible API calls.

## 4. URL and file-path fields

URL/path-bearing values found in Prisma schema and application settings:

- Scalar fields: `User.image`, `Category.image`, `AttributeValue.image`, `ProductVariation.image`, `StoreConfig.logoUrl`, `ProductImage.url`, `MediaAsset.url`, `TrackingSetting.advancedGtmScriptUrl`, and `PushSubscription.endpoint` (endpoint is a service URL, not media).
- JSON/structured fields: `Product.images`, `Product.productAttributes`, `Product.variants`, `Product.variationImages`, `ProductVariation.gallery`, `Order.orderItems`, `AbandonedCheckout.items`, `StoreConfig.homePageConfig`, `heroBannerConfig`, `navigationConfig`, `themeSettings`, `chatConfig`, `marketingPixels`, `paymentConfig`, `emailConfig`, `courierConfig`, `storageConfig`, `aiConfig`, `checkoutForm`, and `shippingConfig`. Some contain URLs conditionally or as arbitrary user-configured values; they need an explicit field-aware scan/rewrite policy.
- Other JSON blobs that can contain URLs or paths include `ActivityLog.before/after`, `OrderDeletionAudit.snapshot` and `FailedEmail.html`. They are historical/audit or rendered message data and should not be blindly rewritten. A few URL-bearing fields (OAuth/account tokens etc.) may exist in the schema without active feature usage. `Account.accessToken`, `refreshToken`, `idToken`, `password` and `Verification.value` need a deliberate sensitive-data policy rather than assumptions from current UI usage.

Recommend introducing a provider interface with `list`, `head/stat`, `readStream`, `writeStream`, `delete`, and `publicUrl`/key resolution. Preserve and wrap the existing functions during migration. Use stable logical object keys in an archive and map those to target paths or bucket keys. Do not rewrite URLs using global string replacement: parse URLs, match exact approved origin/base path or known key, transform only typed fields, and emit a report for external or unrecognized URLs.

## 5. Secrets and restore key policy

- `api/lib/crypto.ts` encrypts settings with **AES-256-GCM**: 12-byte random IV, auth tag and ciphertext encoded as three dot-separated Base64 values. The key is the first 32 bytes of `APP_ENCRYPTION_KEY` (minimum 32 characters, per code). `StoreConfig.paymentConfig`, `emailConfig`, `courierConfig`, `storageConfig`, and `aiConfig` are stored as `{ encrypted: ... }`; this includes gateway credentials, SMTP password, courier/API credentials, and S3 keys.
- `api/lib/tracking-crypto.ts` uses AES-256-GCM and derives a 32-byte key as SHA-256 of `SETTINGS_ENC_KEY`. `TrackingSetting.gaApiSecretEncrypted`, `metaAccessTokenEncrypted`, and `tiktokAccessTokenEncrypted` use it. There is no key ID/version or keyring in the current ciphertext format.
- With a different key, decrypt/authentication fails; this can make integrations and storage unavailable. Do not silently restore encrypted settings under an unknown key. Require the original key or run a supported re-encryption workflow on a trusted source before export. Recommend a versioned envelope with key ID for future migrations, retaining old key material only for controlled decryption. An optional archive passphrase protects the backup in transit/at rest but does **not** replace either app key.
- Environment values visible by name in `.env.example`: `DATABASE_URL`, `APP_ENCRYPTION_KEY`, `SETTINGS_ENC_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `BACKUP_DIR`, `MYSQLDUMP_PATH`, `PORT`, `FRONTEND_URL`, and `INTERNAL_API_URL`. `UPLOADS_DIR` is referenced in code but is not listed in this example. No JWT/session signing secret was found: sessions are database-backed random tokens. Passwords are stored as bcrypt hashes. Treat DB credentials, both encryption keys, and VAPID keys as deployment secrets; never put them in the archive manifest or logs.
- VAPID keys live in environment configuration, while push subscriptions live in DB. Preserve the same key pair to retain current subscriptions, or rotate and expect clients to resubscribe. Session rows can be restored, but session cookies also depend on browser domain and expiry. Recommend invalidating sessions after a restore/domain migration and requiring administrator sign-in again.

## 6. Authentication, authorization and audit

- `api/middleware/auth.ts` resolves `epic_session` (HTTP-only, SameSite=Lax, Secure when HTTPS) or a bearer token by looking up `Session`; session lifetime is 30 days. `requireRole("ADMIN")` is the existing admin gate. Staff and customer roles exist; backup/restore must be ADMIN-only, including status and download routes, and must not permit staff access.
- `api/server.ts` defines `recordActivity`, redacts keys matching password/secret/token/API/private/access-key patterns, and writes `ActivityLog`. It is reused for settings, product, order, category, media, coupon, and staff changes. Backup/restore should record actor, job/archive ID, action, target, validation outcome, and restore result without secrets or archive contents. Since writing the audit record in the target DB can fail during/after restore, also keep a protected job log outside the restored DB or write durable pre/post events to the host log.
- Existing `rateLimit` is in-memory (`api/lib/rate-limit.ts`); for a single process it can throttle initiation but is not cluster-wide. Add a strict per-admin rate limit, re-authentication/CSRF protection for destructive actions, and one active restore lock. SameSite cookie plus CORS is not a complete CSRF design.

## 7. Long-running work

There is no durable general job system. `api/server.ts` starts in-process `setInterval` loops for push sweeps and abandoned-checkout cleanup. These disappear on restart and do not provide resumable backup/restore state.

Recommend a `BackupJob` table for durable status/checkpoints, with a single-worker lease/lock, job type, requester, target, phase, progress, cursor/checkpoint, archive ID/path, timestamps, cancellation request, retry count and sanitized error. The row alone does not survive work safely: implementation must also persist staging files on durable storage, atomically checkpoint completed phases, resume/retry idempotently after startup, and enforce one worker across processes. Begin with CLI jobs (Phase 1/2); add durable worker and admin polling only with the UI phase. Never run a long restore inside an HTTP request.

## 8. Hosting, tools, limits and dependencies

- Local inspection found Node **v24.15.0** and npm **11.12.1**. `C:\xampp\mysql\bin\mysqldump.exe` and `mysql.exe` exist; `mysqldump` is not on PATH. Production Node version and available memory/disk/backup retention were not provided. Windows host reported about 29.2 GiB visible RAM, which is not a production limit. No Docker command was available, so a local MinIO/S3 emulation run was not possible in this inspection.
- `api/server.ts` uses `express.json({ limit: "1mb" })` and Multer memory storage with a **10 MiB per-file** limit. No Next.js `bodySizeLimit` override or explicit server request timeout was found. An upstream proxy/web server may have lower body/time limits; production values are unknown. Large archive restore must use a server-local path or resumable/chunked transfer, not browser upload.
- Existing dependencies: `mysql2` (including streaming-capable driver), `@aws-sdk/client-s3`, `sharp`, `multer`, Node streams/crypto/zlib. No ZIP/ZIP64 library is present. Recommend adding a maintained streaming ZIP writer/parser (for example `archiver` plus a safe streaming reader) in implementation. Do not buffer whole SQL dump, media set, or archive in memory.
- Disk capacity on the actual production volume, provider request limits, and deployment proxy limits remain unverified. Require preflight free-space checks for staging + pre-restore backup + final archive, with headroom and a clear refusal before any DB mutation.

## 9. Data-volume estimate and safe export

- Read-only `information_schema.tables` metadata for `store_db_bench` reported approximately **209 MB** table data and **611 MB** indexes (about **821 MB** total allocated table data+indexes); InnoDB `TABLE_ROWS` is an estimate and undercounted the benchmark's verified 100,000 orders. The benchmark had roughly 1.05 million search-token rows. Index pages are not copied in a logical SQL dump, so this is not a dump size.
- Planning estimate for a logical dump of 100k orders plus roughly 1m tokens: **about 250–600 MB uncompressed**, with a compressed archive perhaps **100–350 MB** when JSON/text compresses well, plus media (the checked-out local uploads were 18 MB). This is a rough envelope, not a production measurement; order JSON size, long activity/email records, image formats and history retention could increase it substantially. Measure live table data and pilot a full archive before choosing quotas/retention.
- Export large tables in primary-key order using bounded batches and streaming output. Preserve foreign-key-safe order or disable/check constraints only in a controlled restore mode. A consistent snapshot should use one connection and InnoDB `REPEATABLE READ` with `START TRANSACTION WITH CONSISTENT SNAPSHOT` (or documented provider equivalent), and stream all table rows from that snapshot. Avoid separate unconstrained per-table snapshots while writes continue. Confirm DDL behavior and JSON fidelity on both MySQL 8 and MariaDB 10.4.
- Application writes during export may make external media and DB rows inconsistent even if DB snapshot is consistent. Capture object inventory/time boundary and run a delta pass or briefly block media/config mutations during the snapshot. Restore needs a stronger maintenance lock.

## 10. Derived/rebuildable data and compatibility

Back up `OrderSearchToken` in the first version. It is rebuildable from order fields but 1m rows add meaningful work; restoring it avoids a long period of degraded order search and avoids coupling restore to current tokenization logic. Include it in integrity checks. In a later archive version, make it explicitly optional only if a tested resumable backfill is available and report search as unavailable until complete. Do not back up process memory caches (`api/lib/cache.ts`); they are rebuilt naturally. Include `OrderCategory` because staff authorization depends on it; it is derivable from `orderItems` but should not be missing at cutover.

Prisma's provider is MySQL, but current local DB is MariaDB 10.4. This phase did not run a backup/restore integration test on either DB and did not test MySQL 8. Use logical row export/import through Prisma or `mysql2` with explicit JSON/date/decimal handling, and avoid copying raw InnoDB files between engine versions. Gate release on real fixtures against both supported engines, especially JSON values, enum/check constraints, timestamp precision, `INSERT` behavior, and restore DDL.

## Proposed architecture

### Modules and files

- `api/lib/backup/archive.ts`: versioned manifest schemas, checksums, ZIP writer/reader, entry validation.
- `api/lib/backup/database.ts`: provider-aware read-only table inventory, consistent snapshot streaming, table/column codecs, safe import and verification.
- `api/lib/backup/storage-provider.ts`: local and S3-compatible implementations behind a common interface; wrap existing `api/lib/storage.ts` functions.
- `api/lib/backup/urls.ts`: typed URL discovery and mapping/report logic.
- `api/lib/backup/jobs.ts` and Prisma `BackupJob`: checkpoint/lease/retry state.
- `scripts/backup-site.mjs`, `scripts/restore-site.mjs`, and a separate `scripts/verify-backup.mjs`: guarded CLI operations. Every script capable of writing prints host + DB, requires exact `--confirm-db=<name>`, and refuses a non-`_test`/`_bench` DB in development/tests; production use is an explicit guarded mode.
- `api/routes/admin-backups.ts` (or a module mounted from `api/server.ts`): ADMIN-only job API. UI text stays English.
- `docs/backup-system-plan.md` (this plan), followed by operator docs and recovery checklist when implementation is approved.

### Archive and manifest

Use ZIP64-capable streaming archive with entries under a fixed namespace: `manifest.json`, `database/<table>.jsonl` (one validated row per line or another unambiguous typed encoding), and `media/<provider>/<logical-key>`. Manifest should include archive format/version, app/schema/migration versions, created time, source engine/version, charset/time zone, table row counts, export snapshot metadata, media provider/bucket/prefix identifiers (never access keys), object counts/bytes, each entry's size and SHA-256, URL mapping policy, and encryption metadata. Verify every checksum and path before restore. Optional passphrase encryption should use a memory-hard KDF (scrypt/Argon2id) and authenticated streaming encryption with documented salt/nonce parameters; test tamper and wrong-passphrase behavior. Do not invent a custom ZIP or crypto format.

### Job model and routes

Proposed states: `QUEUED`, `PREFLIGHT`, `RUNNING`, `VERIFYING`, `WAITING_FOR_CONFIRMATION`, `SUCCEEDED`, `FAILED`, `CANCEL_REQUESTED`, `CANCELLED`, `ROLLING_BACK`, `ROLLED_BACK`. Store phase/progress counters, durable checkpoint, archive path/ID, actor ID, created/updated/heartbeat, lock owner/expiry, sanitized error and rollback archive ID. Never persist passphrases or DB credentials.

Proposed routes (all `requireAuth` + `requireRole("ADMIN")`, with stronger CSRF and throttling on mutations):

- `GET /api/admin/backups` — list metadata, not raw files outside the configured allow-list.
- `POST /api/admin/backups` — enqueue backup; return `202` + job ID.
- `GET /api/admin/backups/jobs/:id` and `POST .../:id/cancel` — status/cancel request.
- `POST /api/admin/backups/validate` — validate a server-side archive path or staged upload before restore.
- `POST /api/admin/backups/restore` — validate, show exact target/impact, require explicit typed confirmation, then queue job.
- `GET /api/admin/backups/:id/download` — authenticated stream; avoid broad public static exposure.

### Security and restore mechanics

- Only admins; re-authenticate before restore; CSRF protection, rate limits, audit events, immutable external job log, and explicit display of host/database/storage destination.
- Restrict paths to a configured backup root. Reject `..`, absolute paths, drive prefixes, NULs, symlinks, duplicate paths, ZIP bombs, oversized manifests/entries, decompression ratio abuse, unknown archive versions, and unexpected file types. Stream extraction into a new staging directory with exclusive file creation.
- Allow-list restore destination roots/buckets/prefixes. Require explicit operator confirmation and a preflight report covering DB target, file target, archive version, capacity, schema compatibility, credentials/key readiness, and maintenance status.
- Put the app into maintenance mode and stop all background jobs/writers for restore. Prefer restore into a fresh database and staged media directory, verify, then switch configuration/repoint deployment. If the host cannot switch DB names, keep writes blocked and take an automatic pre-restore backup; database DDL/import is not generally transactional, so rollback means restoring that backup and staged media/config, then verifying before reopening.
- Avoid changing the administrator session during job startup; record the requester/job first. On successful cutover, invalidate all sessions and require fresh login. On failure, preserve enough old files/settings to roll back; do not delete the pre-restore backup until explicit post-restore verification and retention expiry.
- For large archives, use server-local path, SFTP/SSH staging, or resumable server-to-server transfer. Do not route a several-hundred-MB archive through Express JSON or a single browser multipart request.

## Phased implementation plan

### Phase 1 — CLI database + local media backup, ZIP and manifest

**Deliverables:** streaming snapshot exporter; local media inventory/copy; ZIP64 archive; manifest and per-entry SHA-256; preflight space estimate; target host/database print and exact `--confirm-db`; redacted logs; standalone read-only archive verifier.

**Tests:** unit tests for JSON/date/decimal codecs, manifest versioning, path traversal and checksum tampering; integration backup of disposable `_test` DB with representative products/orders/settings/activity/tokens/media; interrupted stream and low-space refusal; run on MariaDB 10.4 and MySQL 8; verify archive without DB writes.

**Acceptance:** archive validates all checksums and row/object counts; bounded memory independent of DB size; no secret in manifest/log; no writes to source DB/files; missing/wrong confirmation and unsafe target refuse before creating output; sample restore-independent verifier works from a copied archive.

### Phase 2 — validated restore, automatic pre-restore backup and rollback (local only)

**Deliverables:** staged archive validation; compatibility preflight; maintenance lock; automatic pre-restore archive; local DB/media restore; row/checksum verification; rollback path and operator report; no S3 movement yet.

**Tests:** restore into disposable `_test`; wrong key/passphrase; invalid checksum/path; partial DB import failure; disk full; process termination/restart; existing session invalidation; restore over a running app with writes blocked; automatic rollback and post-rollback count checks; both MariaDB and MySQL 8.

**Acceptance:** invalid archive causes no target mutation; failure restores the exact pre-restore DB/media state and records outcome; successful restore matches table counts and file hashes; writes remain blocked until explicit verification; production target requires exact confirmation and typed target acknowledgement.

### Phase 3 — S3 provider and Local ↔ S3 migration

**Deliverables:** provider interface and implementations; streaming object transfer with pagination/retry/checksum; dry-run inventory and mapping report; resumable migration job; configured bucket/prefix allow-list.

**Tests:** provider contract mocks; local object server/emulator (MinIO if available) for CRUD, pagination, interruption, permissions and checksum; migration Local→S3 and S3→Local; actual provider staging test if credentials/account are supplied.

**Acceptance:** every DB reference resolves to a verified target object; retries are idempotent; source remains untouched until verification and explicit cutover; rollback to source provider is documented and tested. This inspection did not have a Docker command or second server; real S3 and local-emulator integration remain unverified until an emulator/host is available.

### Phase 4 — domain/URL change and secret re-encryption

**Deliverables:** typed URL locator and mapping rules; external/unmapped URL report; key-version metadata and re-encryption command/workflow; documented handling for DB, app encryption, tracking encryption, VAPID, SMTP and S3 credentials.

**Tests:** unit tests for absolute/relative/local/S3 URLs and JSON shapes; ensure external campaign URLs are unchanged; old/new key success/failure, corrupt tag, missing key, and interrupted re-encryption; full restore to a different domain and storage base.

**Acceptance:** only approved media URL fields change; no blind text replacement; every changed/unmapped reference is reported; secrets decrypt only with the intended key; failed key conversion leaves original archive/database intact and provides a safe recovery path.

### Phase 5 — Admin UI, security hardening and full suite

**Deliverables:** English-only admin backup/job UI; progress/status/cancel; safe archive listing/download; explicit restore confirmation; admin-only routes; CSRF/rate-limit/authorization/audit integration; operator documentation and recovery drill.

**Tests:** UI/admin/staff/customer access matrix; CSRF, rate, path traversal, archive bomb, secret leakage, session/maintenance and concurrent-job tests; end-to-end backup→restore→rollback; browser behavior for large server-staged archive; regression suite on both DB engines and available local/S3 providers.

**Acceptance:** non-admin requests cannot list, download, start or cancel jobs; destructive actions are audited; no archive is publicly served; restore survives worker restart; operators can complete a documented restore drill and verify data/media before clearing maintenance mode.

## Top five risks and decisions needed

1. **Encryption-key continuity:** should a restore require the exact original `APP_ENCRYPTION_KEY` and `SETTINGS_ENC_KEY`, with secret rotation handled as a separate guided step? Recommendation: yes; never silently discard/decrypt-fail secrets.
2. **Write freeze and cutover:** can production maintenance mode block all order/admin writes and background jobs during final restore? Recommendation: yes; where possible restore a new DB and switch atomically.
3. **Session policy:** recommendation is to invalidate all sessions after restore/domain migration and require admin re-login. Confirm whether this is acceptable.
4. **Archive encryption and retention:** should archives be passphrase-encrypted and retained locally, in a separate bucket, or both? Recommendation: encryption by default for off-host copies; keep passphrase out-of-band and define retention/quota.
5. **Large restore transport and provider support:** is SSH/server-local staging acceptable for large archives, and which S3-compatible provider/environment can be used for integration tests? Recommendation: avoid browser upload and run a real-provider test before claiming S3 support.

Other open decisions: whether to include account OAuth tokens/verification records; whether to back up failed-email HTML and activity history; support for cross-engine restore direction (MariaDB→MySQL and MySQL→MariaDB); production Node version and proxy limits; acceptable downtime/RPO/RTO; archive compatibility/support window; and whether order search tokens remain mandatory in all archive versions.

## What remains unverified

- No production hosting or proxy limits, production database engine/version, production upload path, disk capacity, or live store volume were available.
- No full backup or restore was executed; no MySQL 8 instance, second server, or S3-compatible emulator/provider was available. The archive-size envelope is an estimate based on read-only benchmark table metadata, not a measured production dump.
- No database was modified and no migration or feature code was created in this phase.
