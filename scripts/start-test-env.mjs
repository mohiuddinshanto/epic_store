// One-command local test environment for EPIC Store browser checks.
//
//   node scripts/start-test-env.mjs
//
// Starts the clean isolated MariaDB test instance on port 3307 only if it
// is not already running, verifies the server identity (@@port and
// @@datadir) before trusting it, then starts the app server on port 3100
// against epic_test with the browser-test folders. Refuses any other
// database or port. Never touches my.ini, the old XAMPP data folder, or
// port 3306. Stop with Ctrl+C: the app server stops and MariaDB is shut
// down cleanly (an abrupt kill can corrupt Aria system tables).

import { spawn, execFile } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MYSQL_BIN = "C:\\xampp\\mysql\\bin";
const DATA_DIR = "C:\\xampp\\mysql-test-data";
const DB_PORT = 3307;
const DB_NAME = "epic_test";
const APP_PORT = "3100";
const TEST_ROOT = path.join(tmpdir(), "epic-browser-test");

const dbOnly = process.argv[2] === "--db-only";
if ((process.argv.length > 2 && !dbOnly) || process.argv.length > 3) {
  console.error("Refusing: only optional argument is --db-only. It only ever uses epic_test on port 3307.");
  process.exit(2);
}
if (process.platform !== "win32") {
  console.error("Refusing: this launcher is for the local Windows XAMPP test instance only.");
  process.exit(2);
}

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mysqlExe = path.join(MYSQL_BIN, "mysql.exe");
const mysqldExe = path.join(MYSQL_BIN, "mysqld.exe");
for (const exe of [mysqlExe, mysqldExe]) {
  if (!existsSync(exe)) {
    console.error(`STOP: ${exe} not found. Nothing started.`);
    process.exit(1);
  }
}
if (!existsSync(path.join(DATA_DIR, "epic-clean-test-instance.txt"))) {
  console.error(`STOP: sentinel epic-clean-test-instance.txt missing in ${DATA_DIR}. Refusing to start an unverified data directory.`);
  process.exit(1);
}

function normalizeDir(value) {
  return String(value).replace(/\//g, "\\").replace(/\\+/g, "\\").replace(/\\+$/, "").toLowerCase();
}

function queryIdentity() {
  return new Promise((resolve) => {
    execFile(
      mysqlExe,
      ["--batch", "--skip-column-names", "-h", "127.0.0.1", "-P", String(DB_PORT), "-u", "root",
        "-e", "SELECT @@port, @@datadir, VERSION();"],
      { timeout: 5000 },
      (error, stdout) => {
        if (error) return resolve(null);
        const parts = String(stdout).trim().split("\t");
        if (parts.length < 3) return resolve(null);
        resolve({ port: Number(parts[0]), datadir: parts[1], version: parts[2] });
      },
    );
  });
}

function assertIdentity(identity, stage) {
  if (!identity) {
    console.error(`STOP (${stage}): cannot verify test server identity on port ${DB_PORT}. App server not started.`);
    process.exit(1);
  }
  if (identity.port !== DB_PORT || normalizeDir(identity.datadir) !== normalizeDir(DATA_DIR)) {
    console.error(
      `STOP (${stage}): server on port ${DB_PORT} reports port=${identity.port} datadir=${identity.datadir}, `
      + `expected port=${DB_PORT} datadir=${DATA_DIR}. Refusing to use it. App server not started.`,
    );
    process.exit(1);
  }
  console.log(`Identity OK (${stage}): MariaDB ${identity.version}, port ${identity.port}, datadir ${identity.datadir}`);
}

let identity = await queryIdentity();
if (identity) {
  assertIdentity(identity, "already-running");
} else {
  console.log(`Starting clean test MariaDB on port ${DB_PORT} ...`);
  // InnoDB writes foreign-key errors directly to stderr. Give mysqld a
  // real log file for stdout/stderr: inherited or ignored handles can be
  // reused by Windows for a data file after the parent terminal closes,
  // which is how an FK error once overwrote mysql\db.MAI.
  const mysqldLog = openSync(path.join(DATA_DIR, "mysqld-stdout.log"), "a");
  const child = spawn(mysqldExe, [
    "--no-defaults",
    "--basedir=C:\\xampp\\mysql",
    `--datadir=${DATA_DIR}`,
    `--port=${DB_PORT}`,
    "--bind-address=127.0.0.1",
    `--socket=${DATA_DIR}\\mysql.sock`,
    `--pid-file=${DATA_DIR}\\mysqld.pid`,
    `--log-error=${DATA_DIR}\\mysql-test-error.log`,
    "--character-set-server=utf8mb4",
    "--collation-server=utf8mb4_unicode_ci",
    "--innodb_buffer_pool_size=256M",
    "--max_allowed_packet=64M",
  ], { detached: true, stdio: ["ignore", mysqldLog, mysqldLog], windowsHide: true });
  child.unref();
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    identity = await queryIdentity();
    if (identity) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  assertIdentity(identity, "after-start");
}

if (dbOnly) {
  // Suite runs its own build; a running app server locks the Prisma
  // query-engine DLL and the build fails with EPERM. DB only here.
  console.log("MariaDB ready on port 3307 (db-only). Ctrl+C shuts it down cleanly.");
  const stop = () => {
    execFile(path.join(MYSQL_BIN, "mysqladmin.exe"), ["-h", "127.0.0.1", "-P", String(DB_PORT), "-u", "root", "shutdown"], { timeout: 30000 }, () => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await new Promise(() => {});
}
for (const sub of ["backups", "state", "uploads"]) {
  mkdirSync(path.join(TEST_ROOT, sub), { recursive: true });
}

console.log(`Starting app server on http://localhost:${APP_PORT} against ${DB_NAME} (port ${DB_PORT}) ...`);
const server = spawn(process.execPath, ["server.js"], {
  cwd: projectRoot,
  stdio: "inherit",
  env: {
    ...process.env,
    DATABASE_URL: `mysql://root@127.0.0.1:${DB_PORT}/${DB_NAME}`,
    PORT: APP_PORT,
    RESTORE_ENABLED: "true",
    BACKUP_DIR: path.join(TEST_ROOT, "backups"),
    RESTORE_STATE_DIR: path.join(TEST_ROOT, "state"),
    UPLOADS_DIR: path.join(TEST_ROOT, "uploads"),
  },
});
let shuttingDown = false;
function shutdownMariaDb() {
  return new Promise((resolve) => {
    execFile(
      path.join(MYSQL_BIN, "mysqladmin.exe"),
      ["-h", "127.0.0.1", "-P", String(DB_PORT), "-u", "root", "shutdown"],
      { timeout: 30000 },
      (error) => {
        if (error) console.error(`MariaDB clean shutdown failed: ${error.message}`);
        else console.log(`MariaDB on port ${DB_PORT} shut down cleanly.`);
        resolve();
      },
    );
  });
}
server.on("exit", async (code, signal) => {
  console.log(`App server exited (code=${code ?? "null"}, signal=${signal ?? "none"}).`);
  if (shuttingDown) await shutdownMariaDb();
  process.exit(code ?? 1);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("Stopping app server, then MariaDB cleanly ...");
    server.kill(signal);
    // If the app server ignores the signal, still shut MariaDB down.
    setTimeout(async () => { await shutdownMariaDb(); process.exit(1); }, 15000).unref();
  });
}
