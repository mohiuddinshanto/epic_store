import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import mysql from "mysql2/promise";
import { S3StorageProvider } from "./lib/storage-provider.mjs";
import lockModule from "./lib/restore-lock.cjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const check = args.find(a => a.startsWith("--case="))?.slice("--case=".length) || "ALL";

const tempRoot = await mkdtemp(join(tmpdir(), "phase3-preflight-"));
const allowedRoot = join(tempRoot, "allowed");
const outsideRoot = join(tempRoot, "outside");
const archivePath = join(tempRoot, "source.zip");
await mkdir(allowedRoot, { recursive: true });
await mkdir(outsideRoot, { recursive: true });

const testAccessKey = randomBytes(24).toString("hex");
const testSecretKey = randomBytes(40).toString("hex");
const objects = new Map();
let mockServer;
let endpoint;
let connection;
let schemasBefore = new Set();
let allSelectedCasesVerified = false;
let originalStorageConfig;
let originalStorageUpdatedAt;

function runNode(scriptArgs, env) {
  return new Promise((resolveRun, reject) => {
    const proc = spawn(process.execPath, scriptArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", c => { stdout += c; });
    proc.stderr.on("data", c => { stderr += c; });
    proc.once("error", reject);
    proc.once("close", (code, signal) => resolveRun({ code, signal, stdout, stderr }));
  });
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

async function folderHashes(root, prefix = "") {
  const out = {};
  const entries = await readdir(root, { withFileTypes: true }).catch(e => e.code === "ENOENT" ? [] : Promise.reject(e));
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const p = join(root, entry.name);
    if (entry.isDirectory()) Object.assign(out, await folderHashes(p, name));
    else if (entry.isFile()) out[name] = createHash("sha256").update(await readFile(p)).digest("hex");
  }
  return out;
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

function encryptStorage(cfg) {
  const keyText = process.env.APP_ENCRYPTION_KEY;
  if (!keyText || keyText.length < 32) throw new Error("APP_ENCRYPTION_KEY required");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(cfg), "utf8"), cipher.final()]);
  return JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${data.toString("base64")}` });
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
  const baseEnv = { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: allowedRoot, RESTORE_ALLOWED_ROOTS: allowedRoot };

  // Seed a clean local source archive
  const seeded = await runNode([join(ROOT, "scripts", "test-backup-integration.mjs"), `--database=${target.database}`, `--confirm-db=${target.database}`, `--keep-archive=${archivePath}`], baseEnv);
  assert.equal(seeded.code, 0, `seed backup failed: ${seeded.stderr}`);
  assert.equal(lastJson(seeded.stdout).verifierStatus, "VERIFIED");

  const mediaFixtures = [
    ["products/fixture/deep/product.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64")],
    ["banners/home/desktop/hero.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64")],
    ["categories/featured/icons/category.svg", Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"><text>\u09AC\u09BE\u0982\u09B2\u09BE</text></svg>\n")],
  ];
  for (const [relative, bytes] of mediaFixtures) {
    const path = join(allowedRoot, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { mode: 0o600 });
  }
  const [[previousStorage]] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  assert.ok(previousStorage, "temporary local storage fixture requires the seeded StoreConfig row");
  originalStorageConfig = previousStorage.storageConfig;
  originalStorageUpdatedAt = previousStorage.updatedAt;
  const keyText = process.env.APP_ENCRYPTION_KEY;
  assert.ok(keyText && keyText.length >= 32, "APP_ENCRYPTION_KEY is required for the temporary local storage fixture");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify({ provider: "local", folderPath: allowedRoot, publicBaseUrl: "https://backup-phase1.invalid/uploads" }), "utf8"), cipher.final()]);
  const storageConfig = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${payload.toString("base64")}` });
  await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [storageConfig]);

  const report = {};
  const countsBefore = await tableCounts(target.database);
  const settingsBefore = await getSettings();

  if (check === "ALL" || check === "P4") {
    // Unwritable destination: point --files-dest to an existing regular file under the allow-list
    const blockingFile = join(allowedRoot, "not-a-directory.txt");
    await writeFile(blockingFile, "blocking-file-contents");
    const filesBefore = await folderHashes(allowedRoot);
    const res = await runNode([
      join(ROOT, "scripts", "restore-backup.mjs"),
      "--archive", archivePath,
      `--confirm-db=${target.database}`,
      "--storage-dest=local",
      "--files-dest", blockingFile,
      "--public-base-url", "http://127.0.0.1:3100/uploads",
      "--on-conflict=abort",
    ], baseEnv);
    assert.notEqual(res.code, 0, "P4: unwritable destination must fail");
    assert.deepEqual(await tableCounts(target.database), countsBefore, "P4: DB counts changed");
    assert.deepEqual(await getSettings(), settingsBefore, "P4: settings changed");
    assert.deepEqual(await folderHashes(allowedRoot), filesBefore, "P4: files changed");
    report.P4 = { exitCode: res.code, zeroChanges: true, reason: res.stderr.trim().slice(0, 180) };
  }

  if (check === "ALL" || check === "P5") {
    const outsideDest = join(outsideRoot, "uploads");
    const filesBefore = await folderHashes(outsideRoot);
    const res = await runNode([
      join(ROOT, "scripts", "restore-backup.mjs"),
      "--archive", archivePath,
      `--confirm-db=${target.database}`,
      "--storage-dest=local",
      "--files-dest", outsideDest,
      "--public-base-url", "http://127.0.0.1:3100/uploads",
      "--on-conflict=abort",
    ], baseEnv);
    assert.notEqual(res.code, 0, "P5: outside allow-list destination must fail");
    assert.match(`${res.stdout}\n${res.stderr}`, /allow-listed/i, "P5: must explain allow-list refusal");
    assert.deepEqual(await tableCounts(target.database), countsBefore, "P5: DB counts changed");
    assert.deepEqual(await getSettings(), settingsBefore, "P5: settings changed");
    assert.deepEqual(await folderHashes(outsideRoot), filesBefore, "P5: outside folder modified");
    report.P5 = { exitCode: res.code, zeroChanges: true, reason: res.stderr.trim().slice(0, 180) };
  }

  if (check === "ALL" || check === "P6" || check === "P7") {
    await startMock();
    const bucket = "preflight-dest";
    const prefix = "pfx/uploads";
    const dest = join(allowedRoot, "cli-conflict-dest");
    await mkdir(dest, { recursive: true });
    // Put a conflicting object at the destination with DIFFERENT bytes
    const collideKey = `${bucket}/${prefix}/fixture/deep/product.png`;
    objects.set(collideKey, Buffer.from("different-existing-bytes"));
    const objsBefore = snapshotObjects();
    const s3Env = { ...baseEnv, S3_ACCESS_KEY_ID: testAccessKey, S3_SECRET_ACCESS_KEY: testSecretKey };
    const s3Args = [
      join(ROOT, "scripts", "restore-backup.mjs"),
      "--archive", archivePath,
      `--confirm-db=${target.database}`,
      "--storage-dest=s3",
      "--files-dest", dest,
      "--s3-endpoint", endpoint,
      "--s3-region", "us-east-1",
      "--s3-bucket", bucket,
      "--s3-prefix", prefix,
      "--public-base-url", `${endpoint}/${bucket}/${prefix}`,
    ];

    if (check === "ALL" || check === "P6") {
      const abortRes = await runNode([...s3Args, "--on-conflict=abort"], s3Env);
      assert.notEqual(abortRes.code, 0, "P6: collision with abort must fail");
      assert.match(`${abortRes.stdout}\n${abortRes.stderr}`, /collision/i, "P6: error must mention collision");
      assert.deepEqual(await tableCounts(target.database), countsBefore, "P6: DB counts changed");
      assert.deepEqual(await getSettings(), settingsBefore, "P6: settings changed");
      assert.deepEqual(snapshotObjects(), objsBefore, "P6: remote objects changed");
      report.P6 = { exitCode: abortRes.code, zeroChanges: true, reason: abortRes.stderr.trim().slice(0, 180) };
    }

    if (check === "ALL" || check === "P7") {
      // skip-identical with DIFFERENT bytes must fail with zero changes
      const skipDiff = await runNode([...s3Args, "--on-conflict=skip-identical"], s3Env);
      assert.notEqual(skipDiff.code, 0, "P7: skip-identical must refuse differing existing object");
      assert.deepEqual(snapshotObjects(), objsBefore, "P7: skip-identical modified objects on conflict");

      // Seed exact matching bytes for the colliding object from the archive, then skip-identical succeeds
      const s3 = new S3StorageProvider({ endpoint, region: "us-east-1", bucket, prefix, accessKeyId: testAccessKey, secretAccessKey: testSecretKey });
      const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64");
      await s3.writeFromStream("fixture/deep/product.png", Readable.from([pngBytes]), { size: pngBytes.length, overwrite: true });
      await s3.close();
      const skipOk = await runNode([...s3Args, "--on-conflict=skip-identical", "--dry-run"], s3Env);
      assert.equal(skipOk.code, 0, `P7 skip-identical dry-run failed: ${skipOk.stderr}`);
      const skipEvidence = lastJson(skipOk.stdout);
      assert.equal(skipEvidence.skippedIdentical, 1, "P7: expected 1 skippedIdentical object");

      // overwrite succeeds and replaces differing bytes
      objects.set(collideKey, Buffer.from("overwrite-me-bytes"));
      const owRes = await runNode([...s3Args, "--on-conflict=overwrite"], s3Env);
      assert.equal(owRes.code, 0, `P7 overwrite restore failed: ${owRes.stderr}`);
      const owEvidence = lastJson(owRes.stdout);
      if (owEvidence.preRestoreBackup) await rm(owEvidence.preRestoreBackup, { force: true }).catch(() => {});
      assert.equal(owEvidence.status, "RESTORE_SUCCESS");
      const finalHash = createHash("sha256").update(objects.get(collideKey)).digest("hex");
      const expectedHash = createHash("sha256").update(pngBytes).digest("hex");
      assert.equal(finalHash, expectedHash, "P7: overwrite did not replace object with archive bytes");
      report.P7 = { skipDiffRefused: true, skipIdenticalCount: skipEvidence.skippedIdentical, overwriteReplaced: true };
    }
  }

  console.log(JSON.stringify({ status: "PASS", check, database: target.database, ...report }, null, 2));
  allSelectedCasesVerified = true;
} finally {
  if (connection) {
    const [dbs] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    if (allSelectedCasesVerified) {
      for (const r of dbs) if (!schemasBefore.has(r.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(r.name)) await connection.query(`DROP DATABASE IF EXISTS \`${r.name}\``).catch(() => {});
    }
    if (originalStorageConfig !== undefined) {
      const locked = await stat(lockModule.lockPath(target.database)).then(() => true, () => false);
      if (!locked) await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [originalStorageConfig, originalStorageUpdatedAt]).catch(() => {});
    }
    await connection.end();
  }
  if (mockServer) await new Promise(r => mockServer.close(r));
  if (allSelectedCasesVerified) await rm(tempRoot, { recursive: true, force: true });
  else console.error(`[test-recovery-evidence] preserved temporary evidence at ${tempRoot}`);
}
