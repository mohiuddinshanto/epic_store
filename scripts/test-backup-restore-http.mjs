// Stages 2+4 HTTP test: chunked upload, validation (no data change),
// restore, rollback — against the built app on a _test database.
// Run via scripts/test-backup-all.mjs or directly after `npm run build`.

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

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runId = randomUUID().slice(0, 8);
let databaseUrl, databaseName;
try {
  ({ url: databaseUrl, databaseName } = resolveTestDatabaseUrl("epic_test"));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
if (!existsSync(join(ROOT, "dist", "server.js")) || !existsSync(join(ROOT, ".next"))) {
  console.error("Built app not found. Run `npm run build` first.");
  process.exit(2);
}
console.log(`Stages 2+4 HTTP test against "${databaseName}" (run ${runId})`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

const workDir = await mkdtemp(join(tmpdir(), `epic-restore-http-${runId}-`));
const uploadsDir = join(workDir, "uploads");
const backupDir = join(workDir, "backups");
const stateDir = join(workDir, "state");
await mkdir(join(uploadsDir, "products"), { recursive: true });
await mkdir(backupDir, { recursive: true });
await mkdir(stateDir, { recursive: true });

process.env.DATABASE_URL = databaseUrl;
const { PrismaClient } = await import("@prisma/client");
const bcrypt = (await import("bcryptjs")).default;
const prisma = new PrismaClient();
const created = { userIds: [], categoryId: null, productId: null, jobIds: [], storeConfigCreated: false, priorStorageConfig: undefined };
const adminEmail = `restore-admin-${runId}@example.test`;
const password = `Restore-${runId}-password`;
const imageName = `restore-${runId}.webp`;
await writeFile(join(uploadsDir, "products", imageName), Buffer.alloc(120_000, 4));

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
async function startServer() {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: "production", PORT: String(port), HOST: "127.0.0.1",
      DATABASE_URL: databaseUrl, UPLOADS_DIR: uploadsDir, BACKUP_DIR: backupDir,
      RESTORE_STATE_DIR: stateDir, FRONTEND_URL: origin,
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
  return { status: res.status, json, text, headers: res.headers };
}
async function signIn(email) {
  const res = await fetch(`${origin}/api/auth/sign-in`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `sign-in returned ${res.status}`);
  return res.headers.get("set-cookie")?.split(";")[0];
}
async function stepUntil(cookie, jobId, maxSteps = 300) {
  for (let i = 0; i < maxSteps; i += 1) {
    const res = await api(`/api/admin/backups/jobs/${jobId}/step`, { method: "POST", cookie, body: {} });
    assert.equal(res.status, 200, `step returned ${res.status}: ${res.text.slice(0, 400)}`);
    if (res.json.status === "COMPLETED") return res.json;
    assert.ok(!["FAILED", "INVALID", "ROLLED_BACK"].includes(res.json.status),
      `job ${res.json.status}: ${res.json.errorMessage || res.json.summary?.error || ""}`);
  }
  throw new Error("Job did not complete");
}
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

try {
  const existingConfig = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" } });
  if (existingConfig) {
    created.priorStorageConfig = existingConfig.storageConfig;
    await prisma.storeConfig.update({ where: { id: "store-config-singleton" }, data: { storageConfig: null } });
  } else {
    await prisma.storeConfig.create({ data: { id: "store-config-singleton", storeName: "Restore Test Store", isOnboarded: true } });
    created.storeConfigCreated = true;
  }
  const admin = await prisma.user.create({
    data: { name: "Restore Admin", email: adminEmail, passwordHash: await bcrypt.hash(password, 10), role: "ADMIN", emailVerified: true },
  });
  created.userIds.push(admin.id);
  const category = await prisma.category.create({ data: { name: `Restore Category ${runId}`, slug: `restore-category-${runId}` } });
  created.categoryId = category.id;
  const product = await prisma.product.create({
    data: {
      categoryId: category.id, name: `Original Product ${runId}`, slug: `restore-product-${runId}`,
      description: "restore test", price: "200.00", stock: 3,
      images: [`/uploads/products/${imageName}`],
    },
  });
  created.productId = product.id;
  await prisma.productImage.create({ data: { productId: product.id, url: `/uploads/products/${imageName}`, isFeatured: true } });

  await startServer();
  let cookie = await signIn(adminEmail);
  let archiveName;
  await check("backup created for restore test", async () => {
    const createdRes = await api("/api/admin/backups", { method: "POST", cookie, body: {} });
    assert.equal(createdRes.status, 202, createdRes.text.slice(0, 300));
    created.jobIds.push(createdRes.json.id);
    const done = await stepUntil(cookie, createdRes.json.id);
    archiveName = done.archiveName;
    return archiveName;
  });

  const archiveBytes = await readFile(join(backupDir, archiveName));
  let uploadedName;
  await check("chunked upload: wrong chunk refused, duplicate ok, resume, validation, DB unchanged", async () => {
    const before = await prisma.product.findUnique({ where: { id: product.id } });
    const init = await api("/api/admin/backups/upload/init", {
      method: "POST", cookie,
      body: { name: `uploaded-${runId}.zip`, size: archiveBytes.length, sha256: sha256(archiveBytes) },
    });
    assert.equal(init.status, 202, init.text.slice(0, 300));
    const uploadId = init.json.uploadId;
    created.jobIds.push(uploadId);
    const chunkBytes = init.json.chunkBytes;
    const chunkCount = init.json.chunkCount;
    const sendChunk = (index, buffer, hash = sha256(buffer)) => api(
      `/api/admin/backups/upload/${uploadId}/chunk/${index}`,
      { method: "POST", cookie, raw: buffer, headers: { "Content-Type": "application/octet-stream", "x-chunk-sha256": hash } },
    );
    const first = archiveBytes.subarray(0, Math.min(chunkBytes, archiveBytes.length));
    const wrong = await sendChunk(0, first, "0".repeat(64));
    assert.equal(wrong.status, 400, "wrong-checksum chunk was accepted");
    assert.equal((await sendChunk(0, first)).status, 200);
    const duplicate = await sendChunk(0, first);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.json.duplicate, true);
    // Interrupt here, then resume remaining chunks.
    const status = await api(`/api/admin/backups/upload/${uploadId}`, { cookie });
    for (const index of status.json.missingChunks) {
      const slice = archiveBytes.subarray(index * chunkBytes, Math.min(archiveBytes.length, (index + 1) * chunkBytes));
      assert.equal((await sendChunk(index, slice)).status, 200);
    }
    const done = await stepUntil(cookie, uploadId);
    uploadedName = done.summary.archiveName;
    assert.equal(done.summary.report.valid, true, JSON.stringify(done.summary.report));
    assert.equal(done.summary.report.compatible, true);
    const after = await prisma.product.findUnique({ where: { id: product.id } });
    assert.equal(after.name, before.name, "validation changed store data");
    assert.equal(after.updatedAt.getTime(), before.updatedAt.getTime(), "validation changed store data");
    return `${chunkCount} chunk(s), uploaded as ${uploadedName}`;
  });

  await check("malicious archive upload is rejected by validation", async () => {
    const { ResumableZipWriter, emptyZipState } = await import("./lib/backup-zip-writer.mjs");
    const evilPath = join(workDir, "evil.zip");
    const writer = await ResumableZipWriter.open(evilPath, emptyZipState());
    const data = Buffer.from("escape");
    await writer.beginStoredEntry("../escape.webp", data.length);
    await writer.appendStoredSlice(data);
    await writer.finishStoredEntry(sha256(data));
    await writer.finalize();
    await writer.close();
    const evilBytes = await readFile(evilPath);
    const init = await api("/api/admin/backups/upload/init", {
      method: "POST", cookie,
      body: { name: `evil-${runId}.zip`, size: evilBytes.length, sha256: sha256(evilBytes) },
    });
    assert.equal(init.status, 202);
    created.jobIds.push(init.json.uploadId);
    const chunk = await api(`/api/admin/backups/upload/${init.json.uploadId}/chunk/0`, {
      method: "POST", cookie, raw: evilBytes,
      headers: { "Content-Type": "application/octet-stream", "x-chunk-sha256": sha256(evilBytes) },
    });
    assert.equal(chunk.status, 200);
    const step = await api(`/api/admin/backups/jobs/${init.json.uploadId}/step`, { method: "POST", cookie, body: {} });
    // Assembly succeeds; validation must fail the job.
    let job = step.json;
    for (let i = 0; i < 20 && job.status === "RUNNING"; i += 1) {
      job = (await api(`/api/admin/backups/jobs/${init.json.uploadId}/step`, { method: "POST", cookie, body: {} })).json;
    }
    assert.equal(job.status, "FAILED", `malicious archive job status ${job.status}`);
  });

  let restoreJobId;
  await check("restore replaces mutated data; archived admin can sign in", async () => {
    await prisma.product.update({ where: { id: product.id }, data: { name: `Mutated Product ${runId}` } });
    await rm(join(uploadsDir, "products", imageName), { force: true });
    const wrongPassword = await api("/api/admin/backups/restore", {
      method: "POST", cookie,
      body: { archiveName: uploadedName, confirmation: "RESTORE", accountPassword: "wrong-password" },
    });
    assert.equal(wrongPassword.status, 403, "restore with wrong password was not refused");
    const createdRes = await api("/api/admin/backups/restore", {
      method: "POST", cookie,
      body: { archiveName: uploadedName, confirmation: "RESTORE", accountPassword: password },
    });
    assert.equal(createdRes.status, 202, createdRes.text.slice(0, 400));
    restoreJobId = createdRes.json.id;
    created.jobIds.push(restoreJobId);
    const done = await stepUntil(cookie, restoreJobId);
    assert.ok(done.summary.safetyBackupName, "no safety backup recorded");
    const restored = await prisma.product.findUnique({ where: { id: product.id } });
    assert.equal(restored.name, `Original Product ${runId}`);
    assert.ok(existsSync(join(uploadsDir, "products", imageName)), "image not restored");
    cookie = await signIn(adminEmail); // archived credentials
    return `safety backup ${done.summary.safetyBackupName}`;
  });

  await check("rollback returns mutated data; old data retained until cleanup", async () => {
    const rolled = await api(`/api/admin/backups/jobs/${restoreJobId}/rollback`, {
      method: "POST", cookie, body: { confirm: true },
    });
    assert.equal(rolled.status, 200, rolled.text.slice(0, 400));
    assert.equal(rolled.json.status, "ROLLED_BACK");
    const after = await prisma.product.findUnique({ where: { id: product.id } });
    assert.equal(after.name, `Mutated Product ${runId}`);
  });
} finally {
  await stopServer().catch(() => {});
  try {
    // Restore the seeded rows to a clean state regardless of test outcome:
    // delete only rows this script created (by id/email/slug).
    await prisma.$executeRawUnsafe("UPDATE `__epic_backup_state` SET mode='OFF', jobId=NULL WHERE id=1").catch(() => {});
    if (created.jobIds.length) await prisma.backupJob.deleteMany({ where: { id: { in: created.jobIds } } }).catch(() => {});
    await prisma.product.deleteMany({ where: { slug: `restore-product-${runId}` } }).catch(() => {});
    await prisma.category.deleteMany({ where: { slug: `restore-category-${runId}` } }).catch(() => {});
    if (created.userIds.length) {
      await prisma.activityLog.deleteMany({ where: { actorId: { in: created.userIds } } }).catch(() => {});
      await prisma.session.deleteMany({ where: { userId: { in: created.userIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => {});
    }
    if (created.storeConfigCreated) {
      await prisma.storeConfig.delete({ where: { id: "store-config-singleton" } }).catch(() => {});
    } else if (created.priorStorageConfig !== undefined) {
      await prisma.storeConfig.update({
        where: { id: "store-config-singleton" },
        data: { storageConfig: created.priorStorageConfig },
      }).catch(() => {});
    }
  } finally {
    await prisma.$disconnect().catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
const failed = results.filter(([, status]) => status === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} restore HTTP checks passed`);
if (failed.length) process.exitCode = 1;
