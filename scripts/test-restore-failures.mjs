import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat } from "node:fs/promises";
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
let schemasBefore = new Set();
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
  const [sRows] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
  schemasBefore = new Set(sRows.map(r => r.name));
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
    results[label] = { failAt, exitCode: res.code, dbRestored: true, settingsUnchanged: true, objectsRolledBack: true, lockCleared: true };
  }

  if (check === "ALL" || check === "F1" || check === "S1") await runFailurePoint("F1", "during-object-writes");
  if (check === "ALL" || check === "F2" || check === "S1") await runFailurePoint("F2", "after-object-writes");
  if (check === "ALL" || check === "F3" || check === "S1") await runFailurePoint("F3", "after-swap");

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

  console.log(JSON.stringify({ status: "PASS", check, database: target.database, results }, null, 2));
} finally {
  for (const proc of activeProcs) if (proc.exitCode === null) proc.kill("SIGKILL");
  if (connection) {
    const [dbs] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    for (const r of dbs) if (!schemasBefore.has(r.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(r.name)) await connection.query(`DROP DATABASE IF EXISTS \`${r.name}\``).catch(() => {});
    await connection.end();
  }
  if (mockServer) await new Promise(r => mockServer.close(r));
  await rm(tempRoot, { recursive: true, force: true });
}
