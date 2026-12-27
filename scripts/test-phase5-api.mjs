import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import bcrypt from "bcryptjs";
import mysql from "mysql2/promise";
import yazl from "yazl";
import { chromium } from "playwright-core";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import lockModule from "./lib/restore-lock.cjs";
import { encryptArchiveFile, decryptArchiveFile, isEncryptedArchiveFile } from "./lib/archive-encryption.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const check = args.find(a => a.startsWith("--case="))?.slice("--case=".length) || "ALL";

const tempRoot = await mkdtemp(join(tmpdir(), "phase5-test-"));
const backupDir = join(tempRoot, "backups");
const uploadsDir = join(tempRoot, "uploads");
const outsideDir = join(tempRoot, "outside");
const screenshotsDir = join(tempRoot, "screenshots");
await mkdir(backupDir, { recursive: true });
await mkdir(uploadsDir, { recursive: true });
await mkdir(outsideDir, { recursive: true });
await mkdir(screenshotsDir, { recursive: true });

async function freePort() {
  const s = createServer();
  await new Promise((r, j) => { s.once("error", j); s.listen(0, "127.0.0.1", r); });
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}

const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
let conn;
let appProc;
let baseUrl;
let getAppOut = () => "";
const createdUsers = [];
const createdJobIds = [];
let allSelectedCasesPassed = false;
let originalStoreConfig;
let originalIsOnboarded;
let originalStoreUpdatedAt;

async function startApp(port, env = {}) {
  const child = spawn(process.execPath, [tsxCli, "server.js", "--dev"], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: target.url.toString(),
      BACKUP_DIR: backupDir,
      UPLOADS_DIR: uploadsDir,
      RESTORE_ALLOWED_ROOTS: uploadsDir,
      BACKUP_RATE_LIMIT_MAX: env.BACKUP_RATE_LIMIT_MAX || "50",
      PORT: String(port),
      HOST: "127.0.0.1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", c => { out += c.toString(); });
  child.stderr.on("data", c => { out += c.toString(); });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`App exited early (${child.exitCode}): ${out.slice(-800)}`);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/store/status`); if (r.status === 200) return { child, get out() { return out; } }; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill("SIGTERM");
  throw new Error(`App did not start on port ${port}: ${out.slice(-800)}`);
}

async function stopApp(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise(r => {
    const t = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 5000);
    child.once("close", () => { clearTimeout(t); r(); });
  });
}

async function seedUsers() {
  const adminEmail = `p5-admin-${randomUUID().slice(0, 8)}@example.invalid`;
  const staffEmail = `p5-staff-${randomUUID().slice(0, 8)}@example.invalid`;
  const adminPass = randomBytes(12).toString("hex");
  const staffPass = randomBytes(12).toString("hex");
  const adminId = `p5a_${randomUUID().slice(0, 8)}`;
  const staffId = `p5s_${randomUUID().slice(0, 8)}`;
  const adminToken = `p5at_${randomBytes(24).toString("hex")}`;
  const staffToken = `p5st_${randomBytes(24).toString("hex")}`;
  await conn.query("INSERT INTO User (id, name, email, passwordHash, role, createdAt, updatedAt) VALUES (?, 'P5 Admin', ?, ?, 'ADMIN', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [adminId, adminEmail, await bcrypt.hash(adminPass, 6)]);
  await conn.query("INSERT INTO User (id, name, email, passwordHash, role, staffType, createdAt, updatedAt) VALUES (?, 'P5 Staff', ?, ?, 'STAFF', 'ORDER_MANAGER', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [staffId, staffEmail, await bcrypt.hash(staffPass, 6)]);
  await conn.query("INSERT INTO Session (id, userId, token, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [`s_${adminId}`, adminId, adminToken]);
  await conn.query("INSERT INTO Session (id, userId, token, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [`s_${staffId}`, staffId, staffToken]);
  const keyText = process.env.APP_ENCRYPTION_KEY || "";
  if (keyText.length >= 32) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
    const storageJson = JSON.stringify({ provider: "local", folderPath: uploadsDir, publicBaseUrl: "http://127.0.0.1:3100/uploads" });
    const body = Buffer.concat([cipher.update(storageJson, "utf8"), cipher.final()]);
    const enc = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${body.toString("base64")}` });
    await conn.query("UPDATE StoreConfig SET isOnboarded=1, storageConfig=? WHERE id='store-config-singleton'", [enc]);
  } else {
    await conn.query("UPDATE StoreConfig SET isOnboarded=1 WHERE id='store-config-singleton'");
  }
  createdUsers.push(adminId, staffId);
  return { adminCookie: `epic_session=${adminToken}`, staffCookie: `epic_session=${staffToken}`, adminToken, staffToken, adminEmail, adminPass };
}

try {
  conn = await mysql.createConnection({
    host: target.url.hostname,
    port: Number(target.url.port || 3306),
    user: decodeURIComponent(target.url.username),
    password: decodeURIComponent(target.url.password),
    database: target.database,
    charset: "utf8mb4",
  });
  const [[originalStore]] = await conn.query("SELECT storageConfig, isOnboarded, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  if (originalStore) {
    originalStoreConfig = originalStore.storageConfig;
    originalIsOnboarded = originalStore.isOnboarded;
    originalStoreUpdatedAt = originalStore.updatedAt;
  }
  const users = await seedUsers();
  const report = {};

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const rateLimitMax = check === "UI8" ? "3" : "50";
  const started = await startApp(port, { BACKUP_RATE_LIMIT_MAX: rateLimitMax });
  appProc = started.child;
  getAppOut = () => started.out;

  const req = (path, opts = {}) => {
    const headers = new Headers(opts.headers || {});
    if (headers.has("Cookie") && !headers.has("Origin")) headers.set("Origin", baseUrl);
    return fetch(`${baseUrl}${path}`, { ...opts, headers });
  };

  if (["ALL", "UI1"].includes(check)) {
    const routes = [
      ["GET", "/api/admin/backups"],
      ["POST", "/api/admin/backups", {}],
      ["GET", "/api/admin/backups/jobs/nonexistent"],
      ["GET", "/api/admin/backups/nonexistent.zip"],
      ["GET", "/api/admin/backups/nonexistent.zip/download"],
      ["DELETE", "/api/admin/backups/nonexistent.zip"],
      ["POST", "/api/admin/backups/validate", { archiveName: "nonexistent.zip" }],
      ["POST", "/api/admin/backups/restore", { archiveName: "nonexistent.zip", confirmation: "RESTORE" }],
    ];
    for (const [method, path, body] of routes) {
      const headers = body !== undefined ? { "Content-Type": "application/json" } : {};
      const anon = await req(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      assert.equal(anon.status, 401, `UI1: anon ${method} ${path} expected 401, got ${anon.status}`);
      const staff = await req(path, { method, headers: { ...headers, Cookie: users.staffCookie }, body: body !== undefined ? JSON.stringify(body) : undefined });
      assert.equal(staff.status, 403, `UI1: staff ${method} ${path} expected 403, got ${staff.status}`);
    }
    const adminList = await req("/api/admin/backups", { headers: { Cookie: users.adminCookie } });
    assert.equal(adminList.status, 200, `UI1: admin list expected 200, got ${adminList.status}`);
    report.UI1 = { routesChecked: routes.length, anonAll401: true, staffAll403: true, admin200: true };
  }

  if (["ALL", "UI2"].includes(check)) {
    const traversalNames = ["../secret.zip", "..\\secret.zip", "sub/secret.zip", "evil.exe", "bad..name.zip"];
    for (const name of traversalNames) {
      const r = await req(`/api/admin/backups/${encodeURIComponent(name)}`, { headers: { Cookie: users.adminCookie } });
      assert.ok([400, 404].includes(r.status), `UI2: traversal ${name} got ${r.status}`);
      const d = await req(`/api/admin/backups/${encodeURIComponent(name)}/download`, { headers: { Cookie: users.adminCookie } });
      assert.ok([400, 404].includes(d.status), `UI2: download traversal ${name} got ${d.status}`);
    }
    // Create a dummy zip inside backupDir to test outside allow-list destination
    const dummy = join(backupDir, "dummy-ui2.zip");
    await writeFile(dummy, "not-a-zip");
    const outsideVal = await req("/api/admin/backups/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: users.adminCookie },
      body: JSON.stringify({ archiveName: "dummy-ui2.zip", filesDest: outsideDir, storageDest: "local" }),
    });
    assert.equal(outsideVal.status, 400, `UI2: outside allow-list expected 400, got ${outsideVal.status}`);
    const outsideData = await outsideVal.json();
    assert.match(outsideData.error || "", /allow-list/i);
    await rm(dummy, { force: true });
    report.UI2 = { traversalBlocked: traversalNames.length, outsideAllowListBlocked: true };
  }

  if (["ALL", "UI3"].includes(check)) {
    // Write a corrupt archive & a zip-slip archive into backupDir
    const corruptName = "corrupt-ui3.zip";
    await writeFile(join(backupDir, corruptName), "not a valid zip file");
    const rCorrupt = await req("/api/admin/backups/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: users.adminCookie },
      body: JSON.stringify({ archiveName: corruptName, storageDest: "local" }),
    });
    assert.equal(rCorrupt.status, 400);
    const corruptBody = await rCorrupt.json();
    assert.equal(corruptBody.valid, false);
    assert.ok(corruptBody.error);

    // Malicious symlink zip
    const evilName = "evil-symlink-ui3.zip";
    const out = createWriteStream(join(backupDir, evilName), { flags: "wx" });
    const done = finished(out);
    const zip = new yazl.ZipFile();
    zip.outputStream.pipe(out);
    zip.addBuffer(Buffer.from("x"), "link", { mode: 0o120777 });
    zip.end({ forceZip64Format: true });
    await done;
    const rEvil = await req("/api/admin/backups/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: users.adminCookie },
      body: JSON.stringify({ archiveName: evilName, storageDest: "local" }),
    });
    assert.equal(rEvil.status, 400);
    await rm(join(backupDir, corruptName), { force: true });
    await rm(join(backupDir, evilName), { force: true });
    report.UI3 = { corruptRejected: true, symlinkRejected: true };
  }

  if (["ALL", "UI4"].includes(check)) {
    // Insert a stale RUNNING job with a temp file, restart server, verify marked INTERRUPTED & temp file cleaned
    const staleTemp = join(backupDir, "stale-partial-ui4.partial");
    await writeFile(staleTemp, "partial-bytes");
    const staleId = `stale_${randomUUID().slice(0, 8)}`;
    createdJobIds.push(staleId);
    await conn.query("INSERT INTO BackupJob (id, type, status, phase, progress, tempPath, startedAt, createdAt, updatedAt) VALUES (?, 'BACKUP', 'RUNNING', 'EXPORTING_DATABASE', 30, ?, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [staleId, staleTemp]);
    await stopApp(appProc);
    const restarted = await startApp(port);
    appProc = restarted.child;
    const [[jobRow]] = await conn.query("SELECT status, phase FROM BackupJob WHERE id=?", [staleId]);
    assert.equal(jobRow?.status, "INTERRUPTED", `UI4: expected INTERRUPTED, got ${jobRow?.status}`);
    const tempExists = await readFile(staleTemp).then(() => true, () => false);
    assert.equal(tempExists, false, "UI4: stale temp file was not cleaned on restart");
    report.UI4 = { jobId: staleId, statusAfterRestart: jobRow.status, tempCleaned: true };
  }

  if (["ALL", "UI5"].includes(check)) {
    // Seed a RUNNING job in DB, verify POST /api/admin/backups and POST /api/admin/backups/restore return 409
    const lockJobId = `lock_${randomUUID().slice(0, 8)}`;
    await conn.query("INSERT INTO BackupJob (id, type, status, phase, progress, startedAt, createdAt, updatedAt) VALUES (?, 'BACKUP', 'RUNNING', 'EXPORTING_DATABASE', 50, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))", [lockJobId]);
    const dummy = join(backupDir, "dummy-ui5.zip");
    await writeFile(dummy, "zip");
    const b = await req("/api/admin/backups", { method: "POST", headers: { "Content-Type": "application/json", Cookie: users.adminCookie }, body: JSON.stringify({}) });
    assert.equal(b.status, 409, `UI5: concurrent backup expected 409, got ${b.status}`);
    const r = await req("/api/admin/backups/restore", { method: "POST", headers: { "Content-Type": "application/json", Cookie: users.adminCookie }, body: JSON.stringify({ archiveName: "dummy-ui5.zip", confirmation: "RESTORE", accountPassword: users.adminPass }) });
    assert.equal(r.status, 409, `UI5: concurrent restore expected 409, got ${r.status}`);
    await conn.query("DELETE FROM BackupJob WHERE id=?", [lockJobId]);
    await rm(dummy, { force: true });
    report.UI5 = { concurrentBackupStatus: b.status, concurrentRestoreStatus: r.status };
  }

  if (["ALL", "UI6"].includes(check)) {
    const pass = `StrongPass-${randomBytes(6).toString("hex")}`;
    const wrong = `WrongPass-${randomBytes(6).toString("hex")}`;
    const secretMarker = `PLAINTEXT_SECRET_MARKER_${randomBytes(6).toString("hex")}`;
    const plainZip = join(tempRoot, "plain-ui6.zip");
    const encFile = join(backupDir, "encrypted-ui6.zip.enc");
    const decFile = join(tempRoot, "dec-ui6.zip");
    await writeFile(plainZip, `HEADER-${secretMarker}-TRAILER`);
    await encryptArchiveFile(plainZip, encFile, pass);
    assert.equal(await isEncryptedArchiveFile(encFile), true);
    const encBytes = await readFile(encFile);
    assert.equal(encBytes.includes(Buffer.from(secretMarker)), false, "UI6: plaintext marker leaked into encrypted archive");
    assert.equal(encBytes.includes(Buffer.from(pass)), false, "UI6: passphrase leaked into encrypted archive");
    await assert.rejects(() => decryptArchiveFile(encFile, decFile, wrong), /Wrong passphrase/i);
    await decryptArchiveFile(encFile, decFile, pass);
    const restored = await readFile(decFile, "utf8");
    assert.ok(restored.includes(secretMarker), "UI6: decrypted payload did not match original");
    await rm(encFile, { force: true });
    report.UI6 = { encryptedHeader: true, plaintextAbsent: true, wrongPassphraseRejected: true, roundtripVerified: true };
  }

  if (["ALL", "UI7"].includes(check)) {
    // Trigger create backup -> download -> delete -> check ActivityLog rows and secret scan
    const dummyName = "audit-ui7.zip";
    await writeFile(join(backupDir, dummyName), "audit-content");
    const dl = await req(`/api/admin/backups/${dummyName}/download`, { headers: { Cookie: users.adminCookie } });
    assert.equal(dl.status, 200);
    await dl.text();
    const del = await req(`/api/admin/backups/${dummyName}`, { method: "DELETE", headers: { Cookie: users.adminCookie } });
    assert.equal(del.status, 200);
    const [logs] = await conn.query("SELECT action, entityType, after FROM ActivityLog WHERE entityType='Backup' AND action IN ('BACKUP_DOWNLOAD','BACKUP_DELETE')");
    const actions = new Set(logs.map(l => l.action));
    assert.ok(actions.has("BACKUP_DOWNLOAD") && actions.has("BACKUP_DELETE"), "UI7: missing ActivityLog audit rows");
    const logBlob = JSON.stringify(logs);
    const pw = decodeURIComponent(target.url.password);
    if (pw.length >= 6) assert.equal(logBlob.includes(pw), false, "UI7: DB password leaked into audit log");
    if (process.env.APP_ENCRYPTION_KEY?.length >= 8) assert.equal(logBlob.includes(process.env.APP_ENCRYPTION_KEY), false, "UI7: APP_ENCRYPTION_KEY leaked into audit log");
    report.UI7 = { auditActions: [...actions], secretLeak: false };
  }

  if (["ALL", "UI8"].includes(check)) {
    if (check === "ALL") {
      await stopApp(appProc);
      const limited = await startApp(port, { BACKUP_RATE_LIMIT_MAX: "3" });
      appProc = limited.child;
      getAppOut = () => limited.out;
    }
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const r = await req("/api/admin/backups/nonexistent-rl.zip", { method: "DELETE", headers: { Cookie: users.adminCookie } });
      statuses.push(r.status);
    }
    assert.ok(statuses.includes(429), `UI8: expected HTTP 429 rate limit, got ${JSON.stringify(statuses)}`);
    report.UI8 = { statuses, rateLimited429: true };
    if (check === "ALL") {
      await stopApp(appProc);
      const restarted = await startApp(port);
      appProc = restarted.child;
      getAppOut = () => restarted.out;
    }
  }

  if (["ALL", "UI9"].includes(check)) {
    const browserPath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
    const browser = await chromium.launch({ headless: true, executablePath: browserPath, args: ["--no-sandbox"] });
    const shots = [];
    let createdArchiveName = null;
    try {
      for (const width of [375, 768, 1280]) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 } });
        await ctx.addCookies([{ name: "epic_session", value: users.adminToken, url: baseUrl, httpOnly: true, sameSite: "Lax" }]);
        const page = await ctx.newPage();
        page.setDefaultTimeout(30000);
        await page.goto(`${baseUrl}/admin?section=backups`, { waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { name: "Backup & Restore" }).waitFor({ state: "visible" });
        const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(scrollW <= width + 1, `UI9: horizontal overflow at ${width}px (scrollWidth=${scrollW})`);
        if (width === 1280) {
          // Real end-to-end UI flow: Create Full Backup -> wait for COMPLETED -> Validate Archive (Dry Run) -> Download check
          await page.getByRole("button", { name: "Create Full Backup" }).click();
          const deadline = Date.now() + 60_000;
          while (Date.now() < deadline) {
            const text = await page.textContent("body");
            if (text && text.includes("BACKUP — COMPLETED")) break;
            if (text && text.includes("BACKUP — FAILED")) throw new Error("UI9: Create Full Backup job FAILED in browser");
            await new Promise(r => setTimeout(r, 1000));
          }
          const listRes = await req("/api/admin/backups", { headers: { Cookie: users.adminCookie } });
          const listJson = await listRes.json();
          assert.ok(listJson.archives?.length >= 1, "UI9: no archive appeared after browser Create Full Backup");
          createdArchiveName = listJson.archives[0].name;
          // Archive is now loaded and auto-selected; click Validate Archive (Dry Run)
          await page.locator("select").first().waitFor({ state: "visible" });
          await page.waitForFunction((name) => {
            const sel = document.querySelector("select");
            return sel && sel.value === name;
          }, createdArchiveName, { timeout: 10000 }).catch(async () => {
            await page.locator("select").first().selectOption(createdArchiveName);
          });
          const [valResp] = await Promise.all([
            page.waitForResponse(r => r.url().includes("/api/admin/backups/validate") && r.request().method() === "POST"),
            page.getByRole("button", { name: "Validate Archive (Dry Run)" }).click(),
          ]);
          const valJson = await valResp.json();
          assert.equal(valResp.status(), 200, `UI9: /validate returned ${valResp.status()}: ${JSON.stringify(valJson)}`);
          assert.equal(valJson.valid, true, `UI9: validation failed: ${JSON.stringify(valJson)}`);
          await page.getByText(/Validated:/i).waitFor({ state: "visible", timeout: 10000 });
          // Verify authenticated download returns HTTP 200
          const dlRes = await page.request.get(`${baseUrl}/api/admin/backups/${encodeURIComponent(createdArchiveName)}/download`);
          assert.equal(dlRes.status(), 200, `UI9: browser download returned ${dlRes.status()}`);
          // Confirm app status still healthy
          const statusRes = await page.request.get(`${baseUrl}/api/store/status`);
          assert.equal(statusRes.status(), 200, "UI9: app unhealthy after backup/validate/download");
        }
        const shotPath = join(screenshotsDir, `backups-${width}px.png`);
        await page.screenshot({ path: shotPath, fullPage: true });
        shots.push(`backups-${width}px.png`);
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
    report.UI9 = { viewportsVerified: [375, 768, 1280], screenshots: shots, overflow: false, createdArchive: createdArchiveName, validatedInBrowser: true, downloaded200: true };
  }

  allSelectedCasesPassed = true;
  console.log(JSON.stringify({ status: "PASS", check, database: target.database, ...report }, null, 2));
} catch (err) {
  console.error("[server-log]", getAppOut().slice(-2500));
  throw err;
} finally {
  if (appProc) await stopApp(appProc);
  if (conn) {
    for (const id of createdJobIds) await conn.query("DELETE FROM BackupJob WHERE id=?", [id]).catch(() => {});
    for (const id of createdUsers) {
      await conn.query("DELETE FROM BackupJob WHERE actorId=?", [id]).catch(() => {});
      await conn.query("DELETE FROM ActivityLog WHERE actorId=?", [id]).catch(() => {});
      await conn.query("DELETE FROM Session WHERE userId=?", [id]).catch(() => {});
      await conn.query("DELETE FROM User WHERE id=?", [id]).catch(() => {});
    }
    if (originalStoreConfig !== undefined) {
      const locked = await stat(lockModule.lockPath(target.database)).then(() => true, () => false);
      if (!locked) await conn.query("UPDATE StoreConfig SET storageConfig=?, isOnboarded=?, updatedAt=? WHERE id='store-config-singleton'", [originalStoreConfig, originalIsOnboarded, originalStoreUpdatedAt]).catch(() => {});
    }
    await conn.end();
  }
  if (allSelectedCasesPassed) await rm(tempRoot, { recursive: true, force: true });
  else console.error(`[test-recovery-evidence] preserved temporary evidence at ${tempRoot}`);
}
