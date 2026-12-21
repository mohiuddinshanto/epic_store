import "dotenv/config";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { platform } from "node:os";
import { join, sep } from "node:path";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import mysql from "mysql2/promise";
import yauzl from "yauzl";
import { LocalStorageProvider, S3StorageProvider } from "./lib/storage-provider.mjs";
import { migrateStorageObjects } from "./lib/storage-migration.mjs";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";
import { createStorageJournal, journalStorageWrite, preflightStorageDestination, rollbackStorageJournal } from "./lib/restore-storage.mjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const target = requireConfirmedDatabase(process.env.DATABASE_URL, process.argv.slice(2), ["_test", "_bench"]);
assertDisposableTestDatabase(target.url.toString());

const root = await mkdtemp(join(tmpdir(), "storage-provider-test-"));
const testAccessKey = randomBytes(24).toString("hex"); const testSecretKey = randomBytes(40).toString("hex");
const objects = new Map(); const uploads = new Map(); let failNextPut = 1; let resetNextPut = 1; let timeoutNextPut = 1; let failureBucket = "failure-bucket";
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const bucket = parts[0]; const key = parts.slice(1).join("/");
    if (bucket === failureBucket) { res.writeHead(403, { "Content-Type": "application/xml" }); res.end("<Error><Code>AccessDenied</Code><Message>denied</Message></Error>"); return; }
    const id = `${bucket}/${key}`;
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") || ""; const all = [...objects.keys()].filter(k => k.startsWith(`${bucket}/`) && k.slice(bucket.length + 1).startsWith(prefix)).sort();
      const token = Number(url.searchParams.get("continuation-token") || 0); const page = all.slice(token, token + 1000); const next = token + page.length;
      const contents = page.map(k => { const o = objects.get(k); return `<Contents><Key>${escapeXml(k.slice(bucket.length + 1))}</Key><Size>${o.size}</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>`; }).join("");
      res.writeHead(200, { "Content-Type": "application/xml" }); res.end(`<ListBucketResult><IsTruncated>${next < all.length}</IsTruncated>${next < all.length ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}${contents}</ListBucketResult>`); return;
    }
    if (req.method === "HEAD") {
      const object = objects.get(id); if (!object) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Length": object.size }); res.end(); return;
    }
    if (req.method === "GET") {
      const object = objects.get(id); if (!object) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Length": object.size }); await pipeline(createReadStream(object.path), res); return;
    }
    if (req.method === "POST" && url.searchParams.has("uploads")) {
      const uploadId = `${Date.now()}-${Math.random()}`; uploads.set(uploadId, { bucket, key, parts: new Map() });
      res.writeHead(200, { "Content-Type": "application/xml" }); res.end(`<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`); return;
    }
    if (req.method === "PUT" && url.searchParams.has("partNumber")) {
      const upload = uploads.get(url.searchParams.get("uploadId")); if (!upload) { res.writeHead(404); res.end(); return; }
      const path = join(root, `part-${Math.random()}`); let size = 0;
      const meter = new (await import("node:stream")).Transform({ transform(chunk, _enc, cb) { size += chunk.length; cb(null, chunk); } });
      await pipeline(req, meter, (await import("node:fs")).createWriteStream(path)); upload.parts.set(Number(url.searchParams.get("partNumber")), { path, size });
      res.writeHead(200, { ETag: `"part-${url.searchParams.get("partNumber")}"` }); res.end(); return;
    }
    if (req.method === "POST" && url.searchParams.has("uploadId")) {
      const upload = uploads.get(url.searchParams.get("uploadId")); if (!upload) { res.writeHead(404); res.end(); return; }
      for await (const _chunk of req) {}
      const path = join(root, `object-${Math.random()}`); const output = (await import("node:fs")).createWriteStream(path); let size = 0;
      for (const [, part] of [...upload.parts.entries()].sort((a, b) => a[0] - b[0])) {
        size += part.size;
        for await (const chunk of createReadStream(part.path)) if (!output.write(chunk)) await new Promise(resolve => output.once("drain", resolve));
      }
      output.end(); await new Promise((resolve, reject) => { output.once("close", resolve); output.once("error", reject); });
      objects.set(`${upload.bucket}/${upload.key}`, { path, size }); uploads.delete(url.searchParams.get("uploadId"));
      res.writeHead(200, { "Content-Type": "application/xml" }); res.end("<CompleteMultipartUploadResult/> "); return;
    }
    if (req.method === "DELETE") { objects.delete(id); res.writeHead(204); res.end(); return; }
    if (req.method === "PUT") {
      if (key === "timeout.txt" && timeoutNextPut > 0) { timeoutNextPut -= 1; setTimeout(() => { if (!res.destroyed) { res.writeHead(200, { ETag: "\"etag\"" }); res.end(); } }, 120); return; }
      if (key === "reset.txt" && resetNextPut > 0) { resetNextPut -= 1; req.socket.destroy(); return; }
      if (failNextPut > 0) { failNextPut -= 1; res.writeHead(500); res.end("retry me"); return; }
      const path = join(root, `object-${Math.random()}`); let size = 0;
      const meter = new (await import("node:stream")).Transform({ transform(chunk, _enc, cb) { size += chunk.length; cb(null, chunk); } });
      await pipeline(req, meter, (await import("node:fs")).createWriteStream(path)); objects.set(id, { path, size }); res.writeHead(200, { ETag: "\"etag\"" }); res.end(); return;
    }
    res.writeHead(501); res.end();
  } catch (error) { if (!res.headersSent) res.writeHead(500); res.end(error.message); }
});
function escapeXml(value) { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
const provider = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: "test-bucket", prefix: "app/uploads/products", accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1 });
const localRoot = join(root, "local"); const local = new LocalStorageProvider(localRoot);
try {
  for (let i = 0; i < 2500; i++) objects.set(`test-bucket/app/uploads/products/object-${String(i).padStart(4, "0")}`, { path: await writeFixture(`object-${i}`, Buffer.from(`row-${i}`)), size: Buffer.byteLength(`row-${i}`) });
  objects.set("test-bucket/app/unrelated/ignore", { path: await writeFixture("unrelated", Buffer.from("unrelated")), size: 9 });
  let token; let count = 0;
  do { const page = await provider.list({ continuationToken: token }); count += page.objects.length; token = page.nextToken; } while (token);
  assert.equal(count, 2500, "pagination must return all application objects");
  assert.equal((await provider.list({ prefix: "unrelated/" })).objects.length, 0, "prefix must isolate the app namespace");

  const largeBytes = 50 * 1024 * 1024;
  function makeBlock(n) { let state = (0x9e3779b9 ^ n) >>> 0; const block = Buffer.allocUnsafe(1024 * 1024); for (let i = 0; i < block.length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; block[i] = state & 255; } return block; }
  async function* blocks() { for (let n = 0; n < 50; n++) yield makeBlock(n); }
  const largeHash = createHash("sha256"); for await (const block of blocks()) largeHash.update(block);
  const expectedHash = largeHash.digest("hex"); const before = process.memoryUsage().rss;
  const result = await provider.writeFromStream("large.bin", Readable.from(blocks()), { size: largeBytes });
  assert.equal(result.sha256, expectedHash);
  const downloadHash = createHash("sha256"); let downloaded = 0; for await (const block of await provider.readStream("large.bin")) { downloaded += block.length; downloadHash.update(block); }
  assert.equal(downloaded, largeBytes); assert.equal(downloadHash.digest("hex"), expectedHash);
  const rssDelta = Math.max(0, process.memoryUsage().rss - before);
  assert.ok(rssDelta < 80 * 1024 * 1024, `stream RSS grew by ${rssDelta} bytes`);

  const retryPayload = Buffer.from("retry-payload");
  const retryResult = await provider.writeFromStream("retry.txt", Readable.from([retryPayload]), { size: retryPayload.length });
  assert.equal(retryResult.sha256, createHash("sha256").update(retryPayload).digest("hex"));
  const resetResult = await provider.writeFromStream("reset.txt", Readable.from([retryPayload]), { size: retryPayload.length });
  assert.equal(resetResult.sha256, createHash("sha256").update(retryPayload).digest("hex"));
  const timeoutProvider = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: "test-bucket", accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1, requestTimeoutMs: 40 });
  const timeoutResult = await timeoutProvider.writeFromStream("timeout.txt", Readable.from([retryPayload]), { size: retryPayload.length });
  assert.equal(timeoutResult.sha256, createHash("sha256").update(retryPayload).digest("hex"));
  await timeoutProvider.close();
  const bad = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: failureBucket, accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1 });
  await assert.rejects(bad.writeFromStream("x", Readable.from([Buffer.from("x")]), { size: 1 }));
  await assert.rejects(preflightStorageDestination(bad, [], "abort"), /preflight|AccessDenied|parse error/i);
  await bad.close();
  await assert.rejects(Promise.resolve().then(() => new S3StorageProvider({ endpoint, region: "us-east-1", bucket: "missing-credentials" })), /credentials/i);
  const unavailable = new S3StorageProvider({ endpoint: "http://127.0.0.1:1", region: "us-east-1", bucket: "unavailable", accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1, maxRetries: 1 });
  await assert.rejects(preflightStorageDestination(unavailable, [], "abort")); await unavailable.close();

  const localA = new LocalStorageProvider(join(root, "local-a"));
  const localB = new LocalStorageProvider(join(root, "local-b"));
  await localA.writeFromStream("uploads/products/item.png", Readable.from([Buffer.from("image-data")]), { size: 10 });
  const ll = await migrateStorageObjects({ source: localA, destination: localB });
  assert.equal(ll.copied, 1);
  const s3A = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: "migration-a", prefix: "old/prefix", accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1 });
  const s3B = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: "migration-b", prefix: "new/prefix", accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1 });
  const ls = await migrateStorageObjects({ source: localA, destination: s3A }); assert.equal(ls.copied, 1);
  const ss = await migrateStorageObjects({ source: s3A, destination: s3B }); assert.equal(ss.copied, 1);
  const sl = await migrateStorageObjects({ source: s3B, destination: localB, mapKey: key => `from-s3/${key}` }); assert.equal(sl.copied, 1);
  const expectedImageHash = createHash("sha256").update("image-data").digest("hex");
  for (const [providerToCheck, key] of [[localB, "uploads/products/item.png"], [s3A, "uploads/products/item.png"], [s3B, "uploads/products/item.png"], [localB, "from-s3/uploads/products/item.png"]]) {
    assert.equal((await providerToCheck.verifyIntegrity(key, { size: 10, sha256: expectedImageHash })).valid, true);
  }
  await s3A.close(); await s3B.close();

  const journalTarget = new S3StorageProvider({ endpoint, region: "us-east-1", bucket: "journal-target", prefix: "dest", accessKeyId: testAccessKey, secretAccessKey: testSecretKey }, { retryBaseMs: 1 });
  const journal = await createStorageJournal({ endpoint, region: "us-east-1", bucket: "journal-target", prefix: "dest" }, "s3");
  assert.ok(journal.path.startsWith(`${join(process.cwd(), "backups", "restore-journals")}${sep}`), "restore journals must be stored in the persistent backup data area");
  let windowsJournalAcl = "not-applicable";
  if (platform() === "win32") {
    const acl = execFileSync("icacls.exe", [journal.folder], { encoding: "utf8", windowsHide: true });
    const explicitFullControl = acl.match(/:\(OI\)\(CI\)\(F\)/g) || [];
    assert.equal(explicitFullControl.length, 3, `journal folder ACL must have exactly owner, SYSTEM and Administrators full-control entries: ${acl}`);
    assert.doesNotMatch(acl, /Everyone|Authenticated Users|BUILTIN\\Users/i);
    const fileAcl = execFileSync("icacls.exe", [journal.path], { encoding: "utf8", windowsHide: true });
    const inheritedFullControl = fileAcl.match(/:\(I\)\(F\)/g) || [];
    assert.equal(inheritedFullControl.length, 3, `journal file ACL must inherit exactly owner, SYSTEM and Administrators full-control entries: ${fileAcl}`);
    assert.doesNotMatch(fileAcl, /Everyone|Authenticated Users|BUILTIN\\Users/i);
    windowsJournalAcl = "owner, SYSTEM and Administrators only";
  }
  const original = Buffer.from("pre-existing-object"); const replacement = Buffer.from("replacement-object");
  await journalTarget.writeFromStream("existing.bin", Readable.from([original]), { size: original.length });
  const existingItem = { destinationKey: "existing.bin", size: replacement.length, sha256: createHash("sha256").update(replacement).digest("hex") };
  await writeFile(join(root, "replacement.bin"), replacement);
  await journalStorageWrite(journal.path, journal.journal, journalTarget, existingItem, { path: join(root, "replacement.bin"), skip: false }, { overwrite: true });
  const newItem = { destinationKey: "new.bin", size: replacement.length, sha256: existingItem.sha256 };
  await journalStorageWrite(journal.path, journal.journal, journalTarget, newItem, { path: join(root, "replacement.bin"), skip: false });
  const journalText = await (await import("node:fs/promises")).readFile(journal.path, "utf8");
  assert.ok(!journalText.includes(testAccessKey) && !journalText.includes(testSecretKey));
  await assert.rejects(preflightStorageDestination(journalTarget, [existingItem], "abort"), /collision/i);
  assert.equal((await preflightStorageDestination(journalTarget, [existingItem], "skip-identical")).skip.size, 1);
  await preflightStorageDestination(journalTarget, [existingItem], "overwrite");
  await rollbackStorageJournal(journal.path, journal.journal, journalTarget);
  assert.equal((await journalTarget.verifyIntegrity("existing.bin", { size: original.length, sha256: createHash("sha256").update(original).digest("hex") })).valid, true);
  assert.equal(await journalTarget.exists("new.bin"), false);
  await journalTarget.close();

  if (!process.argv.includes("--provider-only")) {
  const appKeyText = process.env.APP_ENCRYPTION_KEY;
  assert.ok(appKeyText && appKeyText.length >= 32, "APP_ENCRYPTION_KEY required for the S3 backup integration check");
  const db = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4" });
  let savedStorageConfig;
  try {
    const [[saved]] = await db.query("SELECT storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
    savedStorageConfig = saved?.storageConfig;
    const appConfig = { provider: "hostinger-object-storage", endpoint, region: "us-east-1", bucket: "test-bucket", prefix: "app/uploads/products", publicBaseUrl: `${endpoint}/test-bucket/app/uploads/products`, accessKeyId: testAccessKey, secretAccessKey: testSecretKey };
    const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", Buffer.from(appKeyText.slice(0, 32)), iv);
    const content = Buffer.concat([cipher.update(JSON.stringify(appConfig), "utf8"), cipher.final()]);
    const wrapped = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${content.toString("base64")}` });
    await db.query("UPDATE StoreConfig SET storageConfig=?,updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [wrapped]);
    const out = join(root, "backup-out"); await mkdir(out, { recursive: true });
    const child = spawn(process.execPath, ["scripts/create-backup.mjs", `--confirm-db=${target.database}`, "--out", out, `--database=${target.database}`], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: target.url.toString() }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = ""; child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; }); child.stderr.on("data", chunk => { stderr += chunk; });
    const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    assert.equal(code, 0, `S3-mode backup failed: ${stdout}\n${stderr}`);
    const result = JSON.parse(stdout.slice(stdout.indexOf("\n{") + 1));
    const verified = await verifyBackupArchive(result.archive);
    assert.equal(verified.status, "VERIFIED");
    assert.equal(verified.storageManifest.remote.included, true);
    assert.equal(verified.storageManifest.remote.objectCount, 2503);
    assert.equal(verified.storageManifest.remote.totalBytes, largeBytes + 2 * Buffer.byteLength("retry-payload") + Array.from({ length: 2500 }, (_, i) => Buffer.byteLength(`row-${i}`)).reduce((a, b) => a + b, 0));
    assert.ok(!stdout.includes(testAccessKey) && !stdout.includes(testSecretKey) && !stderr.includes(testAccessKey) && !stderr.includes(testSecretKey));
    const archiveZip = await yauzl.openPromise(result.archive, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
    let sqlDump = "";
    try { for await (const entry of archiveZip.eachEntry()) if (entry.fileName === "database/database.sql") { for await (const chunk of await archiveZip.openReadStreamPromise(entry)) sqlDump += chunk.toString("utf8"); } }
    finally { archiveZip.close(); }
    assert.ok(!sqlDump.includes(testAccessKey) && !sqlDump.includes(testSecretKey) && (!target.url.password || !sqlDump.includes(decodeURIComponent(target.url.password))));
    const restore = spawn(process.execPath, ["scripts/restore-backup.mjs", "--archive", result.archive, `--confirm-db=${target.database}`, "--storage-dest=s3", "--s3-endpoint", endpoint, "--s3-region", "us-east-1", "--s3-bucket", "restore-dry-run", "--s3-prefix", "uploads/products", "--public-base-url", `${endpoint}/restore-dry-run/uploads/products`, "--on-conflict=overwrite", "--dry-run"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: target.url.toString(), S3_ACCESS_KEY_ID: testAccessKey, S3_SECRET_ACCESS_KEY: testSecretKey }, stdio: ["ignore", "pipe", "pipe"] });
    let restoreOutput = ""; restore.stdout.setEncoding("utf8"); restore.stderr.setEncoding("utf8"); restore.stdout.on("data", chunk => { restoreOutput += chunk; }); restore.stderr.on("data", chunk => { restoreOutput += chunk; });
    const restoreCode = await new Promise((resolve, reject) => { restore.once("error", reject); restore.once("close", resolve); });
    assert.equal(restoreCode, 0, restoreOutput); assert.match(restoreOutput, /DRY_RUN_VALID/);
    console.log(JSON.stringify({ s3Backup: "PASS", archivedRemoteObjects: verified.storageManifest.remote.objectCount, remoteBytes: verified.storageManifest.remote.totalBytes, archiveStatus: verified.status, credentialLeakInLogs: false, s3DestinationDryRun: "PASS" }));
    await rm(result.archive, { force: true });
  } finally {
    if (savedStorageConfig !== undefined) await db.query("UPDATE StoreConfig SET storageConfig=?,updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [savedStorageConfig]);
    await db.end();
  }
  }

  await local.writeFromStream("nested/bangla.txt", Readable.from([Buffer.from("বাংলা", "utf8")]), { size: Buffer.byteLength("বাংলা"), sha256: createHash("sha256").update("বাংলা").digest("hex") });
  assert.deepEqual(await local.verifyIntegrity("nested/bangla.txt", { size: Buffer.byteLength("বাংলা") }), { valid: true, size: Buffer.byteLength("বাংলা"), sha256: createHash("sha256").update("বাংলা").digest("hex") });
  assert.equal((await local.list()).objects.length, 1);
  assert.throws(() => local.readStream("../outside"), /Invalid/);
  console.log(JSON.stringify({ status: "PASS", pages: count, largeObjectBytes: downloaded, largeSha256: expectedHash, measuredRssDeltaMiB: Number((rssDelta / 1048576).toFixed(1)), transientRetry: "HTTP 500, connection reset and request timeout passed", permanentFailure: "refused", preflight: "missing credentials, wrong bucket, unreachable endpoint, collisions passed", journalRollback: "new objects removed and overwritten objects restored", persistentJournal: true, windowsJournalAcl, unrelatedPrefixExcluded: true, migrationPaths: { localToLocal: ll.copied, localToS3: ls.copied, s3ToS3: ss.copied, s3ToLocal: sl.copied }, migrationSha256: expectedImageHash }, null, 2));
} finally { await provider.close(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }

async function writeFixture(name, bytes) { const path = join(root, name); await writeFile(path, bytes); return path; }
