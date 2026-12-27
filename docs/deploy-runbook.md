# Historical order-scale deployment runbook — not the Hostinger procedure

This older runbook contains explicit `store_db` examples and backfill commands. It is not applicable to a fresh Hostinger production database. Follow [hostinger-deployment.md](hostinger-deployment.md) for the current hosting target; do not copy the database examples below.

The commands below require the database name in `.env` to be the intended production database. Every mutating script prints the host and database, then refuses to continue unless `--confirm-db` exactly matches that database. Never put the password in the confirmation argument.

## Deploy

1. Make and verify a full backup before changing the schema:

   ```sh
   npm run db:backup -- --confirm-db=store_db
   ```

   Record the printed backup path. Confirm the file exists, is non-empty, and contains the `Order` table before proceeding.

2. Apply pending migrations with Prisma's deployment command through the confirmation wrapper:

   ```sh
   npm run prisma:deploy:safe -- --confirm-db=store_db
   ```

   This runs `prisma migrate deploy`; it does not run `migrate dev`, reset, or `db push`.

3. Run both idempotent backfills, explicitly naming the production target and matching database:

   ```sh
   node scripts/backfill-order-attribution.mjs main --confirm-db=store_db
   node scripts/backfill-order-categories.mjs main --confirm-db=store_db
   ```

4. Verify order counts, benchmark tags, category mappings, and the three order-scale migration records:

   ```sh
   node scripts/verify-order-attribution-db.mjs main
   node scripts/verify-order-scale-db.mjs main
   ```

   The category mapping count should be nonzero when existing orders have categorized items. Investigate any unexpected count or verification error before routing traffic to the new application code.

## Roll back

Stop application writes, then restore the recorded SQL backup. The restore wrapper prints its target and requires the exact database confirmation:

```sh
npm run db:restore -- backups/<recorded-backup-file>.sql --confirm-db=store_db
```

The client prompts for the password. Verify the restored order count and migration state with the two read-only verification scripts above. Revert the application commit separately with `git revert <deployment-commit>`; do not edit migration history by hand.
