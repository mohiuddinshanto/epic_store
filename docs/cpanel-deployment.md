# Historical cPanel deployment note — not applicable to Hostinger Managed Node.js

This document describes a prior cPanel/Passenger target. The current target is Hostinger hPanel Managed Node.js, whose instructions are in [hostinger-deployment.md](hostinger-deployment.md). Do not use its Passenger, shell, path, startup, or restart instructions for Hostinger.

**Status: READY AFTER HOSTING CONFIRMATION.** The project is a dynamic Next.js 15 App Router application served by a custom Node/Express server. This guide describes the required host capabilities and a new-database deployment. It does not authorize or perform a production deployment.

## Hosting compatibility matrix

| Requirement | Classification | Project evidence / condition |
|---|---|---|
| cPanel Node.js application support | REQUIRES HOSTING CONFIRMATION | The provider must enable Node applications and Passenger/Application Manager or an equivalent supported Node startup mechanism. cPanel documents Application Manager as optional provider-enabled functionality. |
| Static-only or PHP-only hosting | UNSUPPORTED | The storefront uses server rendering, a Node API and server-side database access; it cannot run as a static file site or PHP-only application. |
| Node.js version | REQUIRES HOSTING CONFIRMATION | The project declares Node `>=20.9.0`. Next.js 15 documents Node 18.18+; use Node 20.9+ (prefer the host's supported Node 20 or 22 package) and build under the same major version used at runtime. |
| Passenger startup file | REQUIRES CODE CHANGE | `app.js` was added as Passenger's conventional startup filename and loads the existing `server.js`. The provider must permit the app to bind Passenger's assigned `PORT`. |
| Custom server / Next.js App Router | REQUIRES HOSTING CONFIRMATION | The app uses Next.js 15 with App Router, Express API routes, SSR, and a custom server. It requires a persistent Node process and reverse-proxy routing; it is not a static export. Verify the host's Passenger/Node setup with the smoke checks below. |
| MySQL database | REQUIRES HOSTING CONFIRMATION | Prisma uses the MySQL provider and `mysql2`. Verify the offered MySQL/MariaDB version and grants. MySQL 8 and the provider's exact version were not tested here. |
| Fresh schema migrations | REQUIRES HOSTING CONFIRMATION | `guarded-prisma-migrate-deploy.mjs` applies all project migrations to a newly created database. The DB user needs migration DDL rights within that database (`CREATE`, `ALTER`, `INDEX`, foreign-key/reference and related rights). |
| Application restore staging privileges | REQUIRES HOSTING CONFIRMATION | Restore creates and drops generated staging/old schemas and renames tables across schemas. It needs `CREATE DATABASE`, `DROP DATABASE`, cross-schema `RENAME TABLE`, and sufficient table/data privileges. Shared plans may not grant these. `RESTORE_ENABLED` defaults off in production. |
| SSH / cPanel Terminal | REQUIRES HOSTING CONFIRMATION | Needed for `npm ci`, build, guarded migrations, diagnostics and local CLI administration. If shell access is unavailable, the provider must document an equivalent build/deploy and migration path. |
| Environment-variable injection | REQUIRES HOSTING CONFIRMATION | Runtime variables can be set in the application configuration only if the provider enables the required Passenger environment support. Confirm how one-off migration commands receive `DATABASE_URL` without shell-history exposure. |
| Persistent writable media | REQUIRES CODE CHANGE | Production startup now requires absolute writable `UPLOADS_DIR`, outside the application directory. It must survive release replacement and must not be inside a temporary build directory. |
| Persistent backup and recovery state | REQUIRES CODE CHANGE | Production startup requires absolute writable `BACKUP_DIR` and `RESTORE_STATE_DIR`, outside the application directory. Keep backup archives outside the public document root and retain restore state during recovery. |
| File upload request limits | REQUIRES HOSTING CONFIRMATION | Product image uploads use a 10 MiB in-memory Multer limit. Apache/NGINX/proxy limits must allow the intended request size; provider limits and Node memory quota are unknown. Archive upload is disabled. |
| Cron | REQUIRES HOSTING CONFIRMATION | cPanel may expose Cron Jobs, but providers can disable it. The app has no backup scheduler/retention policy; in-process push and abandoned-checkout timers need the Node app process to remain available. |
| Background process policy | REQUIRES HOSTING CONFIRMATION | Passenger must keep/restart the app process and allow its in-process timers. Shared-host resource policies, sleep behavior, worker count and execution limits are provider-specific. |
| `mysql` / `mysqldump` executables | SUPPORTED | Normal app backup/restore uses Node `mysql2` and the project ZIP libraries; it does not require system `mysql` or `mysqldump`. Legacy `backup-db.mjs` and `restore-db.mjs` do require those executables or configured paths. |
| ZIP / archive support | SUPPORTED | ZIP creation/validation uses the project's `yazl`/`yauzl` packages, not system `zip`/`unzip`. Disk quota, temp space, CPU and large archive limits still require confirmation. |
| Atomic rename and hard links | REQUIRES HOSTING CONFIRMATION | Backup publication uses a same-directory hard link with no-clobber semantics; restore journals and file promotion depend on filesystem operations. Confirm hard-link support and same-filesystem atomic rename for configured paths. |
| HTTPS / proxy / cookies | REQUIRES HOSTING CONFIRMATION | `server.js` and the API trust one proxy hop; secure session cookies depend on correct HTTPS forwarding. Configure the final origin in `FRONTEND_URL`, enable TLS, and verify the host's proxy headers. |
| Apache/NGINX proxy routing | REQUIRES HOSTING CONFIRMATION | The domain must route requests to the Passenger Node app at the selected base URL. Do not configure an independent PHP/static document root to shadow the Node routes. |
| CPU, RAM, disk and execution limits | REQUIRES HOSTING CONFIRMATION | Historical local test evidence measured about 110 MiB restore child RSS for a large fixture; that is not a hosting capacity guarantee. Ask the provider for Node memory/CPU/process limits and disk headroom for pre-backup, staging DB, media copy, temp archive and rollback data. |
| Live S3/object storage | REQUIRES HOSTING CONFIRMATION | S3-compatible code exists; only local mocks were tested. Outbound HTTPS, credentials, provider ACL behavior and egress limits are unverified. |

cPanel's Node installation guide lists provider-installed Node packages including 20 and 22, and says providers must enable the relevant Passenger/Node packages. Its standard Passenger startup filename is `app.js`; it documents `server.js` as a custom startup file requiring server-side Apache configuration. This project uses the `app.js` wrapper to avoid requiring a custom Apache include. See [cPanel Node.js application guide](https://docs.cpanel.net/knowledge-base/web-services/how-to-install-a-node.js-application/) and [Application Manager requirements](https://docs.cpanel.net/cpanel/software/application-manager/). Next.js 15's version-specific minimum is documented in [Next.js 15 installation](https://nextjs.org/docs/15/pages/getting-started/installation). Exact availability remains a question for the hosting provider.

## Required package capabilities

Before ordering or using a package, ask the provider to confirm all of these:

1. Node 20.9+ (Node 20 or 22 preferred), npm, and a Linux runtime compatible with Prisma and `sharp` native packages.
2. cPanel Node Application Manager / Passenger or equivalent, one long-running Node application, `app.js` startup, assigned `PORT`, graceful restart, and environment variables.
3. SSH/Terminal and permission to run project-local `npm ci`, `npm run build`, Node migration commands and diagnostics.
4. A new MySQL/MariaDB database and a dedicated user with DDL privileges in that database. For application restore, also confirm schema create/drop and cross-schema rename privileges; if unavailable, leave app restore disabled.
5. Three writable persistent paths outside the application release and public document root: media, backup archives, and recovery state. Confirm directory quotas and that Node can create directories/files there.
6. Adequate account disk quota and temporary disk for application build, upload processing, automatic pre-restore backup, restore staging and rollback. Ask for per-process memory, CPU, wall-clock, file-size and process-count limits.
7. HTTPS for the production domain, correct reverse-proxy forwarding of protocol/host, and the desired domain/subdomain mapping.
8. Whether Cron Jobs, outbound SMTP/HTTPS, S3-compatible endpoints, and scheduled long-running CLI jobs are allowed. These are optional and must not be assumed.

If any Node/Passenger, storage, database, or resource requirement is unavailable, do not deploy the affected operation. In particular, keep `RESTORE_ENABLED` unset/false when staging privileges or durable recovery storage are unavailable.

## Environment variable names

Set runtime values in the cPanel application's private environment configuration where available. Do not commit real values or paste them into chat. `DATABASE_URL` includes the new database's host, name, user and password; encode reserved URL characters in the password.

| Variable | Use |
|---|---|
| `DATABASE_URL` | New production MySQL/MariaDB connection. Never use `store_db`, `_test`, or `_bench`. |
| `NODE_ENV` | `production`; cPanel may set this from its deployment environment selector. |
| `LOCAL_DEMO_MODE` | `false`; demo fixtures must not run in production. |
| `PORT` | Supplied by Passenger/application manager; do not hard-code a production port. |
| `UPLOADS_DIR` | Persistent absolute media root, outside the application directory. |
| `BACKUP_DIR` | Persistent absolute archive directory, outside the app and public document root. |
| `RESTORE_STATE_DIR` | Persistent absolute lock/journal directory, outside the application directory. |
| `RESTORE_ENABLED` | Keep unset or `false` until restore requirements are confirmed; then set `true` to expose restore. |
| `FRONTEND_URL` | Exact HTTPS origin for this store. |
| `APP_ENCRYPTION_KEY` | Stable unique secret, at least 32 characters. |
| `SETTINGS_ENC_KEY` | Separate stable unique secret, at least 32 characters. |
| `INITIAL_ADMIN_SETUP_TOKEN` | Temporary random token of at least 32 characters, used for first onboarding and then removed. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional web-push configuration. |
| `INTERNAL_API_URL` | Optional internal origin for server-side fetches; defaults to loopback and `PORT`. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Only if configured storage/restore uses an S3-compatible provider. |

`HOST` is optional; production defaults to `127.0.0.1`. `MYSQL_PATH` and `MYSQLDUMP_PATH` are only for legacy database utility scripts, not the normal app archive path.

## Fresh production database and first ADMIN

Do this only during the later deployment, after receiving explicit authorization and confirming the actual database name. This task did not create or migrate a production database.

1. In the host database panel, create a **new** database and dedicated user. Grant only that user the project-required permissions on that new database. Do not import dummy records or old test data.
2. Set the secure `DATABASE_URL` for the Node app and deployment shell without recording its value in shell history.
3. Run the guarded migration command from the project root, using the exact new name:

   ```sh
   node scripts/guarded-prisma-migrate-deploy.mjs --confirm-db=<new-production-database-name>
   ```

   This applies the project's migration history only. Do not run either backfill script as part of initial deployment.
4. Set `INITIAL_ADMIN_SETUP_TOKEN` in the private app environment to a unique random value at least 32 characters long. Open `/onboarding` only over HTTPS, enter that token and create the initial ADMIN/store settings. Remove the token from cPanel environment configuration immediately after successful onboarding and restart the app. The endpoint is rate limited and becomes unavailable after onboarding is complete.
5. If the token is unavailable, use the project reset-password CLI only after reviewing its effect; it promotes an existing matching email to ADMIN. Do not run it with an unverified email or against an existing store database.

## Deployment procedure

1. Confirm the package capabilities above. Do not upload or deploy until Node, Passenger, database, path, quota and proxy requirements are answered.
2. Create the app directory under the account home, outside `public_html` (for example `~/apps/epic-store`). Keep `UPLOADS_DIR`, `BACKUP_DIR` and `RESTORE_STATE_DIR` in separate persistent home directories. Set owner-only permissions and ensure the cPanel app user owns them.
3. Upload the repository source and `package-lock.json` to the app directory. Do not upload `.env`, local databases, `node_modules`, old media, local backup archives or test fixtures. Keep the app root distinct from the domain's public document root.
4. Set the Node application to production and select Node 20.9+ (prefer host-supported Node 20/22). Configure `app.js` as startup file, the application root as the source directory, and the domain/base URL as the full store origin. Configure the environment names above. Passenger must provide `PORT`.
5. In the host shell, select the same Node/npm version as the app. Install the lockfile dependencies and build on the target Linux runtime so Prisma and `sharp` use compatible binaries:

   ```sh
   cd ~/apps/epic-store
   npm ci --include=dev
   npm run build
   ```

   The build command runs Prisma client generation, API TypeScript compilation and `next build`; it does not run migrations. Keep dev dependencies installed because the current TypeScript Next config imports the bundle analyzer and the build uses TypeScript. Do not run an automatic dependency-prune step without first changing and validating that config.
6. Create the new database, apply migrations and create the initial ADMIN using the previous section. Do not import any old dummy data.
7. Start/restart through the host's application manager. On a standard Passenger setup, cPanel documents a `tmp/restart.txt` restart marker. Only use that method if the provider confirms its Passenger setup supports it; do not launch a second manual server against the same app.
8. Configure the primary domain and HTTPS certificate in the host's supported domain/TLS workflow. Set the exact origin in `FRONTEND_URL`. Verify forwarded HTTPS and host headers before accepting login sessions.
9. Verify `/`, `/shop`, `/admin`, `/api/health` (if enabled), product image upload/read, login/logout, cookie `Secure` behavior, CORS, logs, and persistent data after a host-managed app restart. Do not test restore against production as a smoke check.
10. Keep `RESTORE_ENABLED=false` until the provider confirms all restore privileges, disk and recovery-state behavior. Only then may a separately authorized dry run and restore be performed on an isolated disposable database with representative media.

## Media, backup and cron

`UPLOADS_DIR` is required in production and is mounted by Express at `/uploads`; product media can also use the configured object-storage provider. Configure the store's local media root to a persistent path beneath this approved storage area and set its public URL to the HTTPS site path. Confirm the host permits 10 MiB image upload requests and allows the application to write and serve those files. Keep code releases and media directories separate.

The application backup uses Node/Prisma/MySQL client code and ZIP libraries; no system `mysqldump` is needed. Use the authenticated Backup & Restore admin panel to create a server-side backup, then download/store a copy off-host through an access-controlled process. `BACKUP_DIR` must be private and persistent. External archive upload is disabled; arbitrary external archives cannot be restored. The restore UI additionally requires the matching completed server backup record/digests and `RESTORE_ENABLED=true`.

There is no built-in backup scheduler or retention policy. cPanel Cron Jobs availability is provider-controlled. Do not schedule the raw `create-backup.mjs` CLI as if it were restore-eligible: standalone CLI output does not create the app's trusted `BackupJob` record. Until a supported scheduled-backup workflow is added, use the admin panel for application archives and the provider's account/database backup service for independent scheduled snapshots. Avoid deleting backup archives, restore journals, locks, or retained rollback data through rotation.

## Failed deployment and recovery

- If startup fails, keep the prior release directory and all three persistent data directories. Read the host's Passenger application logs and server logs; do not expose stack traces or environment values in customer responses.
- If a code release fails before migrations, switch back to the prior release using the host's supported deployment workflow and restart the one app process.
- Migrations are additive but do not have an automatic rollback. If a migration fails, stop and inspect the migration log and schema using the provider-supported database tools. Do not run a restore or reset against production as an improvised fix.
- If application restore is enabled and a restore reports `RECOVERY_REQUIRED`, keep the lock and all stage/old database and file state. The app should remain in maintenance. Ask the provider to confirm the required permissions and preserve persistent recovery directories before any manual action.
- Use the provider's database/account snapshot restore process only with an explicitly selected backup and a planned maintenance window. Database and media snapshots must correspond to the same point in time.

## Test status for this target

**TESTED AND PASSED locally:** source syntax and TypeScript checks listed in the final task report; prior MariaDB 10.4 backup/restore targeted tests and isolated fixtures. **NOT TESTED:** cPanel/Passenger startup, host TLS proxy, MySQL 8 or the provider's MariaDB, cPanel grants, cron, native hosting filesystem semantics, quotas, production onboarding and live S3. **REQUIRES HOSTING CONFIRMATION:** every provider-dependent item in the matrix above. No deployment success is claimed.
