import "dotenv/config";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import lockModule from "./lib/restore-lock.cjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const args = process.argv.slice(2);
const archive = resolve(args.find(arg => !arg.startsWith("--")) || "");
const filesDest = resolve(args.find(arg => arg.startsWith("--files-dest="))?.slice("--files-dest=".length) || "");
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
if (!args.some(arg => !arg.startsWith("--")) || !args.some(arg => arg.startsWith("--files-dest="))) throw new Error("Usage: node scripts/test-restore-startup-recovery.mjs <archive.zip> --files-dest=<path> --confirm-db=<name>");
const port = Number(process.env.RECOVERY_TEST_PORT || 3127);
const base = `http://127.0.0.1:${port}`;
const restoreScript = fileURLToPath(new URL("./restore-backup.mjs", import.meta.url));
const tsxCli = resolve("node_modules/tsx/dist/cli.mjs");
const results = [];
function captureRestoreProcess(child) {
  child.restoreStdout = "";
  child.restoreStderr = "";
  child.restoreClose = new Promise(resolvePromise => child.once("close", (code, signal) => resolvePromise({ code, signal })));
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", data => { child.restoreStdout += data; });
  child.stderr.on("data", data => { child.restoreStderr += data; });
  return child;
}
async function waitForPhase(child, expectedPhase, expectedState) {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (child.exitCode !== null) {
      const closed = await child.restoreClose;
      throw new Error(`Restore exited before ${expectedPhase}/${expectedState || "*"}; exitCode=${closed.code}; signal=${closed.signal}; stdout=${child.restoreStdout}; stderr=${child.restoreStderr}`);
    }
    try { const record = JSON.parse(await readFile(lockModule.lockPath(target.database), "utf8")); if (record.phase === expectedPhase && (!expectedState || record.databaseCutoverState === expectedState)) return record; } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 30));
  }
  throw new Error(`Timed out waiting for ${expectedPhase}/${expectedState || "*"}`);
}
async function startApp() {
  const child = spawn(process.execPath, [tsxCli, "server.js", "--dev"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  child.stderr.on("data", chunk => { output += chunk.toString(); });
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`App exited before listen: ${output.slice(-1000)}`);
    try { const response = await fetch(`${base}/api/store/status`); if (response.status === 200) return { child, output }; } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  }
  child.kill("SIGTERM"); throw new Error(`App did not become healthy: ${output.slice(-1000)}`);
}
async function startAppWithRecoveryRequired() {
  const child = spawn(process.execPath, [tsxCli, "server.js", "--dev"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  child.stderr.on("data", chunk => { output += chunk.toString(); });
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`App exited before recovery-required listen: ${output.slice(-1000)}`);
    if (output.includes("store ready on ")) return { child, get output() { return output; } };
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  }
  child.kill("SIGTERM"); throw new Error(`App did not listen with invalid recovery metadata: ${output.slice(-1000)}`);
}
async function stopApp(child) { if (child.exitCode === null) child.kill("SIGTERM"); await new Promise(resolvePromise => child.once("close", resolvePromise)); }
async function orderCount() {
  const url = new URL(process.env.DATABASE_URL);
  const connection = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: target.database });
  try { const [[row]] = await connection.query("SELECT COUNT(*) AS n FROM `Order`"); return Number(row.n); }
  finally { await connection.end(); }
}
function storageSettingKey() {
  const value = process.env.APP_ENCRYPTION_KEY;
  if (!value || value.length < 32) throw new Error("APP_ENCRYPTION_KEY is required for the startup recovery storage fixture");
  return Buffer.from(value.slice(0, 32));
}
function decryptStorageSetting(value, key) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed?.encrypted !== "string") return parsed;
  const parts = parsed.encrypted.split(".");
  if (parts.length !== 3) throw new Error("Unsupported encrypted storage fixture format");
  const [iv, tag, content] = parts.map(part => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8"));
}
function encryptStorageSetting(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const content = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${content.toString("base64")}` });
}
async function installStorageFixture() {
  const url = new URL(process.env.DATABASE_URL || "");
  if (url.pathname !== `/${target.database}`) throw new Error("DATABASE_URL changed from the confirmed startup test target");
  const connection = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: target.database, charset: "utf8mb4", timezone: "Z" });
  const key = storageSettingKey();
  const fixtureRoot = resolve(process.env.UPLOADS_DIR || join(process.cwd(), "public", "uploads"));
  const publicBaseUrl = "https://backup-phase1.invalid/uploads";
  const imageRefs = ["products/fixture/deep/product.png", "banners/home/desktop/hero.png", "categories/featured/icons/category.svg"];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64");
  for (const relative of imageRefs) {
    const path = join(fixtureRoot, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, relative.endsWith(".svg") ? Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"/>\n") : png);
  }
  const [rows] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  const previous = rows[0] ? { storageConfig: rows[0].storageConfig, updatedAt: rows[0].updatedAt } : null;
  const oldConfig = previous ? decryptStorageSetting(previous.storageConfig, key) : null;
  const effectivePublicBaseUrl = typeof oldConfig?.publicBaseUrl === "string" ? oldConfig.publicBaseUrl : publicBaseUrl;
  const encoded = encryptStorageSetting({ provider: "local", folderPath: fixtureRoot, publicBaseUrl: effectivePublicBaseUrl }, key);
  if (previous) await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [encoded]);
  else await connection.query("INSERT INTO StoreConfig (id, storeName, storageConfig, updatedAt) VALUES ('store-config-singleton', 'Startup recovery fixture', ?, CURRENT_TIMESTAMP(3))", [encoded]);
  await connection.end();
  return async () => {
    let recoveryLockPresent = true;
    try { await readFile(lockModule.lockPath(target.database)); }
    catch (error) { if (error.code === "ENOENT") recoveryLockPresent = false; else throw error; }
    if (recoveryLockPresent) {
      console.error("[test-startup-recovery] recovery lock remains; preserving temporary storage configuration for operator recovery");
      return;
    }
    const cleanup = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: target.database, charset: "utf8mb4", timezone: "Z" });
    try {
      if (previous) await cleanup.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [previous.storageConfig, previous.updatedAt]);
      else await cleanup.query("DELETE FROM StoreConfig WHERE id='store-config-singleton'");
    } finally { await cleanup.end(); }
  };
}
const cases = [
  { name: "during-import", flags: ["--hold-during-import-ms=15000"], phase: "IMPORT_DATABASE", state: "NOT_STARTED" },
  { name: "old-database-preserved", flags: ["--hold-after-old-rename-ms=15000"], phase: "DATABASE_CUTOVER", state: "OLD_DATABASE_PRESERVED" },
  { name: "after-database-swap", flags: ["--hold-after-swap-ms=15000"], phase: "DATABASE_CUTOVER", state: "DATABASE_SWAPPED" },
];
const restoreStorageFixture = await installStorageFixture();
try {
const normalApp = await startApp();
try {
  if (normalApp.output.includes("startup recovery required")) throw new Error("Normal startup reported an unexpected recovery failure");
  results.push({ point: "normal-startup-without-pending-recovery", apiStatus: 200, startupRecoveryRequired: false });
} finally { await stopApp(normalApp.child); }
for (const scenario of cases) {
  const before = await orderCount();
  const restore = captureRestoreProcess(spawn(process.execPath, [restoreScript, archive, `--confirm-db=${target.database}`, "--files-dest", filesDest, "--on-conflict=skip-identical", ...scenario.flags], { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] }));
  const saved = await waitForPhase(restore, scenario.phase, scenario.state);
  restore.kill("SIGKILL");
  await restore.restoreClose;
  const app = await startApp();
  try {
    const after = await orderCount();
    if (after !== before) throw new Error(`${scenario.name}: expected ${before} orders after recovery, found ${after}`);
    if (!app.output.includes("[restore-recovery] recovered stale restore")) throw new Error(`${scenario.name}: startup did not report stale recovery`);
    results.push({ point: scenario.name, databaseCutoverState: saved.databaseCutoverState, ordersBefore: before, ordersAfter: after, apiStatus: 200, startupRecoveryLogged: true });
  } finally { await stopApp(app.child); }
}
const beforeRollbackFailure = await orderCount();
const rollbackFailure = captureRestoreProcess(spawn(process.execPath, [restoreScript, archive, `--confirm-db=${target.database}`, "--files-dest", filesDest, "--on-conflict=skip-identical", "--fail-at=after-old-rename-and-rollback"], { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] }));
const rollbackJournal = await waitForPhase(rollbackFailure, "DATABASE_CUTOVER", "OLD_DATABASE_PRESERVED");
const rollbackExit = await rollbackFailure.restoreClose;
if (rollbackExit.code === 0) throw new Error("Injected rollback failure unexpectedly succeeded");
const rollbackApp = await startApp();
try {
  const after = await orderCount();
  if (after !== beforeRollbackFailure) throw new Error(`rollback failure startup recovery changed original order count (${beforeRollbackFailure} -> ${after})`);
  if (!rollbackApp.output.includes("[restore-recovery] recovered stale restore")) throw new Error("Startup did not recover the retained rollback-failure journal");
  results.push({ point: "interrupted-rollback-recovery", journalState: rollbackJournal.databaseCutoverState, restoreExitCode: rollbackExit.code, ordersBefore: beforeRollbackFailure, ordersAfter: after, startupRecoveryLogged: true });
} finally { await stopApp(rollbackApp.child); }
const invalidJournal = {
  database: target.database,
  stageDb: "unsafe_stage_name",
  oldDb: "unsafe_old_name",
};
await mkdir(lockModule.root, { recursive: true, mode: 0o700 });
await writeFile(lockModule.lockPath(target.database), JSON.stringify(invalidJournal), { encoding: "utf8", flag: "wx", mode: 0o600 });
const blockedApp = await startAppWithRecoveryRequired();
let invalidJournalVerified = false;
try {
  const response = await fetch(`${base}/api/store/status`);
  if (response.status !== 503 || response.headers.get("retry-after") !== "60") throw new Error(`Invalid journal did not keep maintenance protection (${response.status})`);
  if (!blockedApp.output.includes("startup recovery required (RECOVERY_REQUIRED)")) throw new Error("Startup did not report invalid recovery metadata");
  await readFile(lockModule.lockPath(target.database), "utf8");
  invalidJournalVerified = true;
  results.push({ point: "invalid-journal", apiStatus: response.status, startupReportedRecoveryRequired: true, lockRetained: true });
} finally {
  await stopApp(blockedApp.child);
  if (invalidJournalVerified) await rm(lockModule.lockPath(target.database), { force: true });
}
const afterInvalidRecoveryApp = await startApp();
try {
  if (afterInvalidRecoveryApp.output.includes("startup recovery required")) throw new Error("Startup remained blocked after the synthetic invalid journal was removed");
  results.push({ point: "startup-after-recovery-completed", apiStatus: 200, startupRecoveryRequired: false });
} finally { await stopApp(afterInvalidRecoveryApp.child); }
console.log(JSON.stringify({ status: "PASS", database: target.database, results }, null, 2));
} finally { await restoreStorageFixture(); }
