import "dotenv/config";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import mysql from "mysql2/promise";
import yauzl from "yauzl";
import yazl from "yazl";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const TARGET_DB = target.database;
const UNRELATED_DB = "sqlsec_unrelated_20261223_test";
const ROUTINE_DB = "sqlsec_routine_20261223_test";
const SENTINEL_TABLE = "SentinelData";
const MARKER_USER = "sqlsec_attacker_20261223";

const tempRoot = await mkdtemp(join(tmpdir(), "sqlsec-"));
const sourceUploads = join(tempRoot, "source-uploads");
const restoreUploads = join(tempRoot, "restore-uploads");
const backupsDir = join(tempRoot, "backups");
await Promise.all([sourceUploads, restoreUploads, backupsDir].map(d => mkdir(d, { recursive: true })));
const baseEnv = { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: restoreUploads, RESTORE_ALLOWED_ROOTS: tempRoot, BACKUP_DIR: backupsDir };

let admin;
const connections = [];
const q = (name) => `\`${String(name).replaceAll("`", "``")}\``;

function runNode(script, scriptArgs, env) {
  const result = spawnSync(process.execPath, [join(ROOT, "scripts", script), ...scriptArgs], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 180_000 });
  assert.ok(!result.error, `${script} failed to run: ${result.error?.message}`);
  return result;
}

async function open(db) {
  const c = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), ...(db ? { database: db } : {}), charset: "utf8mb4" });
  connections.push(c);
  return c;
}

async function tableContents(db) {
  const [tables] = await admin.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [db]);
  const out = {};
  for (const { name } of tables) {
    const [rows] = await admin.query(`SELECT * FROM ${q(db)}.${q(name)}`);
    out[name] = rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Buffer.isBuffer(v) ? { hex: v.toString("hex") } : v instanceof Date ? v.toISOString() : v])));
  }
  return out;
}

async function folderHashes(root, prefix = "") {
  const out = {};
  for (const entry of await readdir(root, { withFileTypes: true }).catch(e => e.code === "ENOENT" ? [] : Promise.reject(e))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) Object.assign(out, await folderHashes(path, name));
    else if (entry.isFile()) out[name] = createHash("sha256").update(await readFile(path)).digest("hex");
  }
  return out;
}

async function schemaList() {
  const [rows] = await admin.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema','mysql','performance_schema','sys') ORDER BY SCHEMA_NAME");
  return rows.map(r => r.name);
}
const filterRestoreSchemas = (list) => list.filter(n => !/^restore_(?:stage|old)_/.test(n));

async function userCount() {
  const [rows] = await admin.query("SELECT COUNT(*) AS n FROM mysql.user");
  return Number(rows[0].n);
}

async function routineCount(db) {
  const [rows] = await admin.query("SELECT COUNT(*) AS n FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=?", [db]);
  return Number(rows[0].n);
}
async function readArchiveEntries(archivePath) {
  const zip = await yauzl.openPromise(archivePath, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  const entries = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      entries.set(entry.fileName, Buffer.concat(chunks));
    }
  } finally { zip.close(); }
  return entries;
}

async function writeArchive(entries, finalPath) {
  const output = createWriteStream(finalPath, { flags: "wx", mode: 0o600 });
  const archive = new yazl.ZipFile();
  const done = finished(output);
  const doneStream = finished(archive.outputStream);
  archive.outputStream.pipe(output);
  for (const [name, data] of entries) archive.addBuffer(data, name, { compress: true, compressionLevel: 6, mode: 0o600 });
  archive.end({ forceZip64Format: true });
  await Promise.all([done, doneStream]);
}

async function rebuildArchiveWithSql(validEntries, newSqlText, destPath) {
  const entries = new Map(validEntries);
  const sqlBuffer = Buffer.from(newSqlText, "utf8");
  entries.set("database/database.sql", sqlBuffer);
  const manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
  manifest.database.sqlBytes = sqlBuffer.length;
  entries.set("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));
  const checksums = { algorithm: "SHA-256", entries: {} };
  for (const [name, data] of entries) {
    if (name === "checksums/sha256.json") continue;
    checksums.entries[name] = { sha256: createHash("sha256").update(data).digest("hex"), size: data.length };
  }
  entries.set("checksums/sha256.json", Buffer.from(`${JSON.stringify(checksums, null, 2)}\n`, "utf8"));
  await writeArchive(entries, destPath);
}

function trapSql(attack) {
  const U = q(UNRELATED_DB), S = q(SENTINEL_TABLE), R = q(ROUTINE_DB);
  const statements = {
    "drop-database": `DROP DATABASE ${U};`,
    "create-user": `CREATE USER '${MARKER_USER}'@'%' IDENTIFIED BY 'attackerpw';`,
    "set-global": `SET GLOBAL general_log = 'ON';`,
    "cross-db-insert": `INSERT INTO ${U}.${S} (id, label, amount) VALUES ('xdb', 'xdb', 999);`,
    "cross-db-update": `UPDATE ${U}.${S} SET amount = -999 WHERE id = 'sentinel-1';`,
    "cross-db-delete": `DELETE FROM ${U}.${S} WHERE id = 'sentinel-1';`,
    "truncate-unrelated": `TRUNCATE TABLE ${U}.${S};`,
    "stored-procedure-call": `CALL ${R}.sqlsec_pwn();`,
    "grant": `GRANT ALL PRIVILEGES ON *.* TO '${MARKER_USER}'@'%';`,
    "alter-unrelated": `ALTER TABLE ${U}.${S} ADD COLUMN pwn TEXT;`,
    "use-unrelated": `USE ${U};`,
  };
  return statements[attack];
}

async function assertUnrelatedIntact(label, before) {
  assert.deepEqual(await tableContents(UNRELATED_DB), before.unrelated, `${label}: unrelated database contents changed`);
  assert.deepEqual(await tableContents(ROUTINE_DB), before.routine, `${label}: routine database contents changed`);
  const schemasAfter = await schemaList();
  assert.deepEqual(filterRestoreSchemas(schemasAfter), filterRestoreSchemas(before.schemas), `${label}: schema list changed`);
  assert.equal(await userCount(), before.users, `${label}: mysql.user count changed`);
  assert.equal(await routineCount(ROUTINE_DB), 1, `${label}: routine count changed`);
}

const results = {};
let snapshots = null;
try {
  admin = await open(null);
  for (const db of [TARGET_DB, UNRELATED_DB, ROUTINE_DB]) {
    await admin.query(`DROP DATABASE IF EXISTS ${q(db)}`);
    await admin.query(`CREATE DATABASE ${q(db)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  }
  await admin.query(`CREATE TABLE ${q(UNRELATED_DB)}.${q(SENTINEL_TABLE)} (id VARCHAR(191) NOT NULL PRIMARY KEY, label VARCHAR(191) NOT NULL, amount INT NOT NULL, payload TEXT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await admin.query(`INSERT INTO ${q(UNRELATED_DB)}.${q(SENTINEL_TABLE)} VALUES ('sentinel-1', 'keep-me-1', 111, 'alpha'), ('sentinel-2', 'keep-me-2', 222, 'বাংলা')`);
  await admin.query(`CREATE TABLE ${q(UNRELATED_DB)}.\`Product\` (id VARCHAR(191) NOT NULL PRIMARY KEY, name VARCHAR(191) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await admin.query(`INSERT INTO ${q(UNRELATED_DB)}.\`Product\` VALUES ('prod-keep', 'unrelated product')`);
  await admin.query(`CREATE PROCEDURE ${q(ROUTINE_DB)}.sqlsec_pwn() SQL SECURITY DEFINER BEGIN INSERT INTO ${q(UNRELATED_DB)}.${q(SENTINEL_TABLE)} (id, label, amount) VALUES ('pwned', 'pwned', -1); END`);

  const migrate = runNode("migrate-deploy.mjs", [`--confirm-db=${TARGET_DB}`], baseEnv);
  assert.equal(migrate.status, 0, `migration failed: ${(migrate.stderr || "").slice(-2000)}`);

  const target = await open(TARGET_DB);
  const [storeRows] = await target.query("SELECT id, storageConfig FROM StoreConfig WHERE id='store-config-singleton'");
  const keyText = process.env.APP_ENCRYPTION_KEY;
  assert.ok(keyText && keyText.length >= 32, "APP_ENCRYPTION_KEY is required for the storage fixture");
  const appKey = Buffer.from(keyText.slice(0, 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", appKey, iv);
  const secretBody = Buffer.concat([cipher.update(JSON.stringify({ provider: "local", folderPath: sourceUploads, publicBaseUrl: "https://sqlsec.invalid/uploads" }), "utf8"), cipher.final()]);
  const encrypted = `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${secretBody.toString("base64")}`;
  await target.query("UPDATE StoreConfig SET storageConfig=? WHERE id='store-config-singleton'", [JSON.stringify({ encrypted })]);
  if (!storeRows.length) await target.query("INSERT INTO StoreConfig (id, storeName, storageConfig, updatedAt) VALUES ('store-config-singleton', 'SQL Sec Store', ?, CURRENT_TIMESTAMP(3))", [JSON.stringify({ encrypted })]);

  await target.query(`INSERT INTO User (id, name, email, passwordHash, role, createdAt, updatedAt) VALUES ('sqlsec-user', 'SQL Sec User', 'sqlsec@example.invalid', 'fixture-hash', 'CUSTOMER', '2020-01-02 03:04:05.000', '2020-01-02 03:04:05.000')`);
  await target.query(`INSERT INTO Category (id, name, slug, createdAt) VALUES ('sqlsec-cat', 'SQL Sec Category', 'sqlsec-cat', '2020-01-03 04:05:06.000')`);
  await target.query(`INSERT INTO Product (id, categoryId, name, slug, description, price, stock, images, productType, createdAt, updatedAt) VALUES ('sqlsec-prod', 'sqlsec-cat', 'SQL Sec Product', 'sqlsec-prod', 'desc', 42.50, 3, '[]', 'SIMPLE', '2020-01-04 05:06:07.000', '2020-01-04 05:06:07.000')`);
  const imgPath = join(sourceUploads, "products", "fixture.png");
  await mkdir(dirname(imgPath), { recursive: true });
  await writeFile(imgPath, Buffer.from("sqlsec-fixture-image-bytes", "utf8"), { mode: 0o600 });

  const create = runNode("create-backup.mjs", [`--confirm-db=${TARGET_DB}`, "--out", backupsDir, `--database=${TARGET_DB}`], { ...baseEnv, UPLOADS_DIR: sourceUploads });
  assert.equal(create.status, 0, `valid backup creation failed: ${(create.stderr || "").slice(-2000)}`);
  const positions = [...create.stdout.matchAll(/\n\{/g)];
  const createJson = JSON.parse(create.stdout.slice(positions.at(-1).index + 1));
  const sourceArchive = createJson.archive;
  assert.ok(sourceArchive, "create-backup did not report an archive path");

  snapshots = { unrelated: await tableContents(UNRELATED_DB), routine: await tableContents(ROUTINE_DB), schemas: await schemaList(), users: await userCount() };
  const validEntries = await readArchiveEntries(sourceArchive);
  const validSql = validEntries.get("database/database.sql").toString("utf8");
  for (const t of ["User", "Category", "Product"]) {
    const [[r]] = await target.query(`SELECT COUNT(*) AS n FROM ${q(t)} WHERE id LIKE 'sqlsec-%'`);
    assert.equal(Number(r.n), 1, `seed fixture missing in ${t}`);
  }
  const attacks = ["drop-database", "create-user", "set-global", "cross-db-insert", "cross-db-update", "cross-db-delete", "truncate-unrelated", "stored-procedure-call", "grant", "alter-unrelated", "use-unrelated"];
  const { isAllowedRestoreStatement } = await import("./lib/restore-sql-import.mjs");
  for (const attack of attacks) {
    const crafted = join(tempRoot, `crafted-${attack}.zip`);
    await rebuildArchiveWithSql(validEntries, `${trapSql(attack)}\n${validSql}`, crafted);
    const restore = runNode("restore-backup.mjs", ["--archive", crafted, `--confirm-db=${TARGET_DB}`, "--storage-dest=local", "--files-dest", restoreUploads, "--on-conflict=overwrite"], baseEnv);
    const output = `${restore.stdout || ""}\n${restore.stderr || ""}`;
    assert.notEqual(restore.status, 0, `${attack}: malicious restore unexpectedly succeeded`);
    assert.equal(isAllowedRestoreStatement(trapSql(attack), "restore_stage_test", TARGET_DB), false, `${attack}: allow-list must reject the statement`);
    const rejectedByGuard = output.includes("Restore SQL statement is not allowed");
    const rejectedByVerifier = output.includes("SHA-256 or size mismatch") || output.includes("has no table count declaration") || output.includes("does not match manifest");
    assert.ok(rejectedByGuard || rejectedByVerifier, `${attack}: restore did not fail at the importer guard or archive verifier. Output: ${output.slice(-1200)}`);
    await assertUnrelatedIntact(attack, snapshots);
    results[attack] = { rejectedByImporterGuard: rejectedByGuard, rejectedByArchiveVerifier: !rejectedByGuard && rejectedByVerifier, unrelatedUnchanged: true, schemasUnchanged: true, usersUnchanged: true, restoreExitCode: restore.status };
  }

  const validRestore = runNode("restore-backup.mjs", ["--archive", sourceArchive, `--confirm-db=${TARGET_DB}`, "--storage-dest=local", "--files-dest", restoreUploads, "--on-conflict=overwrite"], baseEnv);
  assert.equal(validRestore.status, 0, `valid restore failed: ${(validRestore.stderr || "").slice(-2000)}`);
  const vPos = [...validRestore.stdout.matchAll(/\n\{/g)];
  const validJson = JSON.parse(validRestore.stdout.slice(vPos.at(-1).index + 1));
  assert.equal(validJson.status, "RESTORE_SUCCESS", `valid restore did not report RESTORE_SUCCESS: ${validRestore.stdout?.slice(-1000)}`);

  const [[userRow]] = await admin.query(`SELECT id, name, email FROM ${q(TARGET_DB)}.\`User\` WHERE id='sqlsec-user'`);
  assert.deepEqual({ id: userRow.id, name: userRow.name, email: userRow.email }, { id: "sqlsec-user", name: "SQL Sec User", email: "sqlsec@example.invalid" });
  const [[catRow]] = await admin.query(`SELECT id, name, slug FROM ${q(TARGET_DB)}.\`Category\` WHERE id='sqlsec-cat'`);
  assert.equal(catRow.name, "SQL Sec Category");
  const [[prodRow]] = await admin.query(`SELECT id, name, slug, price, stock FROM ${q(TARGET_DB)}.\`Product\` WHERE id='sqlsec-prod'`);
  assert.deepEqual({ id: prodRow.id, name: prodRow.name, slug: prodRow.slug, price: Number(prodRow.price), stock: prodRow.stock }, { id: "sqlsec-prod", name: "SQL Sec Product", slug: "sqlsec-prod", price: 42.5, stock: 3 });
  assert.equal((await folderHashes(restoreUploads))["products/fixture.png"], createHash("sha256").update("sqlsec-fixture-image-bytes").digest("hex"), "valid restore: promoted file hash mismatch");
  await assertUnrelatedIntact("valid-restore", snapshots);
  results.validRestore = { status: validJson.status, rowsCompared: true, filesCompared: true, unrelatedUnchanged: true };

  console.log(JSON.stringify({ status: "PASS", targetDatabase: TARGET_DB, unrelatedDatabase: UNRELATED_DB, routineDatabase: ROUTINE_DB, results }, null, 2));
} finally {
  for (const c of connections) { try { await c.end(); } catch {} }
  try {
    const cleanup = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), charset: "utf8mb4" });
    for (const db of [TARGET_DB, UNRELATED_DB, ROUTINE_DB]) await cleanup.query(`DROP DATABASE IF EXISTS ${q(db)}`);
    const [leftovers] = await cleanup.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'restore\\_stage\\_%' OR SCHEMA_NAME LIKE 'restore\\_old\\_%' OR SCHEMA_NAME LIKE 'sqlsec\\_%'");
    for (const row of leftovers) await cleanup.query(`DROP DATABASE IF EXISTS ${q(row.name)}`);
    await cleanup.end();
  } catch {}
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

