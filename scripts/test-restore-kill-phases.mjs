import "dotenv/config";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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

const tempRoot = await mkdtemp(join(tmpdir(), "kill-phases-"));
const filesDest = join(tempRoot, "uploads");
const archivePath = join(tempRoot, "source.zip");
await mkdir(filesDest, { recursive: true });

let connection;
let originalStorageConfig;
let originalStorageUpdatedAt;
let schemasBefore = new Set();
const activeProcs = new Set();
let allPhasesRecoveredAndVerified = false;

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

async function tableContents(db) {
  const [tables] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [db]);
  const out = {};
  for (const { name } of tables) {
    const [rows] = await connection.query(`SELECT * FROM \`${db}\`.\`${String(name).replaceAll("`", "``")}\``);
    out[name] = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Buffer.isBuffer(value) ? { type: "Buffer", hex: value.toString("hex") } : value instanceof Date ? value.toISOString() : value])));
  }
  return out;
}

async function folderSnapshot(root, prefix = "") {
  const output = {};
  for (const entry of await readdir(root, { withFileTypes: true }).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) Object.assign(output, await folderSnapshot(path, name));
    else if (entry.isFile()) output[name] = createHash("sha256").update(await readFile(path)).digest("hex");
  }
  return output;
}

async function waitForPhase(phase, timeoutMs, cutoverState, filesState, childJob) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (childJob && (childJob.proc.exitCode !== null || childJob.proc.signalCode !== null)) {
      const result = await childJob.closed;
      throw new Error(`Restore exited before phase ${phase}: code=${result.code} signal=${result.signal}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    }
    try {
      const rec = JSON.parse(await readFile(lockModule.lockPath(target.database), "utf8"));
      if ((!phase || rec.phase === phase) && (!cutoverState || rec.databaseCutoverState === cutoverState) && (!filesState || rec.filesCutoverState === filesState)) return rec;
    } catch {}
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for phase ${phase}/${cutoverState || "*"}/${filesState || "*"}`);
}

const phases = [
  { name: "import", flags: ["--hold-during-import-ms=20000"], phase: "IMPORT_DATABASE", state: "NOT_STARTED" },
  { name: "old-preserved", flags: ["--hold-after-old-rename-ms=20000"], phase: "DATABASE_CUTOVER", state: "OLD_DATABASE_PRESERVED" },
  { name: "swapped", flags: ["--hold-after-swap-ms=20000"], phase: "DATABASE_CUTOVER", state: "DATABASE_SWAPPED" },
  { name: "files-promoted", flags: ["--hold-after-file-promotion-ms=20000"], phase: "FILE_CUTOVER", filesState: "FILES_PROMOTED" },
];

const results = {};
try {
  connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4" });
  const [sRows] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
  schemasBefore = new Set(sRows.map(r => r.name));
  const baseEnv = { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: tempRoot };

  const seeded = await spawnNode([join(ROOT, "scripts", "test-backup-integration.mjs"), `--database=${target.database}`, `--confirm-db=${target.database}`, `--keep-archive=${archivePath}`], baseEnv).closed;
  assert.equal(seeded.code, 0, `seed backup failed: ${seeded.stderr}`);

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
  const [[previousStorage]] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  assert.ok(previousStorage, "temporary local storage fixture requires the seeded StoreConfig row");
  originalStorageConfig = previousStorage.storageConfig;
  originalStorageUpdatedAt = previousStorage.updatedAt;
  const keyText = process.env.APP_ENCRYPTION_KEY;
  assert.ok(keyText && keyText.length >= 32, "APP_ENCRYPTION_KEY is required for the temporary local storage fixture");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify({ provider: "local", folderPath: filesDest, publicBaseUrl: "https://backup-phase1.invalid/uploads" }), "utf8"), cipher.final()]);
  const storageConfig = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${payload.toString("base64")}` });
  await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [storageConfig]);

  const contentsBefore = await tableContents(target.database);
  const filesBefore = await folderSnapshot(filesDest);
  const activeTables = Object.keys(contentsBefore).filter(k => contentsBefore[k].length > 0);
  assert.ok(activeTables.length > 0, "fixture must seed non-empty data");

  const restoreArgs = [join(ROOT, "scripts", "restore-backup.mjs"), "--archive", archivePath, `--confirm-db=${target.database}`, "--storage-dest=local", "--files-dest", filesDest, "--on-conflict=overwrite"];

  for (const scenario of phases) {
    const killed = spawnNode([...restoreArgs, ...scenario.flags], baseEnv);
    await waitForPhase(scenario.phase, 120_000, scenario.state, scenario.filesState, killed);
    const exited = killed.closed;
    killed.proc.kill("SIGKILL");
    await exited;
    const recovered = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 });
    assert.equal(recovered.status, "RECOVERED", `${scenario.name}: stale recovery failed: ${JSON.stringify(recovered)}`);
    const afterContents = await tableContents(target.database);
    assert.deepEqual(Object.keys(afterContents).sort(), Object.keys(contentsBefore).sort(), `${scenario.name}: table count mismatch after kill + recover`);
    let rowsMatch = true;
    for (const table of Object.keys(contentsBefore)) {
      const beforeRows = contentsBefore[table].map(r => JSON.stringify(r));
      const afterRows = afterContents[table].map(r => JSON.stringify(r));
      rowsMatch = rowsMatch && beforeRows.length === afterRows.length && beforeRows.every((b, i) => b === afterRows[i]);
    }
    assert.ok(rowsMatch, `${scenario.name}: row contents not restored after kill`);
    const afterFiles = await folderSnapshot(filesDest);
    assert.deepEqual(Object.keys(afterFiles).sort(), Object.keys(filesBefore).sort(), `${scenario.name}: file count mismatch after kill + recover`);
    results[scenario.name] = { killedAt: scenario.state || scenario.filesState, recovered: recovered.status, rowsRestored: true, filesRestored: true };
  }

  console.log(JSON.stringify({ status: "PASS", database: target.database, results }, null, 2));
  allPhasesRecoveredAndVerified = true;
} finally {
  for (const proc of activeProcs) if (proc.exitCode === null) proc.kill("SIGKILL");
  if (connection) {
    const [dbs] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    if (allPhasesRecoveredAndVerified) {
      for (const r of dbs) if (!schemasBefore.has(r.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(r.name)) await connection.query(`DROP DATABASE IF EXISTS \`${r.name}\``).catch(() => {});
    }
    if (originalStorageConfig !== undefined) {
      const locked = await stat(lockModule.lockPath(target.database)).then(() => true, () => false);
      if (!locked) await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [originalStorageConfig, originalStorageUpdatedAt]).catch(() => {});
    }
    await connection.end();
  }
  if (allPhasesRecoveredAndVerified) await rm(tempRoot, { recursive: true, force: true });
  else console.error(`[test-recovery-evidence] preserved temporary evidence at ${tempRoot}`);
}

