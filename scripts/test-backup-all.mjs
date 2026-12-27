// One command to test everything:  npm run test:backup:all
//
// Runs, in order: production build, typecheck, Phase 1 unit+integration
// tests, restore-method proof, Phase 1 HTTP test, Stages 2+4 HTTP test.
// All database work targets a disposable _test database only
// (EPIC_TEST_DB, default epic_test). Stops at the first failure and
// prints a summary. Pass --skip-build to reuse an existing build.

import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveTestDatabaseUrl } from "./lib/test-db-url.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skipBuild = process.argv.includes("--skip-build");
let databaseUrl, databaseName;
try {
  ({ url: databaseUrl, databaseName } = resolveTestDatabaseUrl("epic_test"));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
console.log(`Backup test suite against database "${databaseName}"`);

// Preflight: fail fast with a clear message if MariaDB is not reachable,
// instead of ECONNREFUSED deep inside a test.
{
  const url = new URL(databaseUrl);
  const host = decodeURIComponent(url.hostname);
  const port = Number(url.port || 3306);
  try {
    const mysql = (await import("mysql2/promise")).default;
    const connection = await mysql.createConnection({
      host, port,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: databaseName,
      connectTimeout: 5000,
    });
    await connection.query("SELECT 1");
    // A crashed earlier run can leave test fixtures behind (its cleanup
    // never ran); a leftover product referencing a deleted temp image
    // would fail every later backup. Remove only this suite's own
    // fixture patterns, only in the verified _test database.
    if (databaseName.endsWith("_test")) {
      const slugPatterns = ["fresh-product-%", "phase1-product-%", "restore-product-%", "failure-product-%"];
      const categoryPatterns = ["fresh-category-%", "phase1-category-%", "restore-category-%", "failure-category-%"];
      const emailPatterns = ["fresh-%@example.test", "phase1-%@example.test", "restore-%@example.test", "failure-%@example.test"];
      for (const pattern of slugPatterns) {
        await connection.query(
          "DELETE pi FROM `ProductImage` pi JOIN `Product` p ON p.id = pi.productId WHERE p.slug LIKE ?",
          [pattern],
        ).catch(() => {});
        await connection.query("DELETE FROM `Product` WHERE slug LIKE ?", [pattern]).catch(() => {});
      }
      for (const pattern of categoryPatterns) {
        await connection.query("DELETE FROM `Category` WHERE slug LIKE ?", [pattern]).catch(() => {});
      }
      for (const pattern of emailPatterns) {
        await connection.query(
          "DELETE s FROM `Session` s JOIN `User` u ON u.id = s.userId WHERE u.email LIKE ?",
          [pattern],
        ).catch(() => {});
        await connection.query("DELETE FROM `User` WHERE email LIKE ?", [pattern]).catch(() => {});
      }
    }
    await connection.end();
    console.log(`Database reachable at ${host}:${port}`);
  } catch (error) {
    console.error(`\nCannot connect to MariaDB at ${host}:${port} (database "${databaseName}"): ${error.code || error.message}`);
    console.error("Start MariaDB (XAMPP Control Panel -> MySQL -> Start), make sure the epic_test database exists, then re-run.");
    console.error("If MariaDB uses a different host, port, user or password, set EPIC_TEST_DATABASE_URL=mysql://<user>:<password>@<host>:<port>/epic_test before running.");
    process.exit(2);
  }
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  EPIC_TEST_DATABASE_URL: databaseUrl,
  BACKUP_PHASE1_TEST_DB: databaseName,
};

function run(label, command, args) {
  return new Promise((resolveRun) => {
    console.log(`\n=== ${label} ===`);
    console.log(`$ ${command} ${args.join(" ")}`);
    // Single command string with shell avoids DEP0190 on Windows .cmd shims.
    const child = process.platform === "win32"
      ? spawn([command.includes(" ") ? `"${command}"` : command, ...args].join(" "), { cwd: ROOT, env, stdio: "inherit", shell: true })
      : spawn(command, args, { cwd: ROOT, env, stdio: "inherit" });
    child.once("error", (error) => resolveRun({ label, ok: false, error: error.message }));
    child.once("exit", (code) => resolveRun({ label, ok: code === 0, code }));
  });
}

const steps = [];
if (!skipBuild) steps.push(["Production build", npm, ["run", "build"]]);
steps.push(
  ["Typecheck", npm, ["run", "typecheck"]],
  ["Test step delay guard", process.execPath, ["scripts/test-backup-delay-guard.mjs"]],
  ["Backup confirm guard", process.execPath, ["scripts/test-backup-confirm-guard.mjs"]],
  ["Media library guard", process.execPath, ["scripts/test-media-library-guard.mjs"]],
  ["Phase 1 unit + integration tests", process.execPath, ["scripts/test-backup-phase1.mjs"]],
  ["Stage 3 restore-method proof", process.execPath, ["scripts/test-restore-method.mjs"]],
  ["Phase 1 HTTP test (built app)", process.execPath, ["scripts/test-backup-phase1-http.mjs"]],
  ["Stages 2+4 HTTP test (upload/validate/restore/rollback)", process.execPath, ["scripts/test-backup-restore-http.mjs"]],
  ["Failure-coverage proof (kill/failure/rollback)", process.execPath, ["scripts/test-backup-failure-coverage.mjs"]],
  ["Fresh-install two-database + FK cycle proof", process.execPath, ["scripts/test-backup-fresh-install.mjs"]],
);

const results = [];
for (const [label, command, args] of steps) {
  const result = await run(label, command, args);
  results.push(result);
  if (!result.ok) break;
}
console.log("\n=== Summary ===");
for (const result of results) {
  console.log(`${result.ok ? "PASS" : "FAIL"} ${result.label}${result.code !== undefined && result.code !== 0 ? ` (exit ${result.code})` : ""}`);
}
const notRun = steps.length - results.length;
if (notRun > 0) console.log(`NOT RUN: ${notRun} step(s) after the first failure`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
else console.log("ALL BACKUP TESTS PASSED");
