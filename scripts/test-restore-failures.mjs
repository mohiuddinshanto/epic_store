import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import lockModule from "./lib/restore-lock.cjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const check = args.find(a => a.startsWith("--case="))?.slice("--case=".length) || "ALL";

const tempRoot = await mkdtemp(join(tmpdir(), "phase3-failures-"));
const filesDest = join(tempRoot, "uploads");
const archivePath = join(tempRoot, "source.zip");
await mkdir(filesDest, { recursive: true });

const testAccessKey = randomBytes(24).toString("hex");
const testSecretKey = randomBytes(40).toString("hex");
const objects = new Map();
let mockServer;
let endpoint;
let connection;
let originalStorageConfig;
let originalStorageUpdatedAt;
const ownedRestoreSchemas = new Set();
const recoveryVerifiedSchemas = new Set();
let allSelectedCasesPassed = false;
const activeProcs = new Set();

function spawnNode(scriptArgs, env) {
  const proc = spawn(process.execPath, scriptArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  activeProcs.add(proc);
  let stdout = ""; let stderr = "";
  proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", c => { stdout += c; });
  proc.stderr.on("data", c => { stderr += c; });
  const closed = new Promise((resolveRun, reject) => { proc.once("error", reject); proc.once("close", (code, signal) => resolveRun({ code, signal, stdout, stderr })); });
  return { proc, closed, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

function lastJson(text) {
  const matches = [...text.matchAll(/\n\{/g)];
  if (!matches.length) throw new Error(`No JSON output found in: ${text.slice(-500)}`);
  return JSON.parse(text.slice(matches.at(-1).index + 1));
}

async function tableContents(db) {
  const [tables] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [db]);
  const out = {};
  for (const { name } of tables) {
    const [rows] = await connection.query(`SELECT * FROM \`${db}\`.\`${String(name).replaceAll("`", "``")}\``);
    out[name] = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Buffer.isBuffer(value) ? { type: "Buffer", hex: value.toString("hex") } : value instanceof Date ? value.toISOString() : value])));
  }
  return out;
}

async function tableCounts(db) {
  const [tables] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [db]);
  const out = {};
  for (const { name } of tables) {
    const [[row]] = await connection.query(`SELECT COUNT(*) AS n FROM \`${db}\`.\`${String(name).replaceAll("`", "``")}\``);
    out[name] = Number(row.n);
  }
  return out;
}

async function getSettings() {
  const [[row]] = await connection.query("SELECT storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
  return row?.storageConfig ?? null;
}

function snapshotObjects() {
  return Object.fromEntries([...objects.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, createHash("sha256").update(v).digest("hex")]));
}

function redactChildText(value) {
  let text = String(value || "").replaceAll(target.url.toString(), "<DATABASE_URL>");
  for (const [secret, label] of [
    [decodeURIComponent(target.url.password || ""), "<DB_PASSWORD>"],
    [testAccessKey, "<TEST_ACCESS_KEY>"],
    [testSecretKey, "<TEST_SECRET_KEY>"],
  ]) {
    if (secret) text = text.replaceAll(secret, label);
  }
  return text.replace(/(password|secret(?:_access)?_key|token|authorization)(["'\s:=]+)[^\s,"'}]+/gi, "$1$2<REDACTED>");
}

function childDiagnostic(result) {
  return JSON.stringify({
    exitCode: result.code,
    signal: result.signal,
    stdout: redactChildText(result.stdout),
    stderr: redactChildText(result.stderr),
  }, null, 2);
}

async function readJournalSnapshot() {
  try {
    const journal = JSON.parse(await readFile(lockModule.lockPath(target.database), "utf8"));
    if (journal.database === target.database) {
      for (const key of ["stageDb", "oldDb"]) {
        if (typeof journal[key] === "string" && /^restore_(?:stage|old)_[0-9]+_[0-9]+$/.test(journal[key])) ownedRestoreSchemas.add(journal[key]);
      }
    }
    return journal;
  } catch (error) {
    return { unavailable: true, reason: error.code || error.message };
  }
}

function safeJournalSnapshot(journal) {
  if (journal?.unavailable) return journal;
  const { token: _token, ...safe } = journal;
  return { ...safe, token: "<REDACTED>" };
}

async function schemaSnapshot(db) {
  if (!db || (db !== target.database && !/^restore_(?:stage|old)_[0-9]+_[0-9]+$/.test(db))) return null;
  const [rows] = await connection.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME",
    [db],
  );
  const counts = {};
  for (const { name } of rows) {
    const [[row]] = await connection.query(`SELECT COUNT(*) AS n FROM \`${db}\`.\`${String(name).replaceAll("`", "``")}\``);
    counts[name] = Number(row.n);
  }
  return { schema: db, tables: counts };
}

async function startMock() {
  mockServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      const bucket = parts.shift() || "";
      const key = parts.join("/");
      const id = `${bucket}/${key}`;
      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") || "";
        const contents = [...objects.entries()]
          .filter(([k]) => k.startsWith(`${bucket}/`) && k.slice(bucket.length + 1).startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `<Contents><Key>${k.slice(bucket.length + 1).replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</Key><Size>${v.length}</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>`)
          .join("");
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
        return;
      }
      if (req.method === "HEAD" || req.method === "GET") {
        const bytes = objects.get(id);
        if (!bytes) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { "content-length": bytes.length, etag: `"${createHash("md5").update(bytes).digest("hex")}"` });
        if (req.method === "HEAD") res.end(); else res.end(bytes);
        return;
      }
      if (req.method === "PUT") {
        const chunks = []; for await (const c of req) chunks.push(c);
        objects.set(id, Buffer.concat(chunks));
        res.writeHead(200, { etag: "\"ok\"" }); res.end(); return;
      }
      if (req.method === "DELETE") { objects.delete(id); res.writeHead(204); res.end(); return; }
      res.writeHead(501); res.end();
    } catch { res.writeHead(500); res.end("mock error"); }
  });
  await new Promise((r, j) => { mockServer.once("error", j); mockServer.listen(0, "127.0.0.1", r); });
  endpoint = `http://127.0.0.1:${mockServer.address().port}`;
}

async function lockExists() {
  return stat(lockModule.lockPath(target.database)).then(() => true, () => false);
}

// Starting restore involves archive verification and child-process startup;
// the phase lock may take longer than 20 seconds on a freshly rebuilt DB.
async function waitForPhase(phase, timeoutMs = 90_000, cutoverState = null) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const rec = JSON.parse(await readFile(lockModule.lockPath(target.database), "utf8"));
      if (rec.database === target.database) {
        for (const key of ["stageDb", "oldDb"]) {
          if (typeof rec[key] === "string" && /^restore_(?:stage|old)_[0-9]+_[0-9]+$/.test(rec[key])) ownedRestoreSchemas.add(rec[key]);
        }
      }
      if ((!phase || rec.phase === phase) && (!cutoverState || rec.databaseCutoverState === cutoverState)) return rec;
    } catch {}
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for restore lock phase ${phase}/${cutoverState || "*"}`);
}

try {
  connection = await mysql.createConnection({
    host: target.url.hostname,
    port: Number(target.url.port || 3306),
    user: decodeURIComponent(target.url.username),
    password: decodeURIComponent(target.url.password),
    database: target.database,
    charset: "utf8mb4",
  });
  const baseEnv = {
    ...process.env,
    DATABASE_URL: target.url.toString(),
    UPLOADS_DIR: filesDest,
    RESTORE_ALLOWED_ROOTS: tempRoot,
    S3_ACCESS_KEY_ID: testAccessKey,
    S3_SECRET_ACCESS_KEY: testSecretKey,
  };

  // Seed source archive
  const seeded = await spawnNode([join(ROOT, "scripts", "test-backup-integration.mjs"), `--database=${target.database}`, `--confirm-db=${target.database}`, `--keep-archive=${archivePath}`], baseEnv).closed;
  assert.equal(seeded.code, 0, `seed backup failed: ${seeded.stderr}`);

  // The disposable test DB can contain references to the three Phase 1 media
  // paths while its previous configured folder has already been removed. Give
  // the automatic pre-restore backup a real, temporary local source for them.
  const mediaFixtures = [
    ["products/fixture/deep/product.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64")],
    ["banners/home/desktop/hero.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64")],
    ["categories/featured/icons/category.svg", Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"><text>\u09AC\u09BE\u0982\u09B2\u09BE</text></svg>\n")],
  ];
  for (const [relative, bytes] of mediaFixtures) {
    const path = join(filesDest, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { mode: 0o600 });
  }
  const [[previousStorage]] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  assert.ok(previousStorage, "temporary local storage fixture requires the seeded StoreConfig row");
  originalStorageConfig = previousStorage.storageConfig;
  originalStorageUpdatedAt = previousStorage.updatedAt;
  const appKeyText = process.env.APP_ENCRYPTION_KEY;
  assert.ok(appKeyText && appKeyText.length >= 32, "temporary local storage fixture requires APP_ENCRYPTION_KEY");
  const fixtureStorage = { provider: "local", folderPath: filesDest, publicBaseUrl: "https://backup-phase1.invalid/uploads" };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(appKeyText.slice(0, 32)), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(fixtureStorage), "utf8"), cipher.final()]);
  const storageConfig = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${encrypted.toString("base64")}` });
  await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [storageConfig]);
  await startMock();

  const bucket = "failure-dest";
  const prefix = "pfx/uploads";
  // Pre-existing untouched object + pre-existing object that will be overwritten during restore
  const unrelatedKey = `${bucket}/${prefix}/keep-me.txt`;
  const overwriteKey = `${bucket}/${prefix}/fixture/deep/product.png`;
  objects.set(unrelatedKey, Buffer.from("untouched-preexisting"));
  objects.set(overwriteKey, Buffer.from("original-preexisting-product"));

  const countsBefore = await tableCounts(target.database);
  const settingsBefore = await getSettings();
  const objectsBefore = snapshotObjects();
  const restoreArgs = [
    join(ROOT, "scripts", "restore-backup.mjs"),
    "--archive", archivePath,
    `--confirm-db=${target.database}`,
    "--storage-dest=s3",
    "--files-dest", filesDest,
    "--s3-endpoint", endpoint,
    "--s3-region", "us-east-1",
    "--s3-bucket", bucket,
    "--s3-prefix", prefix,
    "--public-base-url", `${endpoint}/${bucket}/${prefix}`,
    "--on-conflict=overwrite",
  ];

  const results = {};

  async function runFailurePoint(label, failAt) {
    const res = await spawnNode([...restoreArgs, `--fail-at=${failAt}`], baseEnv).closed;
    assert.notEqual(res.code, 0, `${label}: injected failure ${failAt} must exit non-zero`);
    assert.deepEqual(await tableCounts(target.database), countsBefore, `${label}: DB counts changed after rollback`);
    assert.deepEqual(await getSettings(), settingsBefore, `${label}: storage settings changed before/after rollback`);
    assert.deepEqual(snapshotObjects(), objectsBefore, `${label}: S3 objects not rolled back cleanly`);
    assert.equal(await lockExists(), false, `${label}: maintenance lock was not cleared`);
    assert.match(`${res.stdout}\n${res.stderr}`, /rollback|RESTORE_FAILED/i, `${label}: failure must report rollback outcome`);
    results[label] = { failAt, exitCode: res.code, dbRestored: true, settingsUnchanged: true, objectsRolledBack: true, lockCleared: true, rollbackReported: true };
  }

  async function runIndependentRollback(label, failAt) {
    const res = await spawnNode([...restoreArgs, `--fail-at=${failAt}`], baseEnv).closed;
    assert.notEqual(res.code, 0, `${label}: injected failure ${failAt} must exit non-zero`);
    assert.deepEqual(await tableCounts(target.database), countsBefore, `${label}: database rollback did not execute independently`);
    assert.deepEqual(await getSettings(), settingsBefore, `${label}: database contents changed after rollback`);
    assert.equal(await lockExists(), true, `${label}: rollback failure must retain the recovery lock`);
    assert.match(`${res.stdout}\\n${res.stderr}`, /FAILED:.*rollback|rollback.*failed/i, `${label}: failure must report rollback outcome`);
    const previousAccess = process.env.S3_ACCESS_KEY_ID;
    const previousSecret = process.env.S3_SECRET_ACCESS_KEY;
    process.env.S3_ACCESS_KEY_ID = testAccessKey;
    process.env.S3_SECRET_ACCESS_KEY = testSecretKey;
    let recovered;
    try { recovered = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 }); }
    finally {
      if (previousAccess === undefined) delete process.env.S3_ACCESS_KEY_ID; else process.env.S3_ACCESS_KEY_ID = previousAccess;
      if (previousSecret === undefined) delete process.env.S3_SECRET_ACCESS_KEY; else process.env.S3_SECRET_ACCESS_KEY = previousSecret;
    }
    assert.equal(recovered.status, "RECOVERED", `${label}: stale recovery failed: ${JSON.stringify(recovered)}`);
    assert.deepEqual(snapshotObjects(), objectsBefore, `${label}: stale recovery did not restore external objects`);
    assert.equal(await lockExists(), false, `${label}: stale recovery did not clear the lock`);
    results[label] = { failAt, databaseRollbackExecuted: true, rollbackErrorReported: true, staleRecovery: recovered.status, externalStateRestored: true };
  }

  if (check === "ALL" || check === "B" || check === "F1" || check === "S1") await runFailurePoint("F1", "during-object-writes");
  if (check === "ALL" || check === "B") await runIndependentRollback("B-storage-rollback", "storage-rollback");
  if (check === "ALL" || check === "B") await runIndependentRollback("B-file-rollback", "file-rollback");
  if (check === "ALL" || check === "F2" || check === "S1") await runFailurePoint("F2", "after-object-writes");
  if (check === "ALL" || check === "F3" || check === "S1") await runFailurePoint("F3", "after-swap");

  if (check === "ALL" || check === "C") {
    const completedRun = spawnNode([...restoreArgs, "--fail-at=checklist-writing"], baseEnv);
    await waitForPhase("PRE_BACKUP");
    const completed = await completedRun.closed;
    const diagnostic = childDiagnostic(completed);
    assert.notEqual(completed.code, 0, `C: checklist-writing injection must exit non-zero\n${diagnostic}`);
    const afterComplete = await tableCounts(target.database);
    assert.ok(afterComplete.product > 0 && afterComplete.category > 0 && afterComplete.user > 0, `C: expected restored fixture tables to remain after RESTORE_COMPLETE\ncounts=${JSON.stringify(afterComplete)}\n${diagnostic}`);
    assert.match(`${completed.stdout}\n${completed.stderr}`, /not-attempted-after-commit|RESTORE_COMPLETED_WITH_CLEANUP_ERROR/i, `C: must report post-commit cleanup boundary\n${diagnostic}`);
    assert.equal(await lockExists(), false, `C: RESTORE_COMPLETE cleanup failure must clear the lock\n${diagnostic}`);
    results.C = { restoredDatabaseKept: true, lockCleared: true, rollback: "not-attempted-after-commit" };
  }

  if (check === "A" || check === "ALL") {
    const before = await tableCounts(target.database);
    const contentsBeforeA = await tableContents(target.database);
    const failedRun = spawnNode([...restoreArgs, "--fail-at=after-old-rename-and-rollback"], baseEnv);
    await waitForPhase("PRE_BACKUP");
    const failed = await failedRun.closed;
    const diagnostic = childDiagnostic(failed);
    const journal = await readJournalSnapshot();
    const safeJournal = safeJournalSnapshot(journal);
    const targetAfterFailure = await schemaSnapshot(target.database);
    const oldDbAfterFailure = await schemaSnapshot(journal.oldDb);
    const failureEvidence = `child=${diagnostic}\njournal=${JSON.stringify(safeJournal, null, 2)}\ntargetSchema=${JSON.stringify(targetAfterFailure)}\noldDbSchema=${JSON.stringify(oldDbAfterFailure)}`;
    assert.notEqual(failed.code, 0, `A: expected injected rename failure\n${failureEvidence}`);
    assert.deepEqual(targetAfterFailure?.tables, {}, `A: failed original-database rollback must not expose partial target tables\n${failureEvidence}`);
    assert.equal(await lockExists(), true, `A: failed original-database rollback must retain the recovery lock\n${failureEvidence}`);
    assert.match(`${failed.stdout}\n${failed.stderr}`, /FAILED:.*database rollback|during database rollback/i, `A: rollback failure must be reported\n${failureEvidence}`);

    assert.ok(oldDbAfterFailure?.schema === journal.oldDb && Object.keys(oldDbAfterFailure.tables).length > 0, `A: original tables must remain preserved in this test's journaled oldDb\n${failureEvidence}`);
    const recoveredA = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 });
    assert.equal(recoveredA.status, "RECOVERED", `A: recovery after retained lock failed: ${JSON.stringify(recoveredA)}`);
    assert.deepEqual(await tableCounts(target.database), before, "A: recovery must restore original row counts after rollback failure");
    assert.deepEqual(await tableContents(target.database), contentsBeforeA, "A: recovery must restore complete original row contents and primary keys after rollback failure");
    assert.equal(await lockExists(), false, "A: recovery must clear the retained lock");
    for (const name of ownedRestoreSchemas) recoveryVerifiedSchemas.add(name);
    results.A = {
      child: JSON.parse(diagnostic),
      journalBeforeRecovery: safeJournal,
      targetSchemaBeforeRecovery: targetAfterFailure,
      oldDbSchemaBeforeRecovery: oldDbAfterFailure,
      originalRowsPreserved: true,
      recoveredAfterFailure: true,
      lockRetainedThenCleared: true,
    };
  }

  if (check === "D" || check === "ALL") {
    const before = await tableCounts(target.database);
    const contentsBefore = await tableContents(target.database);
    const localRestoreArgs = restoreArgs.map(value => value === "--storage-dest=s3" ? "--storage-dest=local" : value);
    const killed = spawnNode([...localRestoreArgs, "--hold-after-old-rename-ms=30000"], baseEnv);
    await waitForPhase("DATABASE_CUTOVER", 20_000, "OLD_DATABASE_PRESERVED");
    const exited = killed.closed;
    killed.proc.kill("SIGKILL");
    await exited;
    const previousAccess = process.env.S3_ACCESS_KEY_ID;
    const previousSecret = process.env.S3_SECRET_ACCESS_KEY;
    process.env.S3_ACCESS_KEY_ID = testAccessKey;
    process.env.S3_SECRET_ACCESS_KEY = testSecretKey;
    let recovered;
    try { recovered = await lockModule.recoverStaleRestoreLock(target.url.toString()); }
    finally {
      if (previousAccess === undefined) delete process.env.S3_ACCESS_KEY_ID; else process.env.S3_ACCESS_KEY_ID = previousAccess;
      if (previousSecret === undefined) delete process.env.S3_SECRET_ACCESS_KEY; else process.env.S3_SECRET_ACCESS_KEY = previousSecret;
    }
    assert.equal(recovered.status, "RECOVERED", "D: stale recovery failed after killing between renames");
    assert.deepEqual(await tableCounts(target.database), before, "D: real row counts not restored after process kill");
    assert.deepEqual(await tableContents(target.database), contentsBefore, "D: complete original row contents, primary keys and fields not restored after process kill");
    for (const name of ownedRestoreSchemas) recoveryVerifiedSchemas.add(name);
    results.D = { killedAt: "OLD_DATABASE_PRESERVED", recovered: recovered.status, realRowsRestored: true, completeRowsRestored: true, primaryKeysCompared: true };
  }

  if (check === "ALL" || check === "L1") {
    // 1. Concurrent restore blocked
    const first = spawnNode([...restoreArgs, "--hold-lock-ms=8000"], baseEnv);
    await waitForPhase("PRE_BACKUP");
    const second = await spawnNode(restoreArgs, baseEnv).closed;
    assert.notEqual(second.code, 0, "L1: concurrent restore must be blocked");
    assert.match(`${second.stdout}\n${second.stderr}`, /already running|restore lock exists/i, "L1: must report active lock");
    const firstExit = await first.closed;
    assert.equal(firstExit.code, 0, `L1: first restore should finish cleanly: ${first.stderr}`);
    const firstEvidence = lastJson(first.stdout);
    if (firstEvidence.preRestoreBackup) await rm(firstEvidence.preRestoreBackup, { force: true }).catch(() => {});
    assert.equal(await lockExists(), false, "L1: lock cleared after first restore");

    // 2. Stale lock from a killed restore recovered
    objects.set(unrelatedKey, Buffer.from("untouched-preexisting"));
    objects.set(overwriteKey, Buffer.from("original-preexisting-product"));
    const beforeKillSettings = await getSettings();
    const beforeKillCounts = await tableCounts(target.database);
    const beforeKillObjs = snapshotObjects();
    const killed = spawnNode([...restoreArgs, "--hold-after-swap-ms=15000"], baseEnv);
    const saved = await waitForPhase("DATABASE_CUTOVER", 20_000, "DATABASE_SWAPPED");
    const closed = killed.closed;
    killed.proc.kill("SIGKILL");
    await closed;
    assert.equal(await lockExists(), true, "L1: killed restore must leave stale lock");
    const prevKey = process.env.S3_ACCESS_KEY_ID;
    const prevSecret = process.env.S3_SECRET_ACCESS_KEY;
    process.env.S3_ACCESS_KEY_ID = testAccessKey;
    process.env.S3_SECRET_ACCESS_KEY = testSecretKey;
    let recovery;
    try {
      recovery = await lockModule.recoverStaleRestoreLock(target.url.toString());
    } finally {
      if (prevKey === undefined) delete process.env.S3_ACCESS_KEY_ID; else process.env.S3_ACCESS_KEY_ID = prevKey;
      if (prevSecret === undefined) delete process.env.S3_SECRET_ACCESS_KEY; else process.env.S3_SECRET_ACCESS_KEY = prevSecret;
    }
    assert.equal(recovery.status, "RECOVERED", `L1: expected RECOVERED, got ${JSON.stringify(recovery)}`);
    assert.equal(await lockExists(), false, "L1: stale lock must be cleared after recovery");
    assert.deepEqual(await tableCounts(target.database), beforeKillCounts, "L1: DB counts changed after stale recovery");
    assert.deepEqual(await getSettings(), beforeKillSettings, "L1: settings changed after stale recovery");
    assert.deepEqual(snapshotObjects(), beforeKillObjs, "L1: S3 objects not rolled back after stale recovery");
    results.L1 = { concurrentBlocked: true, stalePid: saved.pid, staleRecovery: recovery.status, lockCleared: true, objectsRolledBack: true };
  }

  allSelectedCasesPassed = true;
  console.log(JSON.stringify({ status: "PASS", check, database: target.database, results }, null, 2));
} finally {
  for (const proc of activeProcs) if (proc.exitCode === null) proc.kill("SIGKILL");
  if (connection) {
    await readJournalSnapshot();
    for (const name of recoveryVerifiedSchemas) await connection.query(`DROP DATABASE IF EXISTS \`${name}\``).catch(() => {});
    if (originalStorageConfig !== undefined && !(await lockExists().catch(() => true))) {
      await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [originalStorageConfig, originalStorageUpdatedAt]).catch(() => {});
    }
    await connection.end();
  }
  if (mockServer) await new Promise(r => mockServer.close(r));
  if (allSelectedCasesPassed) await rm(tempRoot, { recursive: true, force: true });
  else console.error(`[test-recovery-evidence] preserved temporary evidence at ${tempRoot}`);
}
