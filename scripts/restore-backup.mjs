import "dotenv/config";
import mysql from "mysql2/promise";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import lockModule from "./lib/restore-lock.cjs";
import yauzl from "yauzl";

const args = process.argv.slice(2);
function option(name) { const i = args.indexOf(name); if (i >= 0) return args[i + 1]; return args.find(x => x.startsWith(`${name}=`))?.slice(name.length + 1); }
function has(name) { return args.includes(name); }
function safeId(s) { if (!/^[A-Za-z0-9_]+$/.test(s) || s.length > 64) throw new Error("Unsafe database identifier"); return `\`${s}\``; }
const archiveArg = option("--archive") || args.find(value => !value.startsWith("--"));
if (!archiveArg) throw new Error("Usage: node scripts/restore-backup.mjs --archive <zip> --confirm-db=<database> [--files-dest <absolute-path>] [--dry-run]");
const archivePath = resolve(archiveArg);
const parsed = new URL(process.env.DATABASE_URL ?? "");
const { url, database: targetDb, host } = requireConfirmedDatabase(parsed.toString(), args);
const restoreStarted = process.hrtime.bigint();
let peakRssBytes = process.memoryUsage().rss;
const baseRssBytes = peakRssBytes;
const phaseMs = {};
const memoryTimer = setInterval(() => { peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss); }, 100);
memoryTimer.unref();
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const filesDestArg = option("--files-dest");
const filesDest = resolve(filesDestArg || process.env.UPLOADS_DIR || join(ROOT, "public", "uploads"));
const allowedRoots = [resolve(process.env.UPLOADS_DIR || join(ROOT, "public", "uploads")), ...(process.env.RESTORE_ALLOWED_ROOTS || "").split(";").filter(Boolean).map(value => resolve(value))];
if (filesDestArg && !filesDestArg.match(/^[A-Za-z]:[\\/]|^\\\\|^\//)) throw new Error("--files-dest must be an absolute path");
if (!allowedRoots.some(root => filesDest === root || filesDest.startsWith(`${root}${sep}`))) throw new Error("File destination is not under an allow-listed restore root (UPLOADS_DIR or RESTORE_ALLOWED_ROOTS)");
async function realPathForNewTarget(path) {
  const suffix = [];
  let current = path;
  while (true) {
    try { return resolve(await realpath(current), ...suffix.reverse()); }
    catch (error) { if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; }
    const parent = dirname(current);
    if (parent === current) throw new Error("Could not resolve an allowed filesystem path");
    suffix.push(basename(current)); current = parent;
  }
}
const physicalTarget = await realPathForNewTarget(filesDest);
const physicalRoots = await Promise.all(allowedRoots.map(root => realPathForNewTarget(root)));
if (!physicalRoots.some(root => physicalTarget === root || physicalTarget.startsWith(`${root}${sep}`))) throw new Error("File destination resolves through a symlink outside its allow-listed root");
const verification = await verifyBackupArchive(archivePath);
if (verification.status !== "VERIFIED") throw new Error("Archive verification did not succeed");
if (verification.storageManifest.remote?.included) throw new Error("This restore CLI cannot yet migrate archived S3 objects to a destination provider; refusing to restore database settings without restoring their media");
const prismaSchemaText = await readFile(join(ROOT, "prisma", "schema.prisma"), "utf8");
const requiredTables = [...prismaSchemaText.matchAll(/^model\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)^\}/gm)].map(match => {
  const mapped = /@@map\("([^"]+)"\)/.exec(match[2]);
  return (mapped?.[1] || match[1]).toLowerCase();
});
const archivedTableNames = new Set(Object.keys(verification.manifest.database.tableCounts).map(name => name.toLowerCase()));
const missingSchemaTables = requiredTables.filter(name => !archivedTableNames.has(name));
if (missingSchemaTables.length) throw new Error(`Archive schema is missing tables required by this application: ${missingSchemaTables.join(", ")}`);
const nonModelTables = [...archivedTableNames].filter(name => name !== "_prisma_migrations" && !requiredTables.includes(name));
const schemaWarnings = nonModelTables.length ? [`Archive has tables not declared by the current Prisma schema: ${nonModelTables.join(", ")}`] : [];
const canonicalRootIds = [...new Set((verification.storageManifest.localRoots || []).map(root => root.id))];
if (canonicalRootIds.length > 1) throw new Error("This CLI requires one canonical local storage root; configure a single root or map roots in a future restore release");
const versionConnection = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: targetDb, charset: "utf8mb4", timezone: "Z" });
let targetEngineVersion;
try { const [[version]] = await versionConnection.query("SELECT VERSION() AS version"); targetEngineVersion = String(version.version); }
finally { await versionConnection.end(); }
const sourceMaria = /mariadb/i.test(verification.engineVersion);
const targetMaria = /mariadb/i.test(targetEngineVersion);
const compatibilityWarnings = sourceMaria !== targetMaria ? ["Source and target use different MySQL-family engines; cross-engine restore compatibility has not been verified."] : [];
if (has("--dry-run")) {
  console.log(JSON.stringify({ status: "DRY_RUN_VALID", host, database: targetDb, sourceDatabase: verification.database, sourceEngineVersion: verification.engineVersion, targetEngineVersion, compatibilityWarnings, schemaWarnings, tableCount: verification.tableCount, totalRows: verification.totalRows, files: verification.fileCount, fileBytes: verification.fileBytes, filesDestination: filesDest, note: "No lock, backup, database, or filesystem changes were made." }, null, 2));
  process.exit(0);
}
const target = { host, database: targetDb };
if (option("--fail-at") && (!targetDb.endsWith("_test") || !["during-db-import", "during-file-copy", "after-file-copy", "after-swap", "after-file-promotion"].includes(option("--fail-at")))) throw new Error("Failure injection is restricted to named phases on a _test database");
for (const optionName of ["--hold-lock-ms", "--hold-after-swap-ms", "--hold-during-import-ms", "--hold-after-old-rename-ms"]) {
  const ms = Number(option(optionName) || 0);
  if (ms && (!targetDb.endsWith("_test") || ms > 30_000)) throw new Error(`${optionName} is restricted to _test databases and at most 30000 ms`);
}
const runId = `${Date.now()}_${process.pid}`;
const stageDb = `restore_stage_${runId}`.slice(0, 64);
const oldDb = `restore_old_${runId}`.slice(0, 64);
const stageFiles = `${filesDest}.restore-stage-${runId}`;
const oldFiles = `${filesDest}.restore-old-${runId}`;
const lockPath = lockModule.lockPath(targetDb);
await mkdir(lockModule.root, { recursive: true, mode: 0o700 });
const staleRecovery = await lockModule.recoverStaleRestoreLock(parsed.toString());
if (["RECOVERY_REQUIRED", "LOCK_UNREADABLE"].includes(staleRecovery.status)) throw new Error("Stale restore state needs manual recovery; database and file data were not changed");
if (staleRecovery.status === "ACTIVE") throw new Error(`A restore is already running for ${targetDb}`);
const lockToken = lockModule.token();
let lockHandle;
let lockCreated = false;
try {
  lockHandle = await open(lockPath, "wx", 0o600);
  lockCreated = true;
  const initial = Buffer.from(JSON.stringify({ token: lockToken, phase: "LOCKED", databaseCutoverState: "NOT_STARTED", filesCutoverState: "NOT_STARTED", pid: process.pid, heartbeatAt: new Date().toISOString(), startedAt: new Date().toISOString(), database: targetDb, stageDb, oldDb, stageFiles, oldFiles, filesDest }), "utf8");
  await lockHandle.write(initial, 0, initial.length, 0); await lockHandle.sync();
} catch (error) { if (lockHandle) await lockHandle.close().catch(() => {}); if (lockCreated) await rm(lockPath, { force: true }).catch(() => {}); throw new Error(`A restore lock exists for ${targetDb}; inspect ${lockPath} and recover stale state before retrying (${error.code || "lock error"})`); }
let lockOwned = true;
let connection;
let switched = false;
let promotedFiles = false;
let oldFilesMoved = false;
let stageCreated = false;
let oldCreated = false;
let sourceArchiveName;
let lockPhase = "LOCKED";
let databaseCutoverState = "NOT_STARTED";
let filesCutoverState = "NOT_STARTED";
let lockWriteQueue = Promise.resolve();
const updateLock = (phase, extra = {}) => {
  lockPhase = phase;
  lockWriteQueue = lockWriteQueue.then(async () => {
    const record = { token: lockToken, phase, databaseCutoverState, filesCutoverState, pid: process.pid, heartbeatAt: new Date().toISOString(), host, database: targetDb, stageDb, oldDb, stageFiles, oldFiles, filesDest, ...extra };
    const content = Buffer.from(JSON.stringify(record), "utf8");
    await lockHandle.write(content, 0, content.length, 0);
    await lockHandle.truncate(content.length);
    await lockHandle.sync();
  });
  return lockWriteQueue;
};
let heartbeatTimer;
const mysqlOptions = { host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), charset: "utf8mb4", timezone: "Z", multipleStatements: false };
const sqlIdent = safeId;
const runSql = async statement => { const trimmed = statement.trim(); if (!trimmed) return; if (/^(CREATE\s+DATABASE|USE\s+)/i.test(trimmed)) return; if (/^SET\s+(?:NAMES|FOREIGN_KEY_CHECKS)/i.test(trimmed)) return connection.query(trimmed); await connection.query(trimmed); };
let restoreStatementCount = 0;
let importHoldDone = false;
async function importSql(zip, entry) {
  const stream = await zip.openReadStreamPromise(entry);
  let statement = "", quote = null, escape = false, block = false, lineComment = false, pendingDash = false;
  let previous = "";
  const processCharacter = async (c, n = "") => {
    if (lineComment) { if (c === "\n") { lineComment = false; statement += "\n"; } return; }
    if (block) { if (previous === "*" && c === "/") { block = false; previous = ""; } else previous = c; return; }
    if (quote) {
      statement += c;
      if (escape) escape = false;
      else if (c === "\\") escape = true;
      else if (c === quote) { if (n === quote) { statement += n; return 1; } quote = null; }
      return;
    }
    if (pendingDash) {
      pendingDash = false;
      if (c === "-" && (n === "" || /\s/.test(n))) { lineComment = true; return; }
      statement += "-";
    }
    if (c === "-") { pendingDash = true; return; }
    if (c === "#") { lineComment = true; return; }
    if (previous === "/" && c === "*") { statement = statement.slice(0, -1); block = true; previous = ""; return; }
    previous = c === "/" ? "/" : "";
    if (c === "'" || c === '"' || c === "`") { quote = c; statement += c; return; }
    if (c === ";") {
      await runSql(statement);
      if (statement.trim()) restoreStatementCount += 1;
      if (!importHoldDone && restoreStatementCount >= 8 && Number(option("--hold-during-import-ms") || 0) > 0) { importHoldDone = true; await new Promise(resolvePromise => setTimeout(resolvePromise, Number(option("--hold-during-import-ms")))); }
      if (restoreStatementCount && restoreStatementCount % 64 === 0 && typeof global.gc === "function") global.gc();
      if (has("--fail-at=during-db-import") && statement.trim()) throw new Error("Injected failure during database import");
      statement = ""; return;
    }
    statement += c;
    if (statement.length > 64 * 1024 * 1024) throw new Error("SQL statement exceeds 64 MiB safety limit");
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = Buffer.alloc(0);
  for await (const raw of stream) {
    pending = pending.length ? Buffer.concat([pending, raw]) : raw;
    let limit = pending.length;
    if ((pending[limit - 1] & 0xc0) === 0xc0) { while (limit > 0 && (pending[limit - 1] & 0xc0) === 0x80) limit--; if (limit > 0) limit--; }
    else if ((pending[limit - 1] & 0x80) !== 0) limit--;
    if (limit === 0) continue;
    const text = decoder.decode(pending.subarray(0, limit), { stream: true });
    pending = pending.subarray(limit);
    for (let i = 0; i < text.length; i++) {
      const skipped = await processCharacter(text[i], text[i + 1] || "");
      if (skipped === 1) i++;
    }
  }
  const tail = decoder.decode(pending);
  for (let i = 0; i < tail.length; i++) { const skipped = await processCharacter(tail[i], tail[i + 1] || ""); if (skipped === 1) i++; }
  if (pendingDash) statement += "-";
  await runSql(statement);
}
async function extractFiles(zip, storageManifest) {
  await mkdir(stageFiles, { recursive: true, mode: 0o700 });
  const rootIds = new Set((storageManifest.localRoots || []).map(root => root.id));
  let extractedCount = 0;
  const entries = await new Promise((resolvePromise, reject) => { const list = []; zip.on("entry", e => { list.push(e); zip.readEntry(); }); zip.on("end", () => resolvePromise(list)); zip.on("error", reject); zip.readEntry(); });
  for (const entry of entries) {
    if (!entry.fileName.startsWith("storage/local/")) continue;
    const parts = entry.fileName.slice("storage/local/".length).split("/");
    const relative = rootIds.has(parts[0]) ? parts.slice(1).join("/") : "";
    if (!relative || relative.split("/").some(p => !p || p === "." || p === "..") || relative.includes("\\")) throw new Error(`Unsafe storage path ${entry.fileName}`);
    const out = resolve(stageFiles, relative);
    if (!out.startsWith(`${stageFiles}${sep}`)) throw new Error(`Storage path escaped staging directory`);
    await mkdir(dirname(out), { recursive: true, mode: 0o700 });
    const input = await zip.openReadStreamPromise(entry);
    const handle = await open(out, "wx", 0o600);
    const hash = createHash("sha256"); let size = 0;
    try {
      for await (const chunk of input) {
        hash.update(chunk); size += chunk.length;
        let offset = 0;
        while (offset < chunk.length) {
          const result = await handle.write(chunk, offset, chunk.length - offset);
          if (!result.bytesWritten) throw new Error(`Unable to write extracted file ${entry.fileName}`);
          offset += result.bytesWritten;
        }
      }
    } finally { await handle.close(); }
    const declared = verification.checksumEntries?.[entry.fileName];
    if (!declared || declared.size !== size || declared.sha256 !== hash.digest("hex")) throw new Error(`Extracted file checksum mismatch: ${entry.fileName}`);
    extractedCount += 1;
    if (has("--fail-at=during-file-copy") && extractedCount === 1) throw new Error("Injected failure during file copy");
  }
}
async function remapLocalStorageConfig() {
  const tables = await listTables(stageDb);
  const table = tables.find(t => t.toLowerCase() === "storeconfig");
  if (!table || !filesDestArg) return;
  const [columns] = await connection.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?", [stageDb, table]);
  const configColumn = columns.find(c => c.COLUMN_NAME.toLowerCase() === "storageconfig")?.COLUMN_NAME;
  if (!configColumn) return;
  const [rows] = await connection.query(`SELECT ${sqlIdent(configColumn)} AS value FROM ${sqlIdent(stageDb)}.${sqlIdent(table)} LIMIT 1`);
  if (!rows.length || rows[0].value == null) return;
  let wrapper = rows[0].value;
  if (typeof wrapper === "string") { try { wrapper = JSON.parse(wrapper); } catch { return; } }
  if (!wrapper?.encrypted) return;
  const secret = process.env.APP_ENCRYPTION_KEY;
  if (!secret || secret.length < 32) throw new Error("APP_ENCRYPTION_KEY is required to map local storage to --files-dest");
  const key = Buffer.from(secret.slice(0, 32));
  const [ivText, tagText, dataText] = String(wrapper.encrypted).split(".");
  if (!dataText) throw new Error("Stored local storage settings have an unsupported encrypted format");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivText, "base64")); decipher.setAuthTag(Buffer.from(tagText, "base64"));
  const config = JSON.parse(Buffer.concat([decipher.update(Buffer.from(dataText, "base64")), decipher.final()]).toString("utf8"));
  if (config.provider === "local") {
    config.folderPath = filesDest;
    const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(config), "utf8"), cipher.final()]);
    const encrypted = `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${ciphertext.toString("base64")}`;
    wrapper.encrypted = encrypted;
    await connection.query(`UPDATE ${sqlIdent(stageDb)}.${sqlIdent(table)} SET ${sqlIdent(configColumn)}=?`, [JSON.stringify(wrapper)]);
  }
}
async function listTables(db) { const [rows] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [db]); return rows.map(x => x.name); }
async function renameTables(from, to, tables) { if (!tables.length) return; const clauses = tables.map(t => `${sqlIdent(from)}.${sqlIdent(t)} TO ${sqlIdent(to)}.${sqlIdent(t)}`).join(", "); await connection.query(`RENAME TABLE ${clauses}`); }
async function rollbackDb() {
  const targetTables = await listTables(targetDb);
  const oldTables = await listTables(oldDb).catch(() => []);
  if (oldTables.length) {
    await renameTables(targetDb, stageDb, targetTables);
    await renameTables(oldDb, targetDb, oldTables);
  }
}
try {
  await updateLock("PRE_BACKUP");
  heartbeatTimer = setInterval(() => { void updateLock(lockPhase).catch(error => console.error(`[restore] heartbeat update failed: ${error.message}`)); }, 2_000);
  heartbeatTimer.unref();
  const holdMs = Number(option("--hold-lock-ms") || 0);
  if (holdMs > 0) {
    if (!targetDb.endsWith("_test") || holdMs > 30_000) throw new Error("--hold-lock-ms is restricted to test databases and at most 30000 ms");
    await new Promise(resolvePromise => setTimeout(resolvePromise, holdMs));
  }
  const backupDir = resolve(process.env.BACKUP_DIR || join(ROOT, "backups"));
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const createScript = join(ROOT, "scripts", "create-backup.mjs");
  const child = spawn(process.execPath, ["--max-old-space-size=64", "--expose-gc", createScript, `--confirm-db=${targetDb}`, "--out", backupDir, `--database=${targetDb}`], { cwd: ROOT, env: { ...process.env, DATABASE_URL: parsed.toString() }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  const preBackupStarted = process.hrtime.bigint();
  child.stdout.on("data", c => { stdout += c.toString(); }); child.stderr.on("data", c => { stderr += c.toString(); });
  const code = await new Promise(resolvePromise => child.once("close", resolvePromise));
  if (code !== 0) {
    const failureReason = `${stdout}\n${stderr}`.match(/"reason"\s*:\s*"([^"]+)"/)?.[1] || "backup process failed";
    throw new Error(`Automatic pre-restore backup failed (${failureReason}); target was not modified`);
  }
  const match = [...stdout.matchAll(/"archive":\s*"([^"]+)"/g)].at(-1);
  if (!match) throw new Error("Pre-restore backup completed without an archive path");
  const preBackup = match[1];
  phaseMs.preRestoreBackup = Number((process.hrtime.bigint() - preBackupStarted) / 1_000_000n);
  const zip = await yauzl.openPromise(archivePath, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  try {
    const sqlEntry = await new Promise((resolvePromise, reject) => { zip.on("entry", e => { if (e.fileName === "database/database.sql") resolvePromise(e); else zip.readEntry(); }); zip.on("end", () => reject(new Error("SQL dump missing"))); zip.on("error", reject); zip.readEntry(); });
    connection = await mysql.createConnection({ ...mysqlOptions, database: targetDb });
    await connection.query(`CREATE DATABASE ${sqlIdent(stageDb)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`); stageCreated = true;
    await connection.query(`USE ${sqlIdent(stageDb)}`);
    let phaseStarted = process.hrtime.bigint();
    await updateLock("IMPORT_DATABASE");
    await importSql(zip, sqlEntry);
    await remapLocalStorageConfig();
    phaseMs.databaseImport = Number((process.hrtime.bigint() - phaseStarted) / 1_000_000n);
    const [rows] = await connection.query("SELECT TABLE_NAME AS tableName, TABLE_ROWS AS rowCount FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE'", [stageDb]);
    if (rows.length !== verification.tableCount) throw new Error(`Staging table count mismatch: expected ${verification.tableCount}, found ${rows.length}`);
    if (has("--fail-at=after-db-import")) throw new Error("Injected failure after database import");
    phaseStarted = process.hrtime.bigint();
    await updateLock("EXTRACT_FILES");
    const archiveZip = await yauzl.openPromise(archivePath, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true });
    await extractFiles(archiveZip, verification.storageManifest); archiveZip.close();
    phaseMs.fileExtract = Number((process.hrtime.bigint() - phaseStarted) / 1_000_000n);
    if (has("--fail-at=after-file-copy")) throw new Error("Injected failure after file copy");
    const targetTables = await listTables(targetDb);
    const stageTables = await listTables(stageDb);
    if (!targetTables.length || !stageTables.length) throw new Error("Target or staging database has no tables");
    await connection.query(`CREATE DATABASE ${sqlIdent(oldDb)}`); oldCreated = true;
    phaseStarted = process.hrtime.bigint();
    databaseCutoverState = "PREPARED";
    await updateLock("DATABASE_CUTOVER", { targetTables, stageTables });
    await renameTables(targetDb, oldDb, targetTables);
    databaseCutoverState = "OLD_DATABASE_PRESERVED";
    await updateLock("DATABASE_CUTOVER", { targetTables, stageTables });
    const holdAfterOldRenameMs = Number(option("--hold-after-old-rename-ms") || 0);
    if (holdAfterOldRenameMs > 0) await new Promise(resolvePromise => setTimeout(resolvePromise, holdAfterOldRenameMs));
    await renameTables(stageDb, targetDb, stageTables); switched = true;
    databaseCutoverState = "DATABASE_SWAPPED";
    await updateLock("DATABASE_CUTOVER", { targetTables, stageTables });
    phaseMs.databaseCutover = Number((process.hrtime.bigint() - phaseStarted) / 1_000_000n);
    if (has("--fail-at=after-swap")) throw new Error("Injected failure after database cutover");
    const holdAfterSwapMs = Number(option("--hold-after-swap-ms") || 0);
    if (holdAfterSwapMs > 0) {
      if (!targetDb.endsWith("_test") || holdAfterSwapMs > 30_000) throw new Error("--hold-after-swap-ms is restricted to test databases and at most 30000 ms");
      await new Promise(resolvePromise => setTimeout(resolvePromise, holdAfterSwapMs));
    }
    filesCutoverState = "PROMOTION_STARTED";
    await updateLock("FILE_CUTOVER");
    try { await rename(filesDest, oldFiles); oldFilesMoved = true; } catch (e) { if (e.code !== "ENOENT") throw e; }
    filesCutoverState = oldFilesMoved ? "OLD_FILES_PRESERVED" : "NO_OLD_FILES";
    await updateLock("FILE_CUTOVER");
    await rename(stageFiles, filesDest); promotedFiles = true;
    filesCutoverState = "FILES_PROMOTED";
    await updateLock("FILE_CUTOVER");
    if (has("--fail-at=after-file-promotion")) throw new Error("Injected failure after file promotion");
    await updateLock("VERIFYING");
    const restoredTables = await listTables(targetDb);
    if (restoredTables.length !== verification.tableCount) throw new Error("Post-cutover table count mismatch");
    const inv = new Map(Object.entries(verification.manifest.database.tableCounts));
    for (const [table, expected] of inv) { const [[row]] = await connection.query(`SELECT COUNT(*) AS n FROM ${sqlIdent(targetDb)}.${sqlIdent(table)}`); if (Number(row.n) !== expected.exported) throw new Error(`Restored row count mismatch for ${table}`); }
    const sessionTable = restoredTables.find(t => t.toLowerCase() === "session");
    if (sessionTable) { const [columns] = await connection.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?", [targetDb, sessionTable]); const expires = columns.some(c => c.COLUMN_NAME.toLowerCase() === "expiresat"); if (expires) await connection.query(`UPDATE ${sqlIdent(targetDb)}.${sqlIdent(sessionTable)} SET ${sqlIdent(columns.find(c => c.COLUMN_NAME.toLowerCase() === "expiresat").COLUMN_NAME)} = UTC_TIMESTAMP() - INTERVAL 1 SECOND`); }
    clearInterval(heartbeatTimer);
    await lockWriteQueue;
    await lockHandle.close(); lockHandle = null; await rm(lockPath, { force: true }); lockOwned = false;
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
    phaseMs.total = Number((process.hrtime.bigint() - restoreStarted) / 1_000_000n);
    console.log(JSON.stringify({ status: "RESTORE_SUCCESS", host, database: targetDb, targetEngineVersion, compatibilityWarnings, schemaWarnings, archive: archivePath, preRestoreBackup: preBackup, rows: verification.totalRows, tables: verification.tableCount, files: verification.fileCount, retainedOldDatabase: oldDb, retainedOldFiles: oldFilesMoved ? oldFiles : null, phaseMs, baseRssMiB: Number((baseRssBytes / 1048576).toFixed(1)), peakRssMiB: Number((peakRssBytes / 1048576).toFixed(1)), peakRssDeltaMiB: Number(((peakRssBytes - baseRssBytes) / 1048576).toFixed(1)), note: "Sessions invalidated. Old database schema, prior file tree, and pre-restore archive are retained for operator review." }, null, 2));
  } finally { zip.close(); }
} catch (error) {
  clearInterval(heartbeatTimer);
  await lockWriteQueue.catch(() => {});
  let rollback = "not-needed";
  try {
    if (promotedFiles) await rm(filesDest, { recursive: true, force: true });
    if (oldFilesMoved) { await rename(oldFiles, filesDest); rollback = "files-restored"; }
    else if (promotedFiles) rollback = "new-files-removed";
    else await rm(stageFiles, { recursive: true, force: true });
    if (switched) { await rollbackDb(); rollback = "database-and-files-restored"; }
    else if (oldCreated) await connection.query(`DROP DATABASE IF EXISTS ${sqlIdent(oldDb)}`).catch(() => {});
    if (!switched && stageCreated) await connection.query(`DROP DATABASE IF EXISTS ${sqlIdent(stageDb)}`).catch(() => {});
    if (lockOwned) { if (lockHandle) await lockHandle.close().catch(() => {}); lockHandle = null; await rm(lockPath, { force: true }); } lockOwned = false;
  } catch (rollbackError) { rollback = `FAILED: ${rollbackError.message}`; }
  console.error(JSON.stringify({ status: "RESTORE_FAILED", host, database: targetDb, reason: error instanceof Error ? error.message : "unknown error", stack: error instanceof Error ? error.stack : undefined, rollback, maintenanceLockRetained: lockOwned, archive: archivePath }, null, 2));
  process.exitCode = 1;
} finally { clearInterval(memoryTimer); clearInterval(heartbeatTimer); if (lockHandle) await lockHandle.close().catch(() => {}); if (connection) await connection.end().catch(() => {}); }
