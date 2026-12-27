import "dotenv/config";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { finished } from "node:stream/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import yauzl from "yauzl";
import yazl from "yazl";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import lockModule from "./lib/restore-lock.cjs";

const args = process.argv.slice(2);
const sourceDatabase = args.find(value => value.startsWith("--source="))?.slice("--source=".length) || "store_db_test";
if (sourceDatabase !== "store_db_test") throw new Error("This isolated regression uses only store_db_test as its read-only clone source");
const suffix = `${Date.now()}_${randomBytes(4).toString("hex")}`;
const database = `sqlsafe_${suffix}_test`;
const targetUrl = new URL(process.env.DATABASE_URL || "");
targetUrl.pathname = `/${database}`;
const confirmArgs = [`--confirm-db=${database}`];
const target = requireConfirmedDatabase(targetUrl.toString(), confirmArgs, ["_test"]);
assertDisposableTestDatabase(target.url.toString());

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tempRoot = await mkdtemp(join(tmpdir(), "sql-import-isolated-"));
const backupDir = join(tempRoot, "backups");
const uploadsDir = join(tempRoot, "uploads");
await Promise.all([mkdir(backupDir), mkdir(uploadsDir)]);
const archivePath = join(backupDir, "source.zip");
const restoreScript = join(ROOT, "scripts", "restore-backup.mjs");
const env = { ...process.env, DATABASE_URL: target.url.toString(), BACKUP_DIR: backupDir, UPLOADS_DIR: uploadsDir, RESTORE_ALLOWED_ROOTS: tempRoot };
const q = value => `\`${String(value).replaceAll("`", "``")}\``;
const connections = [];
let cloned = false;
let completed = false;
let schemaNamesBefore = new Set();

async function restoreSchemaNames(connection) {
  const [rows] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME REGEXP '^restore_(stage|old)_[0-9]+_[0-9]+$'");
  return new Set(rows.map(row => row.name));
}

function run(script, childArgs, childEnv = env) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [script, ...childArgs], { cwd: ROOT, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", chunk => stdout += chunk.toString());
    child.stderr.on("data", chunk => stderr += chunk.toString());
    child.once("error", reject);
    child.once("close", (code, signal) => resolveRun({ code, signal, stdout, stderr }));
  });
}

async function snapshot(connection) {
  const [tableRows] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [database]);
  const result = {};
  for (const { name } of tableRows) {
    const [rows] = await connection.query(`SELECT * FROM ${q(database)}.${q(name)}`);
    result[name] = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Buffer.isBuffer(value) ? { hex: value.toString("hex") } : value instanceof Date ? value.toISOString() : value])));
  }
  return result;
}

async function readEntries(path) {
  const zip = await yauzl.openPromise(path, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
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

async function writeCraftedArchive(entries, sql, path, { extraProductRows = 0 } = {}) {
  const changed = new Map(entries);
  let finalSql = sql;
  const manifest = JSON.parse(changed.get("manifest.json").toString("utf8"));
  if (extraProductRows) {
    const productTable = Object.keys(manifest.database.tableCounts).find(name => name.toLowerCase() === "product");
    if (!productTable) throw new Error("Crafted archive lacks the Product table count");
    const marker = Buffer.from(productTable, "utf8").toString("base64url");
    const declaration = new RegExp(`(^-- BACKUP_TABLE_COUNT ${marker} )([0-9]+$)`, "m");
    const match = declaration.exec(finalSql);
    if (!match) throw new Error("Crafted archive lacks the Product SQL count declaration");
    finalSql = finalSql.replace(declaration, `$1${Number(match[2]) + extraProductRows}`);
    manifest.database.tableCounts[productTable].source += extraProductRows;
    manifest.database.tableCounts[productTable].exported += extraProductRows;
    manifest.database.totalRows += extraProductRows;
  }
  const sqlBytes = Buffer.from(finalSql, "utf8");
  manifest.database.sqlBytes = sqlBytes.length;
  changed.set("database/database.sql", sqlBytes);
  changed.set("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  const checksums = { algorithm: "SHA-256", entries: {} };
  for (const [name, bytes] of changed) if (name !== "checksums/sha256.json") checksums.entries[name] = { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  changed.set("checksums/sha256.json", Buffer.from(`${JSON.stringify(checksums, null, 2)}\n`));
  const output = createWriteStream(path, { flags: "wx", mode: 0o600 });
  const done = finished(output);
  const zip = new yazl.ZipFile();
  const streamDone = finished(zip.outputStream);
  zip.outputStream.pipe(output);
  for (const [name, bytes] of changed) zip.addBuffer(bytes, name, { compress: true, compressionLevel: 6, mode: 0o600 });
  zip.end({ forceZip64Format: true });
  await Promise.all([done, streamDone]);
}

try {
  const clone = await run(join(ROOT, "scripts", "clone-test-database.mjs"), [`--source=${sourceDatabase}`, ...confirmArgs]);
  if (clone.code !== 0) throw new Error(`test database clone failed (${clone.code ?? clone.signal}); no migration was run`);
  cloned = true;
  const backup = await run(join(ROOT, "scripts", "test-backup-integration.mjs"), [`--database=${database}`, ...confirmArgs, `--keep-archive=${archivePath}`]);
  if (backup.code !== 0) throw new Error(`test archive creation failed (${backup.code ?? backup.signal})`);
  const entries = await readEntries(archivePath);
  const validSql = entries.get("database/database.sql")?.toString("utf8");
  assert.ok(validSql, "verified archive must contain database SQL");
  const connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database, charset: "utf8mb4" });
  connections.push(connection);
  schemaNamesBefore = await restoreSchemaNames(connection);
  const fixturePaths = ["products/fixture/deep/product.png", "banners/home/desktop/hero.png", "categories/featured/icons/category.svg"];
  const fixturePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64");
  for (const relative of fixturePaths) {
    const path = join(uploadsDir, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, relative.endsWith(".svg") ? Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"/>\n") : fixturePng);
  }
  await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [JSON.stringify({ provider: "local", folderPath: uploadsDir, publicBaseUrl: "https://backup-phase1.invalid/uploads" })]);
  const sourceManifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
  const productTable = Object.keys(sourceManifest.database.tableCounts).find(name => name.toLowerCase() === "product");
  if (!productTable) throw new Error("Verified archive lacks the Product table declaration");
  const productMarker = Buffer.from(productTable, "utf8").toString("base64url");
  const productCount = sourceManifest.database.tableCounts[productTable].exported;
  const productDeclaration = `-- BACKUP_TABLE_COUNT ${productMarker} ${productCount}`;
  const afterProductDeclaration = attack => {
    if (!validSql.includes(productDeclaration)) throw new Error("Verified archive lacks the expected Product count declaration");
    return validSql.replace(productDeclaration, `${productDeclaration}\n${attack.trimEnd()}`);
  };
  const attacks = {
    crossSchemaSelect: {
      sql: afterProductDeclaration(`INSERT INTO ${q(productTable)} (\`id\`) SELECT \`id\` FROM ${q(database)}.${q(productTable)};\n`),
      expected: /Generated INSERT statement has no VALUES clause/i,
      layer: "archive SQL row-count validation",
    },
    qualifiedDestination: {
      sql: afterProductDeclaration(`INSERT INTO ${q(database)}.${q(productTable)} (\`id\`) VALUES ('sqlsafe-attack');\n`),
      expected: /INSERT has no table count declaration/i,
      layer: "archive table-count validation",
    },
    selectWithoutSchema: {
      sql: afterProductDeclaration(`INSERT INTO ${q(productTable)} (\`id\`) SELECT \`id\` FROM ${q(productTable)};\n`),
      expected: /Generated INSERT statement has no VALUES clause/i,
      layer: "archive SQL row-count validation",
    },
    duplicateKeyClause: {
      sql: afterProductDeclaration(`INSERT INTO ${q(productTable)} (\`id\`) VALUES ('sqlsafe-attack') ON DUPLICATE KEY UPDATE \`id\`='sqlsafe-replaced';\n`),
      expected: /Restore SQL statement is not allowed/i,
      layer: "restore SQL import allow-list",
      extraProductRows: 1,
    },
  };
  const results = {};
  for (const [name, attack] of Object.entries(attacks)) {
    const before = await snapshot(connection);
    const craftedPath = join(backupDir, `${name}.zip`);
    await writeCraftedArchive(entries, attack.sql, craftedPath, { extraProductRows: attack.extraProductRows || 0 });
    const restore = await run(restoreScript, ["--archive", craftedPath, ...confirmArgs, "--storage-dest=local", "--files-dest", uploadsDir, "--on-conflict=overwrite"]);
    assert.notEqual(restore.code, 0, `${name}: crafted SQL unexpectedly restored`);
    const report = `${restore.stdout}\n${restore.stderr}`;
    if (!attack.expected.test(report)) throw new Error(`${name}: expected rejection at ${attack.layer}, exit=${restore.code}, signal=${restore.signal}, stdout=${restore.stdout}, stderr=${restore.stderr}`);
    if (JSON.stringify(await snapshot(connection)) !== JSON.stringify(before)) throw new Error(`${name}: target test database snapshot changed`);
    results[name] = { rejected: true, layer: attack.layer, reason: report.match(attack.expected)?.[0] ?? "expected reason", targetSnapshotUnchanged: true, exitCode: restore.code };
  }
  completed = true;
  console.log(JSON.stringify({ status: "PASS", database, sourceDatabase, migrationsRun: false, unrelatedSchemaAccess: false, mysqlUserAccess: false, attacks: results }, null, 2));
} finally {
  for (const connection of connections) await connection.end().catch(() => {});
  if (completed && cloned) {
    const admin = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), charset: "utf8mb4" });
    try {
      const afterRestoreSchemas = await restoreSchemaNames(admin);
      const leftovers = [...afterRestoreSchemas].filter(name => !schemaNamesBefore.has(name));
      if (leftovers.length) throw new Error("Unexpected restore schemas remain; preserving the isolated test database for review");
      if (await readFile(lockModule.lockPath(database), "utf8").then(() => true, () => false)) throw new Error("Refusing cleanup while the isolated test database has a recovery lock");
      await admin.query(`DROP DATABASE IF EXISTS ${q(database)}`);
    } finally { await admin.end(); }
    await rm(tempRoot, { recursive: true, force: true });
  } else {
    console.error(`[test-sql-isolated] preserved test evidence at ${tempRoot}; database=${database}`);
  }
}
