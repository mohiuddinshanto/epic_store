// Phase 1 end-to-end HTTP test against the BUILT app in production mode.
//
// One command:  node scripts/test-backup-phase1-http.mjs
// (run `npm run build` first)
//
// Safety:
// - Refuses any database whose name does not end in _test. The database is
//   EPIC_TEST_DB (default "epic_test"); credentials are taken from the
//   existing .env DATABASE_URL with only the database name replaced, or
//   from EPIC_TEST_DATABASE_URL when set. Secrets are never printed.
// - Sets every environment value for the server itself and uses its own
//   temporary UPLOADS_DIR / BACKUP_DIR / RESTORE_STATE_DIR.
// - Creates its own admin/staff users, category, product and image with a
//   unique run suffix, and deletes only what it created.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runId = randomUUID().slice(0, 8);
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Resolve and guard the test database --------------------------------
const { resolveTestDatabaseUrl } = await import("./lib/test-db-url.mjs");
let databaseUrl, databaseName;
try {
  ({ url: databaseUrl, databaseName } = resolveTestDatabaseUrl("epic_test"));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
console.log(`Phase 1 HTTP test against database "${databaseName}" (run ${runId})`);

const workDir = await mkdtemp(join(tmpdir(), `epic-phase1-http-${runId}-`));
const uploadsDir = join(workDir, "uploads");
const backupDir = join(workDir, "backups");
const stateDir = join(workDir, "state");
await mkdir(join(uploadsDir, "products"), { recursive: true });
await mkdir(backupDir, { recursive: true });
await mkdir(stateDir, { recursive: true });

// ---- Seed data through Prisma -------------------------------------------
process.env.DATABASE_URL = databaseUrl;
const { PrismaClient } = await import("@prisma/client");
const bcrypt = (await import("bcryptjs")).default;
const prisma = new PrismaClient();
const created = { userIds: [], categoryId: null, productId: null, jobIds: [], storeConfigCreated: false, priorStorageConfig: undefined };
const adminEmail = `phase1-admin-${runId}@example.test`;
const staffEmail = `phase1-staff-${runId}@example.test`;
const password = `Phase1-${runId}-password`;
const imageName = `phase1-${runId}.webp`;
const imageBytes = Buffer.alloc(300_000, 9);
await writeFile(join(uploadsDir, "products", imageName), imageBytes);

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

async function startServer(extraEnv = {}) {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    HOST: "127.0.0.1",
    DATABASE_URL: databaseUrl,
    UPLOADS_DIR: uploadsDir,
    BACKUP_DIR: backupDir,
    RESTORE_STATE_DIR: stateDir,
    FRONTEND_URL: origin,
    APP_ENCRYPTION_KEY: "phase1-test-app-encryption-key-0123456789",
    SETTINGS_ENC_KEY: "phase1-test-settings-encryption-key-012345",
    RESTORE_ENABLED: "false",
    BACKUP_STEP_BUDGET_MS: "5000",
    BACKUP_INACTIVITY_TIMEOUT_MINUTES: "5",
    ...extraEnv,
  };
  server = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  server.stdout.on("data", (d) => { output += d; });
  server.stderr.on("data", (d) => { output += d; });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited early (${server.exitCode}):\n${output.slice(-2000)}`);
    try {
      const res = await fetch(`${origin}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  throw new Error(`Server did not become healthy in 90s:\n${output.slice(-2000)}`);
}

async function stopServer() {
  if (!server || server.exitCode !== null) { server = null; return; }
  const child = server;
  server = null;
  child.kill();
  await Promise.race([
    new Promise((r) => child.once("exit", r)),
    sleep(10_000).then(() => child.kill("SIGKILL")),
  ]);
}

async function api(path, { method = "GET", cookie, body, headers = {} } = {}) {
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie, Origin: origin } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary or empty */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function signIn(email) {
  const res = await fetch(`${origin}/api/auth/sign-in`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `sign-in for ${email} returned ${res.status}`);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "sign-in did not set a session cookie");
  return cookie;
}

async function stepUntil(cookie, jobId, predicate, maxSteps = 200) {
  let job = null;
  for (let i = 0; i < maxSteps; i += 1) {
    const res = await api(`/api/admin/backups/jobs/${jobId}/step`, { method: "POST", cookie, body: {} });
    assert.equal(res.status, 200, `backup step returned ${res.status}: ${res.text.slice(0, 300)}`);
    job = res.json;
    if (predicate(job)) return job;
    assert.ok(!["FAILED", "INVALID"].includes(job.status), `backup ${job.status}: ${job.errorMessage || ""}`);
  }
  throw new Error(`Backup did not reach expected state after ${maxSteps} steps (last phase ${job?.phase})`);
}

const orderPayload = {
  paymentMethod: "cod",
  shippingDetails: { name: "Phase1 Test", phone: "01700000000", address: "Test address" },
  orderItems: [{ productId: "phase1-nonexistent-product", qty: 1 }],
};

try {
  // Seed: store config storage must point at our temp uploads (null = default root).
  const existingConfig = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" } });
  if (existingConfig) {
    created.priorStorageConfig = existingConfig.storageConfig;
    await prisma.storeConfig.update({ where: { id: "store-config-singleton" }, data: { storageConfig: null } });
  } else {
    await prisma.storeConfig.create({ data: { id: "store-config-singleton", storeName: "Phase1 Test Store", isOnboarded: true } });
    created.storeConfigCreated = true;
  }
  const passwordHash = await bcrypt.hash(password, 10);
  const admin = await prisma.user.create({ data: { name: "Phase1 Admin", email: adminEmail, passwordHash, role: "ADMIN", emailVerified: true } });
  const staff = await prisma.user.create({ data: { name: "Phase1 Staff", email: staffEmail, passwordHash, role: "STAFF", emailVerified: true } });
  created.userIds.push(admin.id, staff.id);
  const category = await prisma.category.create({ data: { name: `Phase1 Category ${runId}`, slug: `phase1-category-${runId}` } });
  created.categoryId = category.id;
  const product = await prisma.product.create({
    data: {
      categoryId: category.id,
      name: `Phase1 Product ${runId}`,
      slug: `phase1-product-${runId}`,
      description: "Phase 1 backup test product",
      price: "100.00",
      stock: 5,
      images: [`/uploads/products/${imageName}`],
    },
  });
  created.productId = product.id;
  await prisma.productImage.create({ data: { productId: product.id, url: `/uploads/products/${imageName}`, isFeatured: true } });

  await startServer();
  const adminCookie = await signIn(adminEmail);
  const staffCookie = await signIn(staffEmail);

  await check("anonymous and staff are refused", async () => {
    const anon = await api("/api/admin/backups");
    assert.equal(anon.status, 401, `anonymous list returned ${anon.status}`);
    const anonCreate = await api("/api/admin/backups", { method: "POST", body: {} });
    assert.ok([401, 403].includes(anonCreate.status), `anonymous create returned ${anonCreate.status}`);
    const staffList = await api("/api/admin/backups", { cookie: staffCookie });
    assert.equal(staffList.status, 403, `staff list returned ${staffList.status}`);
    const staffCreate = await api("/api/admin/backups", { method: "POST", cookie: staffCookie, body: {} });
    assert.equal(staffCreate.status, 403, `staff create returned ${staffCreate.status}`);
  });

  let backupJobId;
  let archiveName;
  await check("orders blocked during backup; stop, server restart, resume to completion", async () => {
    const createdRes = await api("/api/admin/backups", { method: "POST", cookie: adminCookie, body: {} });
    assert.equal(createdRes.status, 202, `create returned ${createdRes.status}: ${createdRes.text.slice(0, 300)}`);
    backupJobId = createdRes.json.id;
    created.jobIds.push(backupJobId);
    // Step into maintenance (DRAINING/ACTIVE), then stop stepping.
    const active = await stepUntil(adminCookie, backupJobId,
      (job) => ["DRAINING", "EXPORT_DB", "SCAN_FILES", "ARCHIVE"].includes(job.phase));
    const blocked = await api("/api/orders", { method: "POST", body: orderPayload });
    assert.equal(blocked.status, 503, `order during backup returned ${blocked.status}, expected retryable 503`);
    assert.ok(blocked.headers.get("retry-after"), "blocked order has no Retry-After header");
    const blockedAdmin = await api("/api/admin/coupons", { method: "POST", cookie: adminCookie, body: {} });
    assert.equal(blockedAdmin.status, 503, `admin write during backup returned ${blockedAdmin.status}`);
    // Restart the server mid-backup; checkpoint and maintenance must survive.
    await stopServer();
    await startServer();
    const cookie2 = adminCookie;
    const stillBlocked = await api("/api/orders", { method: "POST", body: orderPayload });
    assert.equal(stillBlocked.status, 503, `order after restart returned ${stillBlocked.status}; maintenance did not survive restart`);
    const done = await stepUntil(cookie2, backupJobId, (job) => job.status === "COMPLETED");
    archiveName = done.archiveName;
    assert.ok(archiveName, "completed job has no archive name");
    const unblocked = await api("/api/orders", { method: "POST", body: orderPayload });
    assert.notEqual(unblocked.status, 503, "orders still blocked after backup completed");
    return `phase at stop ${active.phase}, archive ${archiveName}, size ${done.archiveSize} bytes`;
  });

  await check("resumed chunked download verifies and ZIP is valid", async () => {
    const cookie = adminCookie;
    const manifest = await api(`/api/admin/backups/${encodeURIComponent(archiveName)}/download-manifest`, { cookie });
    assert.equal(manifest.status, 200);
    const { size, chunkBytes, chunkCount } = manifest.json;
    const chunks = new Array(chunkCount);
    const downloadChunk = async (index) => {
      const res = await fetch(`${origin}/api/admin/backups/${encodeURIComponent(archiveName)}/download?chunk=${index}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(res.status, 206, `chunk ${index} returned ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      const expected = res.headers.get("x-chunk-sha256");
      assert.equal(createHash("sha256").update(buffer).digest("hex"), expected, `chunk ${index} checksum mismatch`);
      chunks[index] = buffer;
    };
    await downloadChunk(0);
    // Simulated interruption: stop here, then resume from the next chunk.
    for (let i = 1; i < chunkCount; i += 1) await downloadChunk(i);
    const assembled = Buffer.concat(chunks);
    assert.equal(assembled.length, size, "assembled download size mismatch");
    const downloadPath = join(workDir, "downloaded.zip");
    await writeFile(downloadPath, assembled);
    const { verifyBackupArchive } = await import("./lib/backup-archive.mjs");
    const verification = await verifyBackupArchive(downloadPath);
    assert.equal(verification.status, "VERIFIED");
    assert.equal(verification.manifest.formatVersion, 2);
    assert.ok(verification.manifest.database.schemaFingerprint, "manifest has no schema fingerprint");
    const range = await fetch(`${origin}/api/admin/backups/${encodeURIComponent(archiveName)}/download`, {
      headers: { Cookie: cookie, Range: "bytes=0-99" },
    });
    assert.equal(range.status, 206, `range request returned ${range.status}`);
    assert.equal((await range.arrayBuffer()).byteLength, 100);
    return `${chunkCount} chunk(s) of ${chunkBytes} bytes, ${verification.tableCount} tables, ${verification.fileCount} files`;
  });

  await check("manual unlock invalidates backup and releases the store", async () => {
    const cookie = adminCookie;
    const createdRes = await api("/api/admin/backups", { method: "POST", cookie, body: {} });
    assert.equal(createdRes.status, 202);
    const jobId = createdRes.json.id;
    created.jobIds.push(jobId);
    await stepUntil(cookie, jobId, (job) => ["DRAINING", "EXPORT_DB", "SCAN_FILES", "ARCHIVE"].includes(job.phase));
    const noConfirm = await api(`/api/admin/backups/jobs/${jobId}/unlock`, { method: "POST", cookie, body: {} });
    assert.equal(noConfirm.status, 400, "unlock without confirmation was not refused");
    const unlocked = await api(`/api/admin/backups/jobs/${jobId}/unlock`, { method: "POST", cookie, body: { confirm: true } });
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.json.status, "INVALID");
    const order = await api("/api/orders", { method: "POST", body: orderPayload });
    assert.notEqual(order.status, 503, "store still locked after manual unlock");
    const list = await api("/api/admin/backups", { cookie });
    assert.ok(list.json.archives.some((a) => a.name === archiveName), "completed backup was deleted by unlock");
  });

  await check("inactivity timeout invalidates backup and releases the store", async () => {
    await stopServer();
    await startServer({ BACKUP_INACTIVITY_TIMEOUT_MINUTES: "0.05" }); // 3 seconds
    const cookie = adminCookie;
    const createdRes = await api("/api/admin/backups", { method: "POST", cookie, body: {} });
    assert.equal(createdRes.status, 202);
    const jobId = createdRes.json.id;
    created.jobIds.push(jobId);
    await stepUntil(cookie, jobId, (job) => ["DRAINING", "EXPORT_DB", "SCAN_FILES", "ARCHIVE"].includes(job.phase));
    await sleep(4000);
    const order = await api("/api/orders", { method: "POST", body: orderPayload });
    assert.notEqual(order.status, 503, "store still locked after inactivity timeout");
    const list = await api("/api/admin/backups", { cookie });
    const job = list.json.jobs.find((j) => j.id === jobId);
    assert.equal(job?.status, "INVALID", `timed-out job status is ${job?.status}`);
    assert.equal(list.json.maintenance.active, false, "maintenance still active after timeout");
  });
} finally {
  await stopServer().catch(() => {});
  // Clean up only what this script created.
  try {
    if (created.jobIds.length) await prisma.backupJob.deleteMany({ where: { id: { in: created.jobIds } } }).catch(() => {});
    if (created.userIds.length) {
      await prisma.activityLog.deleteMany({ where: { actorId: { in: created.userIds } } }).catch(() => {});
      await prisma.session.deleteMany({ where: { userId: { in: created.userIds } } }).catch(() => {});
    }
    if (created.productId) await prisma.product.delete({ where: { id: created.productId } }).catch(() => {});
    if (created.categoryId) await prisma.category.delete({ where: { id: created.categoryId } }).catch(() => {});
    if (created.userIds.length) await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => {});
    if (created.storeConfigCreated) {
      await prisma.storeConfig.delete({ where: { id: "store-config-singleton" } }).catch(() => {});
    } else if (created.priorStorageConfig !== undefined) {
      await prisma.storeConfig.update({
        where: { id: "store-config-singleton" },
        data: { storageConfig: created.priorStorageConfig },
      }).catch(() => {});
    }
    await prisma.$executeRawUnsafe("UPDATE `__epic_backup_state` SET mode='OFF', jobId=NULL WHERE id=1").catch(() => {});
    await prisma.$executeRawUnsafe("DELETE FROM `__epic_write_leases` WHERE expiresAt < NOW(3)").catch(() => {});
  } finally {
    await prisma.$disconnect().catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const failed = results.filter(([, status]) => status === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} HTTP checks passed`);
if (failed.length) process.exitCode = 1;
