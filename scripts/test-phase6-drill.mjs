import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import mysql from "mysql2/promise";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import { ensureMariaDB } from "./ensure-mariadb.mjs";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const targetDbName = args.find(a => a.startsWith("--confirm-db="))?.slice("--confirm-db=".length) || "phase6_drill_test";
const rawUrl = new URL(process.env.DATABASE_URL || "");
rawUrl.pathname = `/${targetDbName}`;
const target = requireConfirmedDatabase(rawUrl.toString(), args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());

const ensure = await ensureMariaDB({ databaseUrl: target.url.toString() });
assert.equal(ensure.status, "OK", `MariaDB unavailable: ${ensure.error}`);

const tempRoot = await mkdtemp(join(tmpdir(), "phase6-drill-"));
const uploadsNew = join(tempRoot, "uploads-new");
const backupOut = join(tempRoot, "out");
await mkdir(uploadsNew, { recursive: true });
await mkdir(backupOut, { recursive: true });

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
  const match = [...text.matchAll(/\n\{/g)].at(-1);
  if (!match) return JSON.parse(text.trim());
  return JSON.parse(text.slice(match.index + 1));
}

async function freePort() {
  const s = createServer();
  await new Promise((r, j) => { s.once("error", j); s.listen(0, "127.0.0.1", r); });
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}

function decApp(wrapper, keyStr) {
  const obj = typeof wrapper === "string" ? JSON.parse(wrapper) : wrapper;
  const [iv, tag, body] = String(obj.encrypted).split(".").map(p => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyStr.slice(0, 32)), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8"));
}

const benchDb = "store_db_bench";
const benchUrl = new URL(target.url.toString()); benchUrl.pathname = `/${benchDb}`;
const conn = await mysql.createConnection({
  host: target.url.hostname,
  port: Number(target.url.port || 3306),
  user: decodeURIComponent(target.url.username),
  password: decodeURIComponent(target.url.password),
  charset: "utf8mb4",
});
let appProc;
let schemasBefore = new Set();
try {
  const [sRows] = await conn.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
  schemasBefore = new Set(sRows.map(r => r.name));

  // Verify bench DB exists and has >=100,000 orders
  const [[benchOrders]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${benchDb}\`.\`Order\``);
  assert.ok(Number(benchOrders.n) >= 100_000, `Expected >=100000 orders in ${benchDb}, got ${benchOrders.n}`);

  // 1. Full streaming backup of store_db_bench (100k orders)
  const backupStart = Date.now();
  const bk = await runNode(
    ["--max-old-space-size=64", "--expose-gc", join(ROOT, "scripts", "create-backup.mjs"), `--confirm-db=${benchDb}`, "--out", backupOut, `--database=${benchDb}`],
    { ...process.env, DATABASE_URL: benchUrl.toString(), UPLOADS_DIR: join(ROOT, "public", "uploads") }
  );
  assert.equal(bk.code, 0, `100k drill backup failed: ${bk.stderr.slice(-1000)}`);
  const bkEv = lastJson(bk.stdout);
  const backupMs = Date.now() - backupStart;

  const verified = await verifyBackupArchive(bkEv.archive);
  assert.equal(verified.status, "VERIFIED");

  // 2. Prepare brand-new disposable _test DB
  await conn.query(`DROP DATABASE IF EXISTS \`${target.database}\``);
  await conn.query(`CREATE DATABASE \`${target.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.query(`CREATE TABLE \`${target.database}\`.restore_bootstrap (id INT PRIMARY KEY) ENGINE=InnoDB`);
  await conn.query(`INSERT INTO \`${target.database}\`.restore_bootstrap VALUES (1)`);

  // 3. Restore into new DB, new absolute path, and new domain
  const port = await freePort();
  const newBase = `http://127.0.0.1:${port}`;
  const newPublicBase = `${newBase}/uploads`;
  const restoreStart = Date.now();
  const res = await runNode(
    [
      "--max-old-space-size=64", "--expose-gc",
      join(ROOT, "scripts", "restore-backup.mjs"),
      "--archive", bkEv.archive,
      `--confirm-db=${target.database}`,
      "--storage-dest=local",
      "--files-dest", uploadsNew,
      "--old-base-url", "http://127.0.0.1:3100/uploads",
      "--public-base-url", newPublicBase,
      "--on-conflict=skip-identical",
    ],
    { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: uploadsNew, RESTORE_ALLOWED_ROOTS: tempRoot }
  );
  assert.equal(res.code, 0, `100k drill restore failed: ${res.stderr.slice(-1000)}`);
  const resEv = lastJson(res.stdout);
  if (resEv.preRestoreBackup) await rm(resEv.preRestoreBackup, { force: true }).catch(() => {});
  const restoreMs = Date.now() - restoreStart;

  // 4. Compare per-table row counts between store_db_bench and restored DB
  const [tables] = await conn.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [benchDb]);
  let totalMatchedRows = 0;
  for (const { name } of tables) {
    const [[src]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${benchDb}\`.\`${name}\``);
    const [[dst]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${target.database}\`.\`${name}\``);
    assert.equal(Number(dst.n), Number(src.n), `Row count mismatch for table ${name}: ${dst.n} vs ${src.n}`);
    totalMatchedRows += Number(dst.n);
  }

  // Sampled order rows match
  const [srcSample] = await conn.query(`SELECT id, customerName, customerPhone, totalAmount FROM \`${benchDb}\`.\`Order\` ORDER BY id LIMIT 10`);
  const [dstSample] = await conn.query(`SELECT id, customerName, customerPhone, totalAmount FROM \`${target.database}\`.\`Order\` ORDER BY id LIMIT 10`);
  assert.deepEqual(dstSample, srcSample, "Sampled Order rows mismatch");

  // Verify encrypted storageConfig decrypts cleanly and points to new destination
  const [[scRow]] = await conn.query(`SELECT storageConfig FROM \`${target.database}\`.StoreConfig WHERE id='store-config-singleton'`);
  const decStorage = decApp(scRow.storageConfig, process.env.APP_ENCRYPTION_KEY);
  assert.equal(decStorage.publicBaseUrl, newPublicBase);
  // This fixture's configured local storage root is the product subfolder,
  // so a different destination directory resolves to uploads-new/products.
  assert.equal(resolve(decStorage.folderPath), resolve(uploadsNew, "products"));

  // Verify restored checklist generated
  assert.ok(resEv.checklistPath, "Post-restore checklist missing");
  await rm(resEv.checklistPath, { force: true }).catch(() => {});

  // 5. Boot app against restored 100k DB and verify admin login, dashboard, orders list, search
  const adminEmail = `drill-${randomUUID().slice(0, 8)}@example.invalid`;
  const adminPass = randomBytes(12).toString("hex");
  const adminId = `drill_admin_${randomUUID().slice(0, 8)}`;
  await conn.query(`INSERT INTO \`${target.database}\`.User (id, name, email, passwordHash, role, createdAt, updatedAt) VALUES (?, 'Drill Admin', ?, ?, 'ADMIN', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`, [adminId, adminEmail, await bcrypt.hash(adminPass, 6)]);
  await conn.query(`UPDATE \`${target.database}\`.StoreConfig SET isOnboarded=1 WHERE id='store-config-singleton'`);

  const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  appProc = spawn(process.execPath, [tsxCli, "server.js", "--dev"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: uploadsNew, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 60_000;
  let healthy = false;
  while (Date.now() < deadline) {
    try { const r = await fetch(`${newBase}/api/store/status`); if (r.status === 200) { healthy = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  assert.equal(healthy, true, "Drill app did not boot");

  const login = await fetch(`${newBase}/api/auth/sign-in`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: adminEmail, password: adminPass }) });
  assert.equal(login.status, 200, `Drill admin login failed (${login.status})`);
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];

  const dash = await fetch(`${newBase}/api/admin/dashboard?days=7&preset=7days`, { headers: { Cookie: cookie } });
  assert.equal(dash.status, 200, `Drill dashboard returned ${dash.status}`);
  const ordersRes = await fetch(`${newBase}/api/admin/orders?page=1&limit=20`, { headers: { Cookie: cookie } });
  assert.equal(ordersRes.status, 200, `Drill orders list returned ${ordersRes.status}`);
  const ordersJson = await ordersRes.json();
  assert.equal(ordersJson.items?.length, 20);
  const searchRes = await fetch(`${newBase}/api/admin/orders?page=1&limit=20&q=0001`, { headers: { Cookie: cookie } });
  assert.equal(searchRes.status, 200, `Drill order search returned ${searchRes.status}`);

  console.log(JSON.stringify({
    status: "PASS",
    drill: "100k-local-to-local-new-path-and-domain",
    sourceDb: benchDb,
    targetDb: target.database,
    tablesMatched: tables.length,
    totalMatchedRows,
    orders: Number(benchOrders.n),
    archiveBytes: (await stat(bkEv.archive)).size,
    backupMs,
    backupPeakRssMiB: bkEv.peakRssMiB,
    restoreMs,
    restorePeakRssMiB: resEv.peakRssMiB,
    sampledRowsMatched: 10,
    secretsDecrypted: true,
    adminLogin: 200,
    dashboard: 200,
    ordersList: 200,
    orderSearch: 200,
  }, null, 2));
} finally {
  if (appProc && appProc.exitCode === null) appProc.kill("SIGTERM");
  const [dbs] = await conn.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
  for (const r of dbs) if (!schemasBefore.has(r.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(r.name)) await conn.query(`DROP DATABASE IF EXISTS \`${r.name}\``).catch(() => {});
  await conn.query(`DROP DATABASE IF EXISTS \`${target.database}\``).catch(() => {});
  await conn.end();
  await rm(tempRoot, { recursive: true, force: true });
}
