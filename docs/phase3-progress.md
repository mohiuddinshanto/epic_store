# Phase 3 verification progress

Branch: `backup-system`
Starting commit: `80149749c0152d49da78edc576bc477b9b6da370`
Current progress commit: `5b14bfa1575d308bf7fdc341f48f4b94330fb215`

## Infrastructure checkpoint

| Check | Status | Exact command | Last evidence | Commit |
|---|---|---|---|---|
| Read-only MariaDB probe | PASS | Node mysql2 probe against `store_db_test` (override from `.env`, no secret output) | `[probe] host=127.0.0.1:3306 database=store_db_test`; `[probe] SELECT 1=1` | 56e9360 |
| Read-only database inventory | PASS | Node mysql2 `SHOW DATABASES` with credentials kept in process memory | Names include `store_db_bench`, `store_db_bench_20k`, and `store_db_test`; no query or write to `store_db` | 76fd8c1 |
| Read-only benchmark row counts | PASS | Node mysql2 `SELECT COUNT(*)` on the three disposable databases | `store_db_test=101`; `store_db_bench_20k=20000`; `store_db_bench=100000` orders | 123bf92 |

Statuses below track the required automated Phase 3 runner results. Evidence from the earlier partial run is not promoted to PASS here; checks remain TODO until the full required check is run and recorded.

| ID | Status | Exact proof command | Last evidence | Commit |
|---|---|---|---|---|
| M1 Local to Local restore CLI | FAIL | `npm run verify:phase3 -- --only M1 --confirm-db=phase3_verify_test` | Fresh disposable database clone failed: node:internal/modules/run_main:107     triggerUncaughtException(     ^  Error: connect ECONNREFUSED 127.0.0.1:3306     at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/clone-test-database.mjs:17:27     at ModuleJob.run (node:internal/modules/esm/module_job:437:25)     at async node:internal/modules/esm/loader:639:26     at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {   errno: -4078,   code: 'ECONNREFUSED',   syscall: 'connect',   address: '127.0.0.1',   port: 3306,   fatal: true }  Node.js v24.15.0  | cba1e14 |
| M2 Local to S3 restore CLI | FAIL | `npm run verify:phase3 -- --only M2 --confirm-db=phase3_verify_test` | Fresh disposable database clone failed: node:internal/modules/run_main:107     triggerUncaughtException(     ^  Error: connect ECONNREFUSED 127.0.0.1:3306     at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/clone-test-database.mjs:17:27     at ModuleJob.run (node:internal/modules/esm/module_job:437:25)     at async node:internal/modules/esm/loader:639:26     at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {   errno: -4078,   code: 'ECONNREFUSED',   syscall: 'connect',   address: '127.0.0.1',   port: 3306,   fatal: true }  Node.js v24.15.0  | 51fb133 |
| M3 S3 to Local restore CLI | FAIL | `npm run verify:phase3 -- --only M3 --confirm-db=phase3_verify_test` | Fresh disposable database clone failed: node:internal/modules/run_main:107     triggerUncaughtException(     ^  Error: connect ECONNREFUSED 127.0.0.1:3306     at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/clone-test-database.mjs:17:27     at ModuleJob.run (node:internal/modules/esm/module_job:437:25)     at async node:internal/modules/esm/loader:639:26     at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {   errno: -4078,   code: 'ECONNREFUSED',   syscall: 'connect',   address: '127.0.0.1',   port: 3306,   fatal: true }  Node.js v24.15.0  | c13be71 |
| M4 S3 to S3 restore CLI | FAIL | `npm run verify:phase3 -- --only M4 --confirm-db=phase3_verify_test` | Fresh disposable database clone failed: node:internal/modules/run_main:107     triggerUncaughtException(     ^  Error: connect ECONNREFUSED 127.0.0.1:3306     at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/clone-test-database.mjs:17:27     at ModuleJob.run (node:internal/modules/esm/module_job:437:25)     at async node:internal/modules/esm/loader:639:26     at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {   errno: -4078,   code: 'ECONNREFUSED',   syscall: 'connect',   address: '127.0.0.1',   port: 3306,   fatal: true }  Node.js v24.15.0  | 21ce746 |
| P1 Missing S3 credentials | TODO | `npm run verify:phase3 -- --only P1` | Not yet run in this runner | 80149749 |
| P2 Wrong bucket | TODO | `npm run verify:phase3 -- --only P2` | Not yet run in this runner | 80149749 |
| P3 Unreachable endpoint | TODO | `npm run verify:phase3 -- --only P3` | Not yet run in this runner | 80149749 |
| P4 Unwritable destination | TODO | `npm run verify:phase3 -- --only P4` | Not yet run in this runner | 80149749 |
| P5 Destination outside allow-list | TODO | `npm run verify:phase3 -- --only P5` | Not yet run in this runner | 80149749 |
| P6 Collision abort | TODO | `npm run verify:phase3 -- --only P6` | Not yet run in this runner | 80149749 |
| P7 skip-identical and overwrite | TODO | `npm run verify:phase3 -- --only P7` | Not yet run in this runner | 80149749 |
| F1 Object-write failure rollback | TODO | `npm run verify:phase3 -- --only F1` | Not yet run in this runner | 80149749 |
| F2 Post-object/pre-swap rollback | TODO | `npm run verify:phase3 -- --only F2` | Not yet run in this runner | 80149749 |
| F3 Post-swap/pre-settings rollback | TODO | `npm run verify:phase3 -- --only F3` | Not yet run in this runner | 80149749 |
| F4 Kill and startup recovery at all injection points | TODO | `npm run verify:phase3 -- --only F4` | Not yet run in this runner | 80149749 |
| D1 Dry-run all migration combinations | TODO | `npm run verify:phase3 -- --only D1` | Not yet run in this runner | 80149749 |
| S1 Settings cutover follows verification | TODO | `npm run verify:phase3 -- --only S1` | Not yet run in this runner | 80149749 |
| L1 Concurrent restore and stale-lock recovery | TODO | `npm run verify:phase3 -- --only L1` | Not yet run in this runner | 80149749 |
| A1 Malicious/corrupt archive rejection | TODO | `npm run verify:phase3 -- --only A1` | Not yet run in this runner | 80149749 |
| T1 Maintenance response and clearing | TODO | `npm run verify:phase3 -- --only T1` | Not yet run in this runner | 80149749 |
| W1 Effective Windows journal ACL | FAIL | `npm run verify:phase3 -- --only W1 --confirm-db=phase3_verify_test` | Fresh disposable database clone failed: node:internal/modules/run_main:107     triggerUncaughtException(     ^  Error: connect ECONNREFUSED 127.0.0.1:3306     at file:///E:/Mohiuddin/Programimg%20hero/Vibe%20Code/Woocommerce/store-app/scripts/clone-test-database.mjs:17:27     at ModuleJob.run (node:internal/modules/esm/module_job:437:25)     at async node:internal/modules/esm/loader:639:26     at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5) {   errno: -4078,   code: 'ECONNREFUSED',   syscall: 'connect',   address: '127.0.0.1',   port: 3306,   fatal: true }  Node.js v24.15.0  | 5e409e4 |
| G1 Secret scan | TODO | `npm run verify:phase3 -- --only G1` | Not yet run in this runner | 80149749 |
| X1 100k backup and restore memory | TODO | `npm run verify:phase3 -- --only X1` | Not yet run in this runner | 80149749 |
| R1 Phase 1/2 regression | TODO | `npm run verify:phase3 -- --only R1` | Not yet run in this runner | 80149749 |
| Q1 Typecheck, lint, API/unit, browser twice | TODO | `npm run verify:phase3 -- --only Q1` | Not yet run in this runner | 80149749 |

## Next action

Runner entrypoint, npm script, `--only`, `--skip-slow`, fresh test database clone, table/JSON output, and per-check progress commits are implemented. Run `npm run verify:phase3 -- --only M1,M2,M3,M4,W1 --confirm-db=phase3_verify_test`; then add the missing dedicated handlers for P4/P5, F1-F4, D1, S1, L1, A1, T1, G1, X1, R1 and Q1. Keep unsupported checks failing; never report them as passing. Preserve `store_db_bench` (100,000 orders); never touch `store_db`.
