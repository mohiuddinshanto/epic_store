EPIC Store Backup & Restore: Remaining Work
Mohiuddin Shanto · 26 December 2026
Goal
One click creates a full backup (database and all uploaded images) that downloads to my PC. On a fresh install (deploy code, new database, set .env, create admin, upload ZIP, Restore) products, images, orders, customers, accounts and settings return as before. A compatible backup also restores into another EPIC Store. No signing key.
Rules for every stage
• Work on branch backup-system. The agent does not commit, merge, push or deploy, and does not change production configuration.
• Never touch store_db. Use only databases ending in _test.
• No installs, upgrades or npx prisma by the agent. Stop and ask if one is needed. Stop on EPERM and explain the cause.
• Do not delete node_modules/.prisma. Do not print secrets. Never commit .env or backup archives.
• Complete the code for Stages 1 to 4 in one run without waiting for approval between stages. Report once at the end. Never report an unrun test as passed.
• If something cannot be done safely, stop and report the blocker.
Current status
• Phase 1 (backup and resumable download) is implemented.
• Typecheck, build and the 6 Phase 1 tests passed before the latest import fix.
• Not yet run: rebuild after the fix, the HTTP test script, manual browser checks. Phase 2 has not started.
Stage 1: Finish Phase 1
I run these from the store-app folder and give the agent the full output:
npm run build
npm run test:backup:phase1:http
The agent fixes any failure without weakening tests, then asks me to re-run npm run typecheck and the 6 unit and integration tests.
Manual browser checks (mine, on epic_test only):
[ ] Warning appears before backup, progress updates, Resume and Unlock work
[ ] Download works in Chrome or Edge, and the part-file fallback message shows elsewhere
[ ] Storefront shows a clear message while orders are blocked
Gate: no Critical dependency warning, all tests pass, checks done. Then I commit.
Stage 2: Chunked upload and validation
No store data may change in this stage.
• Replace the 410 upload route with an admin-only, chunked, resumable upload with per-chunk and whole-file SHA-256.
• Validate in steps: format and schema version, checksums, paths (Zip Slip), sizes, compression ratio, SQL structure.
• Show source store, date and compatibility result. State that checksums do not prove who made the file.
• Test: interrupted upload, wrong or duplicate chunk, damaged, malicious and incompatible archives.
Gate: tests pass and the database is unchanged after every test.
Stage 3: Prove the restore method
The agent writes a script that proves the following on a _test database:
• No foreign key name collisions between staging and live tables, and correct names after cutover
• No foreign keys from excluded tables following a renamed table
• Cutover in a single multi-table RENAME TABLE statement
• Recovery when the process is killed before and after cutover, including image folders
Gate: I run the script at the end. Restore stays disabled until it passes.
Stage 4: Restore and rollback
• Admin only, password re-authentication, typed confirmation.
• Restore into the database in .env, without a second database if proven safe.
• Size check, verified safety backup, maintenance mode, staged import, verification, rollback.
• Keep the current server’s upload folder and base URL. Never use paths or URLs from the archive as destinations.
• Secrets encrypted with a different key are flagged for re-entry.
• RESTORE_ENABLED is off by default. Old data is never deleted automatically.
• Test: fresh install, live store, another store’s backup, new domain, and failure at every step.
Gate: every test passes, including a full backup and fresh-install restore on two _test databases.
Stage 5: Test on Hostinger (my work)
The agent writes the exact steps and environment variable names. I then:
1.  Commit and push backup-system after checking git status.
2.  Create a test subdomain with its own database, upload folder, backup folder and state folder, outside hbuilds and public_html.
3.  Deploy, back up, download, restore into a new empty database, and compare products, images and orders.
4.  Redeploy and confirm uploads and backups are still there.
Gate: all four work. If the folders do not survive a redeploy, stop and rethink storage.
Stage 6: Production
[ ] Export the live database and download the live uploads folder by hand first
[ ] Keep encryption keys from .env somewhere safe
[ ] Deploy with RESTORE_ENABLED off
[ ] Take the first backup, download it and open it
[ ] Turn restore on only when really needed, then off again
Instruction to the agent
Read this whole document. Finish all remaining code in Stages 1 to 4 without stopping. The gates are checks to pass before real use, not pauses in coding. Write one command that runs every test on _test databases. Stop early only if a safety rule requires it or the work cannot be done safely. At the end report: files changed, tests with output, what was not run or verified, and my steps for Stages 5 and 6.