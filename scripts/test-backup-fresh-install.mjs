// Fresh-install + cross-store + FK-cycle proof on two _test databases:
// backup from epic_test, restore into a freshly-created epic_restore_test
// (structure only, temporary admin, different domain), then
// backup -> restore again and verify schema fingerprints stay compatible.
// Only epic_restore_test may be created; both names must end in _test.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveTestDatabaseUrl } from "./lib/test-db-url.mjs";
import { currentSchemaFingerprint, currentSchemaFingerprintParts } from "./lib/backup-engine.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runId = randomUUID().slice(0, 8);
const { url: sourceUrl, databaseName: sourceDb } = resolveTestDatabaseUrl("epic_test");
const targetDb = "epic_restore_test";
const targetUrlObject = new URL(sourceUrl);
targetUrlObject.pathname = `/${targetDb}`;
const targetUrl = targetUrlObject.toString();
assert.ok(sourceDb.endsWith("_test") && targetDb.endsWith("_test"));
if (!existsSync(join(ROOT, "dist", "server.js"))) {
  console.error("Built app not found. Run `npm run build` first.");
  process.exit(2);
}
console.log(`Fresh-install proof: ${sourceDb} -> ${targetDb} (run ${runId})`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push([name, "PASS"]);
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
    return detail;
  } catch (error) {
    results.push([name, "FAIL"]);
    console.error(`FAIL ${name}: ${error.message}`);
    throw error;
  }
}

const mysql = (await import("mysql2/promise")).default;
function connectionFor(url, database) {
  const parsed = new URL(url);
  return mysql.createConnection({
    host: decodeURIComponent(parsed.hostname),
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database,
    charset: "utf8mb4",
  });
}

// Create epic_restore_test (the only new database allowed) with the same
// table structure as the source, empty — the fresh-install state after
// migrations. Existing tables in the disposable target are dropped.
await check("create fresh epic_restore_test structure", async () => {
  const admin = await connectionFor(sourceUrl, sourceDb);
  try {
    await admin.query(`CREATE DATABASE IF NOT EXISTS \`${targetDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    const [tables] = await admin.query(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
      [sourceDb],
    );
    const target = await connectionFor(targetUrl, targetDb);
    try {
      await target.query("SET FOREIGN_KEY_CHECKS=0");
      const [existing] = await target.query(
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'",
      );
      for (const row of existing) await target.query(`DROP TABLE IF EXISTS \`${row.name}\``);
      let created = 0;
      for (const row of tables) {
        if (row.name.startsWith("__epic_")) continue;
        const [[createRow]] = await admin.query(`SHOW CREATE TABLE \`${sourceDb}\`.\`${row.name}\``);
        const createSql = createRow["Create Table"];
        await target.query(createSql);
        created += 1;
      }
      await target.query("SET FOREIGN_KEY_CHECKS=1");
      return `${created} tables`;
    } finally {
      await target.end().catch(() => {});
    }
  } finally {
    await admin.end().catch(() => {});
  }
});

const workDir = await mkdtemp(join(tmpdir(), `epic-fresh-${runId}-`));
async function makeDirs(label) {
  const base = join(workDir, label);
  const dirs = { uploads: join(base, "uploads"), backups: join(base, "backups"), state: join(base, "state") };
  await mkdir(join(dirs.uploads, "products"), { recursive: true });
  await mkdir(dirs.backups, { recursive: true });
  await mkdir(dirs.state, { recursive: true });
  return dirs;
}
const sourceDirs = await makeDirs("source");
const targetDirs = await makeDirs("target");
const imageName = `fresh-${runId}.webp`;
await writeFile(join(sourceDirs.uploads, "products", imageName), Buffer.alloc(90_000, 7));

let server = null;
let origin = "";
async function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}
async function startServer(databaseUrl, dirs, frontendUrl) {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: "production", PORT: String(port), HOST: "127.0.0.1",
      DATABASE_URL: databaseUrl, UPLOADS_DIR: dirs.uploads, BACKUP_DIR: dirs.backups,
      RESTORE_STATE_DIR: dirs.state, FRONTEND_URL: frontendUrl || origin,
      APP_ENCRYPTION_KEY: "phase1-test-app-encryption-key-0123456789",
      SETTINGS_ENC_KEY: "phase1-test-settings-encryption-key-012345",
      RESTORE_ENABLED: "true", BACKUP_STEP_BUDGET_MS: "5000",
      BACKUP_INACTIVITY_TIMEOUT_MINUTES: "5",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stdout.on("data", (d) => { output += d; });
  server.stderr.on("data", (d) => { output += d; });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited early:\n${output.slice(-2000)}`);
    try { if ((await fetch(`${origin}/health`)).ok) return; } catch { /* wait */ }
    await sleep(500);
  }
  throw new Error(`Server not healthy in 90s:\n${output.slice(-2000)}`);
}
async function stopServer() {
  if (!server || server.exitCode !== null) { server = null; return; }
  const child = server; server = null;
  child.kill();
  await Promise.race([new Promise((r) => child.once("exit", r)), sleep(10_000)]);
}
async function api(path, { method = "GET", cookie, body, headers = {}, raw } = {}) {
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie, Origin: origin } : {}),
      ...headers,
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary */ }
  return { status: res.status, json, text };
}
const password = `Fresh-${runId}-password`;
async function signIn(email) {
  const res = await fetch(`${origin}/api/auth/sign-in`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `sign-in ${email} returned ${res.status}`);
  return res.headers.get("set-cookie")?.split(";")[0];
}
async function stepUntil(cookie, jobId, maxSteps = 400) {
  for (let i = 0; i < maxSteps; i += 1) {
    const res = await api(`/api/admin/backups/jobs/${jobId}/step`, { method: "POST", cookie, body: {} });
    assert.equal(res.status, 200, `step returned ${res.status}: ${res.text.slice(0, 400)}`);
    if (res.json.status === "COMPLETED") return res.json;
    assert.ok(!["FAILED", "INVALID", "ROLLED_BACK"].includes(res.json.status),
      `job ${res.json.status}: ${res.json.errorMessage || res.json.summary?.error || ""}`);
  }
  throw new Error("Job did not complete");
}
async function uploadAndValidate(cookie, bytes, name) {
  const init = await api("/api/admin/backups/upload/init", {
    method: "POST", cookie, body: { name, size: bytes.length, sha256: sha256(bytes) },
  });
  assert.equal(init.status, 202, init.text.slice(0, 300));
  const { uploadId, chunkBytes, chunkCount } = init.json;
  for (let index = 0; index < chunkCount; index += 1) {
    const slice = bytes.subarray(index * chunkBytes, Math.min(bytes.length, (index + 1) * chunkBytes));
    const res = await api(`/api/admin/backups/upload/${uploadId}/chunk/${index}`, {
      method: "POST", cookie, raw: slice,
      headers: { "Content-Type": "application/octet-stream", "x-chunk-sha256": sha256(slice) },
    });
    assert.equal(res.status, 200, `chunk ${index} returned ${res.status}`);
  }
  const done = await stepUntil(cookie, uploadId);
  assert.equal(done.summary.report.valid, true, JSON.stringify(done.summary.report));
  return done;
}
async function backupViaApi(cookie) {
  const created = await api("/api/admin/backups", { method: "POST", cookie, body: {} });
  assert.equal(created.status, 202, created.text.slice(0, 300));
  return stepUntil(cookie, created.json.id);
}
async function restoreViaApi(cookie, archiveName) {
  const created = await api("/api/admin/backups/restore", {
    method: "POST", cookie,
    body: { archiveName, confirmation: "RESTORE", accountPassword: password },
  });
  assert.equal(created.status, 202, created.text.slice(0, 400));
  return stepUntil(cookie, created.json.id);
}

const adminEmail = `fresh-admin-${runId}@example.test`;
const tempAdminEmail = `fresh-temp-${runId}@example.test`;
const createdSource = { userId: null, categoryId: null, productId: null, priorStorageConfig: undefined, storeConfigCreated: false };
try {
  process.env.DATABASE_URL = sourceUrl;
  const { PrismaClient } = await import("@prisma/client");
  const bcrypt = (await import("bcryptjs")).default;
  const prisma = new PrismaClient();
  const existingConfig = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" } });
  if (existingConfig) {
    createdSource.priorStorageConfig = existingConfig.storageConfig;
    await prisma.storeConfig.update({ where: { id: "store-config-singleton" }, data: { storageConfig: null } });
  } else {
    await prisma.storeConfig.create({ data: { id: "store-config-singleton", storeName: "Fresh Source Store", isOnboarded: true } });
    createdSource.storeConfigCreated = true;
  }
  const admin = await prisma.user.create({
    data: { name: "Fresh Admin", email: adminEmail, passwordHash: await bcrypt.hash(password, 10), role: "ADMIN", emailVerified: true },
  });
  createdSource.userId = admin.id;
  const category = await prisma.category.create({ data: { name: `Fresh Category ${runId}`, slug: `fresh-category-${runId}` } });
  createdSource.categoryId = category.id;
  const product = await prisma.product.create({
    data: {
      categoryId: category.id, name: `Fresh Product ${runId}`, slug: `fresh-product-${runId}`,
      description: "fresh install proof", price: "300.00", stock: 2,
      images: [`/uploads/products/${imageName}`],
    },
  });
  createdSource.productId = product.id;
  await prisma.productImage.create({ data: { productId: product.id, url: `/uploads/products/${imageName}`, isFeatured: true } });
  await prisma.$disconnect();

  let archiveBytes;
  let sourceFingerprint;
  let sourceParts;
  await check("backup from source store", async () => {
    sourceParts = await currentSchemaFingerprintParts({ ...process.env, DATABASE_URL: sourceUrl });
    sourceFingerprint = createHash("sha256").update(JSON.stringify(sourceParts)).digest("hex");
    await startServer(sourceUrl, sourceDirs);
    const cookie = await signIn(adminEmail);
    console.log("cycle: backup");
    const done = await backupViaApi(cookie);
    archiveBytes = await readFile(join(sourceDirs.backups, done.archiveName));
    await stopServer();
    return `${done.archiveName}, ${archiveBytes.length} bytes`;
  });

  // Temporary admin on the fresh install (structure only, no store data).
  const target = await connectionFor(targetUrl, targetDb);
  const bcrypt2 = (await import("bcryptjs")).default;
  await target.query(
    "INSERT INTO `User` (id, name, email, emailVerified, passwordHash, role, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, 'ADMIN', NOW(3), NOW(3))",
    [randomUUID(), "Temp Admin", tempAdminEmail, await bcrypt2.hash(password, 10)],
  );
  await target.query(
    "INSERT INTO `StoreConfig` (id, storeName, isOnboarded, updatedAt) VALUES ('store-config-singleton', 'Fresh Install', 1, NOW(3))",
  );
  await target.end();

  await check("fresh-install restore on new domain; archived admin and image return", async () => {
    await startServer(targetUrl, targetDirs, "https://new-domain.example");
    let cookie = await signIn(tempAdminEmail);
    const uploaded = await uploadAndValidate(cookie, archiveBytes, `fresh-${runId}.zip`);
    assert.equal(uploaded.summary.report.compatible, true,
      `compatibility: ${JSON.stringify(uploaded.summary.report)}`);
    console.log("cycle: restore");
    await restoreViaApi(cookie, uploaded.summary.archiveName);
    cookie = await signIn(adminEmail); // archived credentials, not temp admin
    const checkConn = await connectionFor(targetUrl, targetDb);
    try {
      const [[row]] = await checkConn.query("SELECT name, images FROM `Product` WHERE slug = ?", [`fresh-product-${runId}`]);
      assert.equal(row.name, `Fresh Product ${runId}`);
      assert.ok(!JSON.stringify(row.images).includes("127.0.0.1"), "image URL still points at source domain");
    } finally {
      await checkConn.end().catch(() => {});
    }
    assert.ok(existsSync(join(targetDirs.uploads, "products", imageName)), "image file not restored");
    return "product, image and archived admin verified";
  });

  await check("backup -> restore -> backup -> restore keeps schema fingerprint compatible", async () => {
    console.log("cycle: sign in");
    const cookie = await signIn(adminEmail);
    console.log("cycle: fingerprint before");
    const targetParts = await currentSchemaFingerprintParts({ ...process.env, DATABASE_URL: targetUrl });
    const fingerprintBefore = createHash("sha256").update(JSON.stringify(targetParts)).digest("hex");
    if (fingerprintBefore !== sourceFingerprint) {
      for (const section of ["tables", "columns", "indexes", "foreignKeys"]) {
        const sourceRows = new Set((sourceParts[section] ?? []).map((row) => JSON.stringify(row)));
        const targetRows = new Set((targetParts[section] ?? []).map((row) => JSON.stringify(row)));
        for (const row of sourceRows) if (!targetRows.has(row)) console.log(`fingerprint diff ${section} only in source: ${row}`);
        for (const row of targetRows) if (!sourceRows.has(row)) console.log(`fingerprint diff ${section} only in restored: ${row}`);
      }
    }
    assert.equal(fingerprintBefore, sourceFingerprint,
      "restored schema fingerprint differs from source (columns/references/rules compared, constraint-name prefix normalised)");
    const done = await backupViaApi(cookie);
    const secondBytes = await readFile(join(targetDirs.backups, done.archiveName));
    console.log("cycle: upload/validate");
    const uploaded = await uploadAndValidate(cookie, secondBytes, `fresh-cycle-${runId}.zip`);
    assert.equal(uploaded.summary.report.compatible, true,
      `second-cycle compatibility: ${JSON.stringify(uploaded.summary.report)}`);
    await restoreViaApi(cookie, uploaded.summary.archiveName);
    console.log("cycle: fingerprint after");
    const fingerprintAfter = await currentSchemaFingerprint({ ...process.env, DATABASE_URL: targetUrl });
    assert.equal(fingerprintAfter, sourceFingerprint);
    await stopServer();
    return "fingerprint stable across two restore cycles";
  });
} finally {
  await stopServer().catch(() => {});
  // Clean only rows this script created in the source; target DB is a
  // disposable fresh-install fixture and is left for inspection.
  try {
    process.env.DATABASE_URL = sourceUrl;
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient();
    await prisma.product.deleteMany({ where: { slug: `fresh-product-${runId}` } }).catch(() => {});
    await prisma.category.deleteMany({ where: { slug: `fresh-category-${runId}` } }).catch(() => {});
    if (createdSource.userId) {
      await prisma.session.deleteMany({ where: { userId: createdSource.userId } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: createdSource.userId } }).catch(() => {});
    }
    if (createdSource.storeConfigCreated) {
      await prisma.storeConfig.delete({ where: { id: "store-config-singleton" } }).catch(() => {});
    } else if (createdSource.priorStorageConfig !== undefined) {
      await prisma.storeConfig.update({
        where: { id: "store-config-singleton" },
        data: { storageConfig: createdSource.priorStorageConfig },
      }).catch(() => {});
    }
    await prisma.$disconnect().catch(() => {});
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
const failed = results.filter(([, status]) => status === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} fresh-install checks passed`);
if (failed.length) process.exitCode = 1;
