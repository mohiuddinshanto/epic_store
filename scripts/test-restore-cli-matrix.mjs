import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import mysql from "mysql2/promise";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";
import { S3StorageProvider } from "./lib/storage-provider.mjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import lockModule from "./lib/restore-lock.cjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
if (!/^[A-Za-z0-9_]+$/.test(target.database)) throw new Error("Matrix target database name is invalid");
const migration = args.find(value => value.startsWith("--case="))?.slice("--case=".length);
if (!["M1", "M2", "M3", "M4"].includes(migration)) throw new Error("--case must be M1, M2, M3 or M4");

const tempRoot = await mkdtemp(join(tmpdir(), `phase3-restore-${migration.toLowerCase()}-`));
const archivePath = join(tempRoot, "seeded-source.zip");
const filesDest = join(tempRoot, "uploads");
await mkdir(filesDest, { recursive: true });
let app;
let connection;
let restoreEvidence;
let schemasBefore = new Set();
let restoreAndAppChecksVerified = false;
let originalStorageConfig;
let originalStorageUpdatedAt;
let mockServer;
const mockObjects = new Map();
const testAccessKey = randomBytes(24).toString("hex");
const testSecretKey = randomBytes(40).toString("hex");
let endpoint;
const processes = new Set();
function child(command, childArgs, env) {
  const proc = spawn(command, childArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  processes.add(proc);
  let stdout = ""; let stderr = "";
  proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", chunk => { stdout += chunk; }); proc.stderr.on("data", chunk => { stderr += chunk; });
  const closed = new Promise((resolveClose, reject) => { proc.once("error", reject); proc.once("close", (code, signal) => resolveClose({ code, signal })); });
  return { proc, closed, get stdout() { return stdout; }, get stderr() { return stderr; } };
}
function lastJson(text) {
  const matches = [...text.matchAll(/\n\{/g)];
  if (!matches.length) throw new Error("Child process did not emit a JSON result");
  return JSON.parse(text.slice(matches.at(-1).index + 1));
}
function decryptStorage(value) {
  const wrapper = typeof value === "string" ? JSON.parse(value) : value;
  const [iv, tag, body] = String(wrapper?.encrypted || "").split(".").map(part => Buffer.from(part, "base64"));
  const keyText = process.env.APP_ENCRYPTION_KEY;
  if (!keyText || keyText.length < 32 || !body) throw new Error("Storage settings could not be verified without the application encryption key");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
}
async function counts(db) {
  const [tables] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [db]);
  const output = {};
  for (const { name } of tables) {
    const [[row]] = await connection.query(`SELECT COUNT(*) AS n FROM \`${db}\`.\`${String(name).replaceAll("`", "``")}\``);
    output[name] = Number(row.n);
  }
  return output;
}
async function freePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolveListen); });
  const port = probe.address().port;
  await new Promise(resolveClose => probe.close(resolveClose));
  return port;
}
async function waitHealthy(proc, url) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Restored app exited early (${proc.exitCode})`);
    try { const response = await fetch(`${url}/api/store/status`); if (response.status === 200) return response.status; } catch {}
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  throw new Error("Restored app did not become healthy within 60 seconds");
}
async function folderSnapshot(root, prefix = "") {
  const output = {};
  for (const entry of await readdir(root, { withFileTypes: true }).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) Object.assign(output, await folderSnapshot(path, name));
    else if (entry.isFile()) output[name] = createHash("sha256").update(await readFile(path)).digest("hex");
    else if (entry.isSymbolicLink()) throw new Error("Unexpected symbolic link in restore test folder");
  }
  return output;
}
async function startS3Mock() {
  mockServer = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
      const bucket = parts.shift() || "";
      const key = parts.join("/");
      const id = `${bucket}/${key}`;
      if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") || "";
        const contents = [...mockObjects.entries()].filter(([name]) => name.startsWith(`${bucket}/`) && name.slice(bucket.length + 1).startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => `<Contents><Key>${name.slice(bucket.length + 1).replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</Key><Size>${value.length}</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>`).join("");
        response.writeHead(200, { "content-type": "application/xml" }); response.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`); return;
      }
      if (request.method === "HEAD" || request.method === "GET") {
        const bytes = mockObjects.get(id);
        if (!bytes) { response.writeHead(404); response.end(); return; }
        response.writeHead(200, { "content-length": bytes.length, etag: `"${createHash("md5").update(bytes).digest("hex")}"` });
        if (request.method === "HEAD") response.end(); else response.end(bytes);
        return;
      }
      if (request.method === "PUT") {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        mockObjects.set(id, Buffer.concat(chunks)); response.writeHead(200, { etag: "\"phase3-etag\"" }); response.end(); return;
      }
      if (request.method === "DELETE") { mockObjects.delete(id); response.writeHead(204); response.end(); return; }
      response.writeHead(501); response.end();
    } catch { response.writeHead(500); response.end("mock failure"); }
  });
  await new Promise((resolveListen, reject) => { mockServer.once("error", reject); mockServer.listen(0, "127.0.0.1", resolveListen); });
  endpoint = `http://127.0.0.1:${mockServer.address().port}`;
}
function encryptStorage(config) {
  const keyText = process.env.APP_ENCRYPTION_KEY;
  if (!keyText || keyText.length < 32) throw new Error("APP_ENCRYPTION_KEY is required to seed test storage configuration");
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(config), "utf8"), cipher.final()]);
  return JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${data.toString("base64")}` });
}
try {
  connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4" });
  const [schemasBeforeRows] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
  schemasBefore = new Set(schemasBeforeRows.map(row => row.name));
  const [[previousStorage]] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  if (previousStorage) {
    originalStorageConfig = previousStorage.storageConfig;
    originalStorageUpdatedAt = previousStorage.updatedAt;
  }
  const tempEnv = { ...process.env, DATABASE_URL: target.url.toString() };
  if (["M1", "M2"].includes(migration)) {
    const seeded = child(process.execPath, [join(ROOT, "scripts", "test-backup-integration.mjs"), `--database=${target.database}`, `--confirm-db=${target.database}`, `--keep-archive=${archivePath}`], tempEnv);
    const seedExit = await seeded.closed;
    assert.equal(seedExit.code, 0, `seeded backup integration failed: ${seeded.stdout}\n${seeded.stderr}`);
    assert.equal(lastJson(seeded.stdout).verifierStatus, "VERIFIED");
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
    const keyText = process.env.APP_ENCRYPTION_KEY;
    assert.ok(keyText && keyText.length >= 32, "APP_ENCRYPTION_KEY is required for the temporary local storage fixture");
    await connection.query("UPDATE StoreConfig SET storageConfig=? WHERE id='store-config-singleton'", [encryptStorage({ provider: "local", folderPath: filesDest, publicBaseUrl: "https://backup-phase1.invalid/uploads" })]);
  } else {
    await startS3Mock();
    const sourceBucket = "phase3-source"; const sourcePrefix = "source/uploads/products";
    const sourceProvider = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: sourceBucket, prefix: sourcePrefix, accessKeyId: testAccessKey, secretAccessKey: testSecretKey });
    const imageBytes = Buffer.from("phase-three-restored-image-fixture");
    await sourceProvider.writeFromStream("fixture/deep/product.png", Readable.from([imageBytes]), { size: imageBytes.length });
    await sourceProvider.close();
    await connection.query("UPDATE StoreConfig SET storageConfig=? WHERE id='store-config-singleton'", [encryptStorage({ provider: "hostinger-object-storage", endpoint, region: "us-east-1", bucket: sourceBucket, prefix: sourcePrefix, publicBaseUrl: `${endpoint}/${sourceBucket}/${sourcePrefix}`, accessKeyId: testAccessKey, secretAccessKey: testSecretKey })]);
    const sourceBackup = child(process.execPath, [join(ROOT, "scripts", "create-backup.mjs"), `--confirm-db=${target.database}`, "--out", tempRoot, `--database=${target.database}`], { ...tempEnv, S3_ACCESS_KEY_ID: testAccessKey, S3_SECRET_ACCESS_KEY: testSecretKey });
    const sourceExit = await sourceBackup.closed;
    assert.equal(sourceExit.code, 0, `S3 source backup failed: ${sourceBackup.stdout}\n${sourceBackup.stderr}`);
    const sourceBackupEvidence = lastJson(sourceBackup.stdout);
    await import("node:fs/promises").then(({ copyFile }) => copyFile(sourceBackupEvidence.archive, archivePath));
  }
  const verified = await verifyBackupArchive(archivePath);
  assert.equal(verified.status, "VERIFIED");
  const expectedCounts = Object.fromEntries(Object.entries(verified.manifest.database.tableCounts).map(([name, value]) => [name, Number(value.exported)]));

  if (["M2", "M3", "M4"].includes(migration) && !mockServer) await startS3Mock();
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const isS3Destination = migration === "M2" || migration === "M4";
  const destBucket = `phase3-${migration.toLowerCase()}-dest`;
  const destPrefix = `new/${migration.toLowerCase()}/uploads`;
  const destinationPublicBase = isS3Destination ? `${endpoint}/${destBucket}/${destPrefix}` : `${baseUrl}/uploads`;
  const restoreEnv = { ...tempEnv, UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: tempRoot, ...(migration === "M2" || migration === "M4" ? { S3_ACCESS_KEY_ID: testAccessKey, S3_SECRET_ACCESS_KEY: testSecretKey } : {}) };
  const restoreArgs = [join(ROOT, "scripts", "restore-backup.mjs"), "--archive", archivePath, `--confirm-db=${target.database}`, "--storage-dest", isS3Destination ? "s3" : "local", "--files-dest", filesDest, "--public-base-url", destinationPublicBase, "--on-conflict=skip-identical"];
  if (isS3Destination) restoreArgs.push("--s3-endpoint", endpoint, "--s3-region", "us-east-1", "--s3-bucket", destBucket, "--s3-prefix", destPrefix);
  const dryRunCounts = await counts(target.database);
  const [[dryRunSettingsRow]] = await connection.query("SELECT storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
  const dryRunFiles = await folderSnapshot(filesDest);
  const dryRunObjects = new Map([...mockObjects].map(([key, bytes]) => [key, createHash("sha256").update(bytes).digest("hex")]));
  const dryRun = child(process.execPath, [...restoreArgs, "--dry-run"], restoreEnv);
  const dryRunExit = await dryRun.closed;
  assert.equal(dryRunExit.code, 0, `restore dry-run failed: ${dryRun.stdout}\n${dryRun.stderr}`);
  const dryRunEvidence = lastJson(dryRun.stdout);
  assert.equal(dryRunEvidence.status, "DRY_RUN_VALID");
  assert.deepEqual(await counts(target.database), dryRunCounts, "restore dry-run changed database row counts");
  const [[dryRunSettingsAfter]] = await connection.query("SELECT storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
  assert.deepEqual(dryRunSettingsAfter.storageConfig, dryRunSettingsRow.storageConfig, "restore dry-run changed storage settings");
  assert.deepEqual(await folderSnapshot(filesDest), dryRunFiles, "restore dry-run changed local storage");
  assert.deepEqual(new Map([...mockObjects].map(([key, bytes]) => [key, createHash("sha256").update(bytes).digest("hex")])), dryRunObjects, "restore dry-run changed remote storage objects");
  const restore = child(process.execPath, restoreArgs, restoreEnv);
  const restoreExit = await restore.closed;
  assert.equal(restoreExit.code, 0, `Local to Local restore failed: ${restore.stdout}\n${restore.stderr}`);
  restoreEvidence = lastJson(restore.stdout);
  assert.equal(restoreEvidence.status, "RESTORE_SUCCESS");
  const afterCounts = await counts(target.database);
  assert.deepEqual(afterCounts, expectedCounts, "restored per-table counts must match the same-snapshot archive counts");
  const [settings] = await connection.query("SELECT storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
  const restoredSettings = decryptStorage(settings[0]?.storageConfig);
  if (isS3Destination) {
    assert.equal(restoredSettings.bucket, destBucket);
    assert.equal(restoredSettings.prefix, destPrefix);
  } else {
    const expectedLocalRoot = migration === "M3" ? join(filesDest, "products") : filesDest;
    assert.equal(resolve(restoredSettings.folderPath), resolve(expectedLocalRoot));
  }
  assert.equal(restoredSettings.publicBaseUrl, destinationPublicBase);
  const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  app = child(process.execPath, [tsxCli, "server.js", "--dev"], { ...restoreEnv, PORT: String(port), HOST: "127.0.0.1" });
  const appStatus = await waitHealthy(app.proc, baseUrl);
  const imageUrl = isS3Destination ? `${destinationPublicBase}/fixture/deep/product.png` : `${baseUrl}/uploads/products/fixture/deep/product.png`;
  const image = await fetch(imageUrl);
  assert.equal(image.status, 200, "restored image must be served by the booted app");
  const archiveSha256 = createHash("sha256").update(await readFile(archivePath)).digest("hex");
  console.log(JSON.stringify({ status: "PASS", check: migration, dryRun: dryRunEvidence.status, dryRunNoChanges: true, database: target.database, tables: Object.keys(expectedCounts).length, totalRows: Object.values(expectedCounts).reduce((a, b) => a + b, 0), appStatus, imageStatus: image.status, storageDestination: isS3Destination ? "s3" : "local", settingsVerified: true, archiveSha256, restorePhaseMs: restoreEvidence.phaseMs, peakRssMiB: restoreEvidence.peakRssMiB }, null, 2));
  restoreAndAppChecksVerified = true;
} finally {
  for (const proc of processes) if (proc.exitCode === null) proc.kill("SIGTERM");
  for (const proc of processes) if (proc.exitCode === null) await new Promise(resolveClose => proc.once("close", resolveClose));
  if (connection) {
    if (restoreEvidence?.preRestoreBackup) await rm(restoreEvidence.preRestoreBackup, { force: true }).catch(() => {});
    const [databases] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    if (restoreAndAppChecksVerified) {
      for (const row of databases) if (!schemasBefore.has(row.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(row.name)) await connection.query(`DROP DATABASE IF EXISTS \`${row.name}\``).catch(() => {});
    }
    if (originalStorageConfig !== undefined) {
      const locked = await stat(lockModule.lockPath(target.database)).then(() => true, () => false);
      if (!locked) await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [originalStorageConfig, originalStorageUpdatedAt]).catch(() => {});
    }
    await connection.end();
  }
  if (mockServer) await new Promise(resolveClose => mockServer.close(resolveClose));
  if (restoreAndAppChecksVerified) await rm(tempRoot, { recursive: true, force: true });
  else console.error(`[test-recovery-evidence] preserved temporary evidence at ${tempRoot}`);
}
