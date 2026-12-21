# Local backup restore runbook

The restore CLI accepts an archive path and requires `--confirm-db` to match the database in `DATABASE_URL`. It verifies the ZIP, manifest, every SHA-256 checksum and the SQL row-count declarations before it takes a lock or changes anything.

```powershell
$env:DATABASE_URL = 'mysql://<user>@<host>:3306/<target_database>'
$env:UPLOADS_DIR = 'C:\store\uploads'
$env:RESTORE_ALLOWED_ROOTS = 'C:\store\uploads;D:\store-restore-staging'
npm run restore-backup -- 'D:\backups\backup.zip' --confirm-db=<target_database> --files-dest 'D:\store-restore-staging\uploads' --dry-run
npm run restore-backup -- 'D:\backups\backup.zip' --confirm-db=<target_database> --files-dest 'D:\store-restore-staging\uploads'
```

`--files-dest` must be absolute and within `UPLOADS_DIR` or a path listed in `RESTORE_ALLOWED_ROOTS`. The destination is staged and checked before promotion. Local storage settings are remapped to the requested destination when `APP_ENCRYPTION_KEY` is available. S3 objects are not moved by this CLI.

The CLI makes a complete pre-restore archive before staging the incoming database. If import, promotion or verification fails, it restores the old table names and files and reports the rollback outcome. The old database schema, prior file tree and pre-restore archive are retained on success for operator review. A lock file in the operating-system temporary directory blocks app requests and concurrent restores; a later restore recovers stale state when its owning process has exited. Do not manually remove an active lock.

After success, verify the restored storefront and data before deleting retained old schemas or pre-restore archives. A restore to a different MySQL-family engine is warned as unverified.
