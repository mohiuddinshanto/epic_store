import "dotenv/config";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import mysql from "mysql2/promise";
import { createDecipheriv, createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
if (!/^[A-Za-z0-9_]+$/.test(target.database)) throw new Error("Matrix target database name is invalid");
const migration = args.find(value => value.startsWith("--case="))?.slice("--case=".length);
if (migration !== "M1") throw new Error("Supported restore CLI matrix case is M1");

const tempRoot = await mkdtemp(join(tmpdir(), "phase3-restore-m1-"));
const archivePath = join(tempRoot, "seeded-local.zip");
const filesDest = join(tempRoot, "uploads");
await mkdir(filesDest, { recursive: true });
let app;
let connection;
let restoreEvidence;
let schemasBefore = new Set();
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
try {
  connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4" });
  const [schemasBeforeRows] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
  schemasBefore = new Set(schemasBeforeRows.map(row => row.name));
  const tempEnv = { ...process.env, DATABASE_URL: target.url.toString() };
  const seeded = child(process.execPath, [join(ROOT, "scripts", "test-backup-integration.mjs"), `--database=${target.database}`, `--confirm-db=${target.database}`, `--keep-archive=${archivePath}`], tempEnv);
  const seedExit = await seeded.closed;
  assert.equal(seedExit.code, 0, `seeded backup integration failed: ${seeded.stdout}\n${seeded.stderr}`);
  const seedEvidence = lastJson(seeded.stdout);
  assert.equal(seedEvidence.verifierStatus, "VERIFIED");
  const verified = await verifyBackupArchive(archivePath);
  assert.equal(verified.status, "VERIFIED");
  const expectedCounts = Object.fromEntries(Object.entries(verified.manifest.database.tableCounts).map(([name, value]) => [name, Number(value.exported)]));

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const restoreEnv = { ...tempEnv, UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: tempRoot };
  const restore = child(process.execPath, [join(ROOT, "scripts", "restore-backup.mjs"), "--archive", archivePath, `--confirm-db=${target.database}`, "--storage-dest=local", "--files-dest", filesDest, "--public-base-url", `${baseUrl}/uploads`, "--on-conflict=skip-identical"], restoreEnv);
  const restoreExit = await restore.closed;
  assert.equal(restoreExit.code, 0, `Local to Local restore failed: ${restore.stdout}\n${restore.stderr}`);
  restoreEvidence = lastJson(restore.stdout);
  assert.equal(restoreEvidence.status, "RESTORE_SUCCESS");
  const afterCounts = await counts(target.database);
  assert.deepEqual(afterCounts, expectedCounts, "restored per-table counts must match the same-snapshot archive counts");
  const [settings] = await connection.query("SELECT storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
  const restoredSettings = decryptStorage(settings[0]?.storageConfig);
  assert.equal(resolve(restoredSettings.folderPath), resolve(filesDest));
  assert.equal(restoredSettings.publicBaseUrl, `${baseUrl}/uploads`);
  const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  app = child(process.execPath, [tsxCli, "server.js", "--dev"], { ...restoreEnv, PORT: String(port), HOST: "127.0.0.1" });
  const appStatus = await waitHealthy(app.proc, baseUrl);
  const image = await fetch(`${baseUrl}/uploads/products/fixture/deep/product.png`);
  assert.equal(image.status, 200, "restored image must be served by the booted app");
  const archiveSha256 = createHash("sha256").update(await readFile(archivePath)).digest("hex");
  console.log(JSON.stringify({ status: "PASS", check: "M1", database: target.database, tables: Object.keys(expectedCounts).length, totalRows: Object.values(expectedCounts).reduce((a, b) => a + b, 0), appStatus, imageStatus: image.status, storageDestination: "local", settingsVerified: true, archiveSha256, restorePhaseMs: restoreEvidence.phaseMs, peakRssMiB: restoreEvidence.peakRssMiB }, null, 2));
} finally {
  for (const proc of processes) if (proc.exitCode === null) proc.kill("SIGTERM");
  for (const proc of processes) if (proc.exitCode === null) await new Promise(resolveClose => proc.once("close", resolveClose));
  if (connection) {
    if (restoreEvidence?.preRestoreBackup) await rm(restoreEvidence.preRestoreBackup, { force: true }).catch(() => {});
    const [databases] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    for (const row of databases) if (!schemasBefore.has(row.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(row.name)) await connection.query(`DROP DATABASE IF EXISTS \`${row.name}\``).catch(() => {});
    await connection.end();
  }
  await rm(tempRoot, { recursive: true, force: true });
}
