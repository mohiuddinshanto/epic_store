# EPIC Store — Hostinger Cloud Startup Managed Node.js

**Current status: NOT READY FOR HOSTINGER DEPLOYMENT.** The application is prepared for Hostinger's managed Node.js startup contract, but persistent writable storage has not been confirmed for this account, Hostinger's build/runtime treatment of development dependencies has not been confirmed, and no Hostinger deployment or database operation was performed.

This guide is for **Hostinger hPanel Managed Node.js Web App** only. It does not use cPanel, Passenger, a VPS, a custom public port, or SSH. The project is a dynamic Next.js 15 application served by one custom Node/Express server. Hostinger lists Next.js as a supported frontend and backend framework and provides the app's assigned `PORT` through its managed runtime. See [Hostinger's Node.js deployment guide](https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/) and [Node.js limits](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/).

## Readiness gates

Do not deploy this release until all of these have a confirmed answer:

1. **Durable storage:** Hostinger confirms a writable path or volume that survives redeploy, restart, and rollback, outside `hbuilds` and `public_html`. Confirm capacity, permissions, backup behavior, and whether the same path is visible to every app process. No such location is assumed here.
2. **Persistent media:** Configure either that confirmed local path or an independently provisioned S3-compatible service in the store's Storage settings. The existing code has an S3-compatible provider type named `hostinger-object-storage`, but this project has no evidence that a bucket is included or provisioned on the Cloud Startup plan. Confirm endpoint, region, public URL/CDN behavior, bucket policy, ACL support, and object lifecycle with the actual provider. Upload, read, list, delete, and backup inclusion still need a controlled test.
3. **Private backup/recovery paths:** Confirm separate private, durable writable paths for `BACKUP_DIR` and `RESTORE_STATE_DIR`. They must not be web-served. App startup intentionally fails when any of the three storage paths is absent or points inside Hostinger's managed deployment directories.
4. **Build dependencies:** Confirm the managed build installs the locked `devDependencies` and retains packages needed by the deployed app. `npm run build` invokes TypeScript and `next.config.ts` imports `@next/bundle-analyzer`, currently a dev dependency. Hostinger documents `npm ci` for npm projects with a lockfile but does not document whether its build sets `NODE_ENV=production` or prunes dev dependencies. Do not proceed if the build/runtime environment omits a required package.
5. **Database:** Create a new empty MariaDB database/user in hPanel and confirm the actual engine/version and that the user can run the checked-in migrations inside that database. No CREATE DATABASE, DROP DATABASE, cross-schema rename, or administrative grant is needed for a fresh `prisma migrate deploy`; those privileges are not assumed. This does not qualify the database for application restore.
6. **Reverse proxy:** Confirm the managed app supplies `PORT` and forwards HTTPS/protocol and host information as expected. Express currently trusts one proxy hop; verify secure session cookies and Origin checks through the real Hostinger proxy before accepting customer logins.

The public Hostinger deployment guide states that each deploy creates a new build and that files in `hbuilds` and `public_html` are overwritten. No filesystem path outside those directories is documented there as durable app storage. Ask Hostinger support for account-specific confirmation rather than deriving a data path from the build layout.

## Exact hPanel build settings

Use the application root that contains `package.json`, `package-lock.json`, `app.js`, `server.js`, `next.config.ts`, and `prisma/`.

| hPanel field | Value |
|---|---|
| Framework preset | **Next.js** (backend/full-stack preset if hPanel separates the Next.js choices; keep it as a managed Node app, not static export) |
| Runtime | **Node.js** |
| Node.js version | **24.x**, the highest version listed by Hostinger and compatible with the declared project engine ranges. The local environment is Node 24.15.0; syntax and TypeScript checks passed there. A production build and Hostinger runtime check were not run. |
| Package manager | **npm** (the checked-in lockfile is `package-lock.json`) |
| Build command | **`npm run build`** for ordinary deployments |
| Output directory | Leave unset/blank for the backend custom-server deployment. Do not set `.next` as the whole app output; the runtime also needs `app.js`, `server.js`, `dist/`, Prisma files, and packages. If hPanel requires a value for its Next preset, stop and confirm the preset's custom-server behavior with Hostinger before deploying. |
| Entry file | **`app.js`** |
| Root directory | Repository root |
| Branch | `backup-system` only after the user has reviewed/published the desired source to the selected Git provider; no push is part of this task. |

`app.js` only requires `server.js`; it does not create a second Express or Next server. `server.js` now requires Hostinger's assigned `PORT` in production and does not choose a public port itself. Hostinger's docs say npm is run as part of managed deployment (not through SSH) and that npm uses `npm ci` when a lockfile is present. The project build command runs `prisma generate`, `tsc -p tsconfig.server.json`, and `next build`; it does **not** run migrations. Build and runtime dependency behavior remains a required Hostinger confirmation because the deployment tool's `NODE_ENV`/dev-dependency policy is not specified in its public docs. See [Hostinger's Prisma deployment guidance](https://www.hostinger.com/support/how-to-deploy-prisma-apps-on-hostinger-node-js-hosting/).

## Environment variable checklist

Enter values through hPanel's Environment variables control. Do not commit the production `.env`, paste credentials in source, or include secrets in build logs. Hostinger documents that server-side changes take effect after app restart; `NEXT_PUBLIC_*` values are inlined at build time. Remove any conflicting committed `.env` before deployment.

| Variable | Required / when | Handling |
|---|---|---|
| `DATABASE_URL` | Required for build/runtime Prisma configuration. Use the exact new hPanel DB name, user, host, and port; URL-encode reserved password characters. | Secret. Never share the full value or put it in a command-line confirmation argument. |
| `PORT` | Required at runtime. | Hostinger-managed; do not set a custom public port. Startup exits if missing or invalid. |
| `UPLOADS_DIR` | Required at runtime. | Absolute path only after Hostinger confirms it is durable, writable, and outside `hbuilds`/`public_html`. |
| `BACKUP_DIR` | Required at runtime. | Absolute private durable path, outside managed directories and web root. |
| `RESTORE_STATE_DIR` | Required at runtime. | Absolute private durable path, outside managed directories and web root. |
| `APP_ENCRYPTION_KEY` | Required runtime secret for encrypted store integrations/storage config. | Generate a unique random value of at least 32 characters. Keep it stable and private. |
| `SETTINGS_ENC_KEY` | Required runtime secret for encrypted tracking settings. | Separate unique random value of at least 32 characters; keep it stable and private. |
| `FRONTEND_URL` | Required runtime canonical HTTPS origin; also set before build so server-rendered URL generation cannot fall back to localhost. | Non-secret; use the final store origin, no trailing slash. |
| `INITIAL_ADMIN_SETUP_TOKEN` | Temporary, required for first onboarding only. | Secret, at least 32 characters. Add before onboarding and remove from hPanel immediately after the first ADMIN is created, then restart. |
| `RESTORE_ENABLED` | Set to `false` for production. | Keep false. Hostinger DB staging/rollback privileges are unconfirmed and restore requires more than a scoped database account. |
| `LOCAL_DEMO_MODE` | Set to `false`. | Never enable demo/seed operations against production. |
| `NODE_ENV` | Runtime production mode. | Let hPanel set it if it does so; `server.js` sets production mode unless started with the local `--dev` flag. |
| `APP_URL` | Optional absolute application URL used by server-side links. | Set to the same HTTPS origin if Hostinger confirms it is required by the app flow. |
| `INTERNAL_API_URL` | Optional override for server-side API calls. | Normally omit; the app derives a local URL from `PORT`. Do not use the public URL unless internal routing requires it. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional admin web-push delivery. | Private key is secret. Push delivery is best effort on a managed process with no always-on worker. |
| `NEXT_PUBLIC_SITE_URL` | Optional build-time sitemap fallback. | If set, it is public and requires redeploy after a change. Prefer `FRONTEND_URL`. |
| `DATABASE_CONNECTION_LIMIT`, `DATABASE_POOL_TIMEOUT` | Optional Prisma pool tuning. | Set only after checking Hostinger DB connection limits; do not guess. |
| `API_CACHE_MAX_ENTRIES`, `API_BRIDGE_TIMEOUT_MS`, `ORDER_SCALE_QUERY_PROFILE` | Optional tuning/diagnostic values. | Defaults are in code. Do not change for initial deploy without a measured need. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Optional restore CLI credentials only; ordinary media provider credentials are stored in encrypted `StoreConfig`. | Do not add unless an authorized restore workflow specifically requires them. Restore remains disabled. |
| `RESTORE_ALLOWED_ROOTS`, `BACKUP_RATE_LIMIT_MAX`, `MYSQLDUMP_PATH`, `ANALYZE`, `API_BRIDGE_PORT`, `HOST` | Optional specialized controls/legacy tooling. | Omit for initial Hostinger deployment. Do not assign the public `PORT` through `API_BRIDGE_PORT`. |

Payment, courier, email, and object-storage credentials entered in the admin settings UI are database values protected by `APP_ENCRYPTION_KEY`; they are not required in hPanel unless a specific integration's documentation says otherwise.

## Fresh production database and first migration

1. In hPanel create a **new empty** production database and a dedicated application user assigned only to it. Never reuse `store_db`, `_test`, or `_bench` databases. Confirm hPanel's actual MariaDB/MySQL engine, version, host, port, DB name, and user grants.
2. Add `DATABASE_URL` in hPanel before deploying. Do not place credentials in `.env.example` or logs. Hostinger's database guide uses `127.0.0.1` for its own MySQL service; use the actual value hPanel displays.
3. Confirm the user can create/alter/index tables and foreign keys within its assigned database. No production migration was run as part of this preparation.
4. For the **first deployment only**, if hPanel's build-command field allows this complete command, use the guarded wrapper followed by the normal build, replacing the placeholder with the exact new database name shown in hPanel:

   ```text
   node scripts/guarded-prisma-migrate-deploy.mjs --confirm-db=<exact-new-database-name> && npm run build
   ```

   The wrapper compares the confirmation to the database name parsed from `DATABASE_URL` and invokes `prisma migrate deploy`; it does not reset, seed, backfill, create a database, or use `db push`. The migration runs only when this manually selected command is used. After the first successful deploy, change hPanel's build command back to `npm run build` before later code deploys. If hPanel rejects a compound command or does not expose a safe one-time build command, **stop** and ask Hostinger for a supported one-off migration mechanism; no SSH workaround is assumed.
5. Keep the first schema fresh: do not run demo/admin seed scripts or import old records. Initial ADMIN setup is through the onboarding page below.

This is a proposed operator procedure, not evidence that the Hostinger DB grants, MariaDB version, build command, or migrations have been exercised. If a migration fails, keep the database intact and inspect hPanel build logs; do not reset it.

## Initial ADMIN onboarding

1. Confirm the fresh production schema is migrated and the storage/startup gates are resolved.
2. Set `INITIAL_ADMIN_SETUP_TOKEN` in hPanel to a random temporary value of at least 32 characters. Keep it out of source control and messages.
3. Restart/redeploy the app, then open `https://<store-origin>/onboarding` and create the store's first ADMIN using the temporary token. The API limits attempts and serializes first-run setup with a database named lock.
4. Remove `INITIAL_ADMIN_SETUP_TOKEN` in hPanel and restart the app. Verify an unauthenticated request cannot repeat initial setup and test ADMIN sign-in over HTTPS.

No onboarding was performed here.

## Media, backup and restore

Hostinger states that `hbuilds` and `public_html` are deployment-managed and overwritten. The server now rejects all three required local data paths if they include either managed directory, and requires absolute writable paths. That prevents accidental use of release files but does not prove that another path is persistent. Do not deploy until Hostinger confirms one.

The storage UI supports local files and an S3-compatible provider. The provider config is stored encrypted in the database; the app stores objects under a product prefix and scopes object listing/deletion to that prefix. This is code support only. No Hostinger bucket, external provider, public URL, credentials, ACL behavior, or live object operation was confirmed. Use a provider with documented persistence and access controls, then perform a disposable upload/read/list/delete and backup completeness check before production use. Keep missing-media validation enabled.

Application backup archives and restore journals are local filesystem artifacts under `BACKUP_DIR`/`RESTORE_STATE_DIR`; do not point them at deployment output, a public web root, or an unverified temporary folder. The archive can include required media references, and backup creation fails closed for missing referenced local media. The standard app backup and restore UI is ADMIN-protected and archive upload is disabled. Production restore stays disabled (`RESTORE_ENABLED=false`) until Hostinger confirms staging DB creation/drop, cross-schema table rename, temporary disk, and durable recovery state. A normal hPanel-scoped DB user is not assumed to have those capabilities. Keep the storefront usable with restore disabled.

If backup archives cannot be stored durably, use a provider-supported database/account backup plus an independently configured media provider. Do not represent those separate snapshots as a tested, point-in-time-consistent app backup.

## Cron and background work

No hPanel cron job is created or recommended for this release. The inspected app currently runs a best-effort push backlog sweep every 15 minutes and abandoned-checkout cleanup at startup and every 24 hours. Restore lock checks run in the web process. These are not request handlers, but Hostinger does not support always-running workers; in-process timers can be interrupted by restarts and should not be treated as guaranteed delivery/retention services. There is no inspected standalone scheduled backup script that creates the trusted `BackupJob` provenance needed by the restore UI. Do not schedule raw backup CLI output and assume it is restore-eligible.

Hostinger documents Cron Jobs as UTC and limited to about 30 minutes, with the app environment not inherited unless explicitly loaded. A cron command would need the exact account path and a secure env-file arrangement after deployment. There is no task-specific script that justifies creating one now. If a future change adds a one-shot job, inspect that script and then derive its command from the actual hPanel-provided Node/config paths; do not copy an example path as an account value.

## Failed deploy and rollback

- Hostinger says a failed build leaves the existing live version in place. Review Deployments/build logs and Runtime logs from hPanel; do not expose environment values in support messages.
- For a bad code release, use hPanel's Deployments → earlier successful version / instant rollback control. Hostinger reports keeping the live version and up to two earlier successful builds subject to disk/inode usage. Confirm the exact hPanel option available to this account.
- Code rollback does not reverse database migrations or restore deleted media. Keep migrations additive/backward compatible and use a forward fix if a migration has already applied. Do not treat the app restore UI as an available fallback.
- Before any redeploy, confirm data directories are separate from the build and retained. Do not manually edit files under `hbuilds` or `public_html`.

## Post-deployment smoke checklist

Only run these after the storage, build dependency, DB, and hPanel gates are resolved:

- hPanel shows a successful build and running app; `app.js` starts the single server and the runtime has a valid assigned `PORT`.
- HTTPS `/`, `/shop`, and `/onboarding` load; verify final domain and redirects.
- First ADMIN can sign in/out; session cookie has `Secure`, expected `SameSite`, and `HttpOnly`; cookie-authenticated mutation with an untrusted Origin is rejected.
- `/api` routes work through the same-origin reverse proxy; no request exceeds Hostinger's ~120-second limit.
- Upload an approved test image through admin, read it back from a new browser session, list it, delete only that test object, and verify the product media URL. Repeat after app restart and a test redeploy only when using a disposable store/media fixture.
- Make an app backup only after confirming private durable storage and verify the completed job/archive and required media references. Do not run a production restore as a smoke test.
- Confirm `RESTORE_ENABLED=false`, external archive upload is unavailable, and no sensitive values appear in public responses or logs.
- Verify the app after hPanel restart and test an earlier-code rollback plan without changing the production DB or deleting data.
- Check admin background features are documented as best-effort; do not infer that an interval ran continuously from a successful HTTP smoke test.

## Evidence labels for this target

| Check | Status | Evidence / limit |
|---|---|---|
| hPanel / official framework support | TESTED AND PASSED (documentation review) | Hostinger lists managed Next.js, npm lockfile install behavior, build settings, deployment folders, and rollback controls. This does not exercise this account. |
| Startup entry delegation | TESTED AND PASSED (source inspection) | `app.js` loads `server.js` once. |
| Production port handling | TESTED AND PASSED (source check) | Production requires valid `PORT`; no fallback public port. Live Hostinger injection remains HOSTINGER CONFIRMATION REQUIRED. |
| Managed directory exclusion | TESTED AND PASSED (source check) | `UPLOADS_DIR`, `BACKUP_DIR`, and `RESTORE_STATE_DIR` reject path components `hbuilds` and `public_html`. Actual writable persistent paths remain HOSTINGER CONFIRMATION REQUIRED. |
| Local/S3 media operation | NOT TESTED | No Hostinger path/bucket or production credentials were available. |
| Fresh production MariaDB 10.5 migrations | NOT TESTED | No production DB created or connected; migration compatibility/grants require a later authorized isolated deployment. |
| Build on Hostinger and dev dependency availability | NOT TESTED | No production build was run; Hostinger install policy for dev deps at build/runtime needs confirmation. |
| HTTPS proxy, secure cookies, login, onboarding | NOT TESTED | Requires actual hPanel deployment and fresh DB. Source keeps one trusted proxy hop; verify it through Hostinger. |
| Restore | NOT AVAILABLE for production by default | `RESTORE_ENABLED=false`; no staging privileges or durable journal storage confirmed. |
| Cron | NOT TESTED / none configured | Existing timers are best effort; no separate eligible script was scheduled. |

