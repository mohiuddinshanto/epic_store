import "dotenv/config";
import assert from "node:assert/strict";
import express from "express";
import mysql from "mysql2/promise";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import lockModule from "./lib/restore-lock.cjs";
import maintenanceModule from "./lib/restore-maintenance.cjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const args = process.argv.slice(2);
const archive = resolve(args.find(value => !value.startsWith("--")) || "");
const filesDest = resolve(args.find(value => value.startsWith("--files-dest="))?.slice("--files-dest=".length) || "");
const confirmedDatabase = args.find(value => value.startsWith("--confirm-db="))?.slice("--confirm-db=".length);
if (confirmedDatabase !== "store_db_test") throw new Error("This maintenance regression requires exact confirmation for store_db_test");
const confirmedUrl = new URL(process.env.DATABASE_URL || "");
confirmedUrl.pathname = `/${confirmedDatabase}`;
process.env.DATABASE_URL = confirmedUrl.toString();
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
if (target.database !== "store_db_test") throw new Error("This maintenance regression is restricted to store_db_test");
if (!args.some(value => !value.startsWith("--")) || !args.some(value => value.startsWith("--files-dest="))) throw new Error("Usage: node scripts/test-restore-maintenance-no-kill.mjs <archive.zip> --files-dest=<path> --confirm-db=store_db_test");
const url = target.url;
const env = { ...process.env, DATABASE_URL: url.toString() };
if (new URL(env.DATABASE_URL).pathname !== "/store_db_test") throw new Error("DATABASE_URL verification failed");
const restoreScript = fileURLToPath(new URL("./restore-backup.mjs", import.meta.url));
const lockPath = lockModule.lockPath(target.database);
const fixtureRoot = resolve(process.env.UPLOADS_DIR || join(process.cwd(), "public", "uploads"));
const publicBaseUrlFallback = "https://backup-phase1.invalid/uploads";
const fixturePaths = ["products/fixture/deep/product.png", "banners/home/desktop/hero.png", "categories/featured/icons/category.svg"];
const fixturePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64");

function encryptionKey() {
  const value = process.env.APP_ENCRYPTION_KEY;
  if (!value || value.length < 32) throw new Error("APP_ENCRYPTION_KEY is required for the maintenance test fixture");
  return Buffer.from(value.slice(0, 32));
}
function readStorageSetting(value, key) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed?.encrypted !== "string") return parsed;
  const [iv, tag, content] = parsed.encrypted.split(".").map(part => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8"));
}
function encryptedStorageSetting(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const content = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${content.toString("base64")}` });
}
async function installMediaFixture() {
  const connection = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: target.database, charset: "utf8mb4", timezone: "Z" });
  const key = encryptionKey();
  for (const relative of fixturePaths) {
    const path = join(fixtureRoot, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, relative.endsWith(".svg") ? Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"/>\n") : fixturePng);
  }
  try {
    const [rows] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
    if (!rows.length) throw new Error("Expected disposable StoreConfig fixture row is missing");
    const previous = { storageConfig: rows[0].storageConfig, updatedAt: rows[0].updatedAt };
    const oldConfig = readStorageSetting(previous.storageConfig, key);
    const publicBaseUrl = typeof oldConfig?.publicBaseUrl === "string" ? oldConfig.publicBaseUrl : publicBaseUrlFallback;
    const configured = encryptedStorageSetting({ provider: "local", folderPath: fixtureRoot, publicBaseUrl }, key);
    await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [configured]);
    return async () => {
      let lockPresent = true;
      try { await readFile(lockPath); }
      catch (error) { if (error.code === "ENOENT") lockPresent = false; else throw error; }
      if (lockPresent) {
        console.error("[maintenance-test] restore lock remains; preserving temporary media configuration");
        return;
      }
      const cleanup = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: target.database, charset: "utf8mb4", timezone: "Z" });
      try { await cleanup.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [previous.storageConfig, previous.updatedAt]); }
      finally { await cleanup.end(); }
    };
  } finally { await connection.end(); }
}
function spawnRestore(extra = []) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [restoreScript, archive, `--confirm-db=${target.database}`, "--files-dest", filesDest, "--on-conflict=skip-identical", ...extra], { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk.toString(); });
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("close", (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
  });
}
async function waitForPhase(phase, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const record = JSON.parse(await readFile(lockPath, "utf8"));
      if (record.phase === phase) return record;
    } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 40));
  }
  throw new Error(`Restore phase ${phase} was not reached`);
}
async function assertMaintenance(base, label) {
  const [front, api] = await Promise.all([fetch(`${base}/`), fetch(`${base}/api/store/status`)]);
  for (const [name, response] of [["storefront", front], ["API", api]]) {
    const retryAfter = response.headers.get("retry-after");
    if (response.status !== 503 || !/^\d+$/.test(retryAfter || "") || Number(retryAfter) < 1) throw new Error(`${label} ${name} maintenance response was ${response.status}/${retryAfter}`);
  }
  return { storefront: front.status, api: api.status, retryAfter: front.headers.get("retry-after") };
}
async function assertAvailable(base, label) {
  const [front, api] = await Promise.all([fetch(`${base}/`), fetch(`${base}/api/store/status`)]);
  if (front.status !== 200 || api.status !== 200) throw new Error(`${label} traffic did not recover (${front.status}/${api.status})`);
  return { storefront: front.status, api: api.status };
}
async function listen(app) {
  const server = await new Promise((resolvePromise, reject) => {
    const value = app.listen(0, "127.0.0.1", () => resolvePromise(value));
    value.once("error", reject);
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

let cleanupStorage;
let server;
let syntheticLockOwned = false;
try {
  try { await readFile(lockPath); throw new Error("A pre-existing recovery lock exists; refusing maintenance test setup"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  cleanupStorage = await installMediaFixture();
  const app = express();
  app.use(maintenanceModule.createRestoreMaintenanceMiddleware(lockModule, () => env.DATABASE_URL));
  app.get("/", (_req, res) => res.status(200).send("ok"));
  app.get("/api/store/status", (_req, res) => res.status(200).json({ ok: true }));
  const listening = await listen(app);
  server = listening.server;
  const base = listening.base;

  const successWait = spawnRestore(["--hold-lock-ms=3000"]);
  await waitForPhase("PRE_BACKUP");
  const successDuring = await assertMaintenance(base, "successful restore in progress");
  const successExit = await successWait;
  if (successExit.code !== 0) throw new Error(`Successful restore failed: exit=${successExit.code}, signal=${successExit.signal}, stderr=${successExit.stderr}`);
  const afterSuccess = await assertAvailable(base, "after successful restore");
  cleanupStorage = await (async () => { await cleanupStorage(); return installMediaFixture(); })();

  const rollbackWait = spawnRestore(["--hold-lock-ms=3000", "--fail-at=during-db-import"]);
  await waitForPhase("PRE_BACKUP");
  const rollbackDuring = await assertMaintenance(base, "ordinary rollback in progress");
  const rollbackExit = await rollbackWait;
  if (rollbackExit.code === 0) throw new Error("Injected ordinary rollback unexpectedly succeeded");
  const afterRollback = await assertAvailable(base, "after ordinary rollback");

  const completedJournal = {
    token: randomBytes(16).toString("hex"), database: target.database,
    stageDb: "restore_stage_9999999999999_999999", oldDb: "restore_old_9999999999999_999999",
    pid: 2147483647, phase: "RESTORE_COMPLETE", databaseCutoverState: "RESTORE_COMPLETE",
    filesCutoverState: "FILES_PROMOTED", heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
  };
  await writeFile(lockPath, JSON.stringify(completedJournal), { encoding: "utf8", flag: "wx", mode: 0o600 });
  syntheticLockOwned = true;
  const afterCompletedRecovery = await assertAvailable(base, "after completed stale recovery");
  await readFile(lockPath).then(() => { throw new Error("Completed stale recovery did not clear its lock"); }, error => { if (error.code !== "ENOENT") throw error; });
  syntheticLockOwned = false;

  const invalidJournal = { database: target.database, stageDb: "unsafe_stage_name", oldDb: "unsafe_old_name" };
  await writeFile(lockPath, JSON.stringify(invalidJournal), { encoding: "utf8", flag: "wx", mode: 0o600 });
  syntheticLockOwned = true;
  const retainedDuring = await assertMaintenance(base, "invalid stale journal");
  await readFile(lockPath, "utf8");
  await rm(lockPath, { force: true });
  syntheticLockOwned = false;
  const afterManualRelease = await assertAvailable(base, "after operator cleared invalid test journal");

  console.log(JSON.stringify({ status: "PASS", database: target.database, processKillCasesRun: false, scenarios: {
    activeSuccessfulRestore: { during: successDuring, exitCode: successExit.code, after: afterSuccess },
    ordinaryRollback: { during: rollbackDuring, exitCode: rollbackExit.code, after: afterRollback },
    staleCompletedRecovery: { after: afterCompletedRecovery, lockCleared: true },
    invalidJournalRetention: { during: retainedDuring, lockRetained: true, afterTestLockRemoval: afterManualRelease },
  } }, null, 2));
} finally {
  if (server) await new Promise((resolvePromise, reject) => server.close(error => error ? reject(error) : resolvePromise()));
  if (syntheticLockOwned) await rm(lockPath, { force: true });
  if (cleanupStorage) await cleanupStorage();
}
