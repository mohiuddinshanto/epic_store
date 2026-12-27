// Stepped, checkpointed restore engine (Stage 4).
//
// Restore happens inside the database configured in .env — no second
// database. Archive tables are imported into staging tables
// (__epic_new_<job>_<Table>), transformed there, then cut over with a
// single multi-table RENAME TABLE. Live tables become
// __epic_old_<job>_<Table> and are retained until the admin explicitly
// deletes them; rollback is the reverse rename while they exist.
// Excluded/operational tables are never swapped; foreign keys from them
// to live tables are dropped before cutover and re-added after, so they
// cannot follow a renamed table. Image folders follow the same pattern:
// staged folder -> live, live -> retained old folder.
//
// Every phase is checkpointed in the job summary (JSON) and idempotent:
// replaying a step after a kill converges to the same state. Maintenance
// (write-block) is held from DRAINING until cutover verification, and
// released on completion, failure-with-rollback, timeout or unlock.

import mysql from "mysql2/promise";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import { EXCLUDED_TABLES, initialBackupSummary, isExcludedTable, stepBackup, discardIncompleteBackup } from "./backup-engine.mjs";
import { parseCentralDirectory, readZipEntry } from "./backup-validate.mjs";
import { oldTableName, rewriteCreateTableForStaging, stagingTableName } from "./restore-cutover.mjs";
import { isAllowedRestoreStatement, parseRestoreInsert } from "./restore-sql-import.mjs";
import { JSON_URL_COLUMNS, SCALAR_URL_COLUMNS, normalizeBaseUrl, rewriteJsonValue, rewriteUrlString } from "./url-rewriter.mjs";
import { STORE_CONFIG_ENCRYPTED_COLUMNS, TRACKING_ENCRYPTED_COLUMNS } from "./secret-reencrypt.mjs";

const quoteId = (value) => `\`${String(value).replaceAll("`", "``")}\``;

// Table-name case differs by platform (Windows folds to lowercase, Linux
// preserves Prisma's PascalCase). Always resolve a hardcoded model name to
// the actual archive/live table name before using it in SQL.
function actualTableName(tables, name) {
  return (tables ?? []).find((t) => String(t).toLowerCase() === name.toLowerCase()) ?? name;
}

function databaseFromUrl(rawUrl) {
  const url = new URL(rawUrl || "");
  return { url, database: decodeURIComponent(url.pathname.replace(/^\//, "")) };
}

async function connect(env) {
  const { url, database } = databaseFromUrl(env.DATABASE_URL);
  if (!database) throw new Error("DATABASE_URL does not name a database");
  const connection = await mysql.createConnection({
    host: decodeURIComponent(url.hostname),
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    charset: "utf8mb4",
    timezone: "Z",
    multipleStatements: false,
  });
  return { connection, database };
}

export function initialRestoreSummary({ jobId, archiveName, archivePath, backupDir, databaseName, uploadsDir, oldBaseUrl = null }) {
  return {
    kind: "phase4-restore",
    phase: "PREFLIGHT",
    heartbeatAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    jobId,
    archiveName,
    archivePath,
    backupDir,
    databaseName,
    uploadsDir,
    workspace: join(backupDir, ".jobs", String(jobId)),
    maintenanceHeld: false,
    oldBaseUrl,
    counters: { tablesTotal: 0, tablesImported: 0, rowsImported: 0, filesTotal: 0, filesStaged: 0, entriesVerified: 0 },
    checkpoint: {},
    secretsNeedReentry: [],
    safetyBackupName: null,
    error: null,
  };
}

export function restoreProgress(summary) {
  const weights = {
    PREFLIGHT: 2, SAFETY_BACKUP: 20, DRAINING: 22, STAGE_FILES: 40,
    IMPORT_DB: 75, TRANSFORM: 82, VERIFY: 90, CUTOVER: 96, POST_VERIFY: 99, COMPLETED: 100,
  };
  return weights[summary.phase] ?? 0;
}

async function listTables(connection) {
  const [rows] = await connection.query(
    "SELECT TABLE_NAME AS name, COALESCE(DATA_LENGTH,0) AS dataBytes, COALESCE(INDEX_LENGTH,0) AS indexBytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'",
  );
  return rows;
}

async function preflight(summary, env) {
  const cp = summary.checkpoint;
  // parseCentralDirectory returns { entries, archiveSize }, not a bare array.
  const { entries } = await parseCentralDirectory(summary.archivePath);
  const manifestEntry = entries.find((e) => e.name === "manifest.json");
  if (!manifestEntry) throw new Error("Archive has no manifest.json; validate the archive first");
  const manifest = JSON.parse((await readZipEntry(summary.archivePath, manifestEntry)).toString("utf8"));
  if (![1, 2].includes(manifest.formatVersion)) throw new Error(`Unsupported archive format version ${manifest.formatVersion}`);
  cp.manifest = {
    formatVersion: manifest.formatVersion,
    createdAt: manifest.createdAt ?? null,
    schemaFingerprint: manifest.database?.schemaFingerprint ?? null,
    tableCounts: manifest.database?.tableCounts ?? {},
    sqlParts: manifest.database?.sqlParts?.map((p) => p.path)
      ?? entries.filter((e) => e.name === "database/database.sql").map((e) => e.name),
    storage: manifest.storage ?? {},
  };
  cp.entries = entries.map((e) => ({ name: e.name, method: e.method, compressedSize: e.compressedSize, uncompressedSize: e.uncompressedSize, localHeaderOffset: e.localHeaderOffset, crc: e.crc }));
  const storageManifestEntry = entries.find((e) => e.name === "configuration/storage-manifest.json");
  cp.storageManifest = storageManifestEntry
    ? JSON.parse((await readZipEntry(summary.archivePath, storageManifestEntry)).toString("utf8"))
    : null;
  if (!summary.oldBaseUrl) {
    const roots = cp.storageManifest?.localRoots ?? [];
    summary.oldBaseUrl = roots.find((r) => r.publicBaseUrl)?.publicBaseUrl ?? null;
  }

  const { connection, database } = await connect(env);
  try {
    const tables = await listTables(connection);
    const included = tables.filter((t) => !isExcludedTable(t.name));
    cp.liveTables = included.map((t) => t.name);
    const archiveTables = Object.keys(cp.manifest.tableCounts);
    const missing = cp.liveTables.filter((t) => !archiveTables.some((a) => a.toLowerCase() === t.toLowerCase()));
    if (missing.length) {
      throw new Error(`Archive is missing tables this store needs: ${missing.join(", ")}. Restore refused; validate compatibility first.`);
    }
    // Size gate: live + staging + retained old must fit the database cap,
    // and archive + staged images + safety backup must fit free disk.
    const liveBytes = included.reduce((sum, t) => sum + Number(t.dataBytes) + Number(t.indexBytes), 0);
    const archiveInfo = await stat(summary.archivePath);
    const imageBytes = cp.entries
      .filter((e) => e.name.startsWith("storage/"))
      .reduce((sum, e) => sum + e.uncompressedSize, 0);
    const dbCapBytes = Number(env.BACKUP_DB_CAP_BYTES || 6144 * 1024 * 1024);
    const projectedDbBytes = liveBytes * 3;
    if (projectedDbBytes > dbCapBytes * 0.9) {
      throw new Error(`Restore refused by size gate: live data ${(liveBytes / 1048576).toFixed(0)} MB x3 (live + staging + retained old) exceeds the safe database limit. Free space or use a larger database.`);
    }
    const fsInfo = await statfs(summary.backupDir);
    const freeBytes = Number(fsInfo.bavail) * Number(fsInfo.bsize);
    const neededDisk = archiveInfo.size + imageBytes * 2 + liveBytes;
    if (freeBytes < neededDisk + 512 * 1024 * 1024) {
      throw new Error(`Restore refused by size gate: need about ${(neededDisk / 1048576).toFixed(0)} MB free disk for archive, staged images and safety backup; only ${(freeBytes / 1048576).toFixed(0)} MB free.`);
    }
    // Capture current destination storage config + base URL. These always
    // win; archive values are never used as destinations.
    const configTable = actualTableName(cp.liveTables, "StoreConfig");
    const [configRows] = await connection.query(
      `SELECT storageConfig FROM ${quoteId(configTable)} WHERE id = 'store-config-singleton'`,
    ).catch(() => [[]]);
    cp.currentStorageConfig = configRows[0]?.storageConfig ?? null;
    cp.includedTables = archiveTables.filter((t) => !isExcludedTable(t));
    summary.counters.tablesTotal = cp.includedTables.length;
    summary.counters.filesTotal = cp.entries.filter((e) => e.name.startsWith("storage/") && !e.name.endsWith("/")).length;
  } finally {
    await connection.end().catch(() => {});
  }
  summary.phase = "SAFETY_BACKUP";
  cp.safety = null;
}

async function safetyBackup(summary, env, deadline, drainCheck) {
  const cp = summary.checkpoint;
  if (!cp.safety) {
    cp.safety = initialBackupSummary({
      jobId: `${summary.jobId}-safety`,
      backupDir: summary.backupDir,
      databaseName: summary.databaseName,
      appVersion: "restore-safety",
      // The current store may already be broken (that is often why the
      // admin is restoring). The safety backup must capture it as-is and
      // record missing images in its manifest, not block the restore.
      allowMissingImages: true,
    });
  }
  cp.safety.allowMissingImages = true;
  const budget = Math.max(5000, deadline - Date.now());
  await stepBackup(cp.safety, { env, budgetMs: budget, drainCheck });
  summary.maintenanceHeld = cp.safety.maintenanceHeld === true
    || ["DRAINING", "EXPORT_DB", "SCAN_FILES", "ARCHIVE"].includes(cp.safety.phase);
  if (cp.safety.phase === "COMPLETED") {
    summary.safetyBackupName = cp.safety.finalName;
    summary.safetyMissingImageCount = cp.safety.missingImageCount ?? 0;
    summary.safetyUnreadableFileCount = cp.safety.unreadableFileCount ?? 0;
    summary.phase = "DRAINING";
    summary.maintenanceHeld = true;
  }
}

function stagingFilesDir(summary) {
  return join(dirname(summary.uploadsDir), `.epic-restore-stage-${String(summary.jobId).slice(0, 8)}`);
}
function oldFilesDir(summary) {
  return join(dirname(summary.uploadsDir), `.epic-restore-old-${String(summary.jobId).slice(0, 8)}`);
}

async function stageFiles(summary, deadline) {
  const cp = summary.checkpoint;
  const stageDir = stagingFilesDir(summary);
  await mkdir(stageDir, { recursive: true, mode: 0o700 });
  const fileEntries = cp.entries.filter((e) => e.name.startsWith("storage/local/") && !e.name.endsWith("/"));
  cp.fileIndex = cp.fileIndex ?? 0;
  while (cp.fileIndex < fileEntries.length) {
    const entry = fileEntries[cp.fileIndex];
    // storage/local/root-001/<relative path> -> <uploadsDir>/<relative path>
    const relative = entry.name.replace(/^storage\/local\/root-\d+\//, "");
    if (!relative || relative.includes("..") || relative.startsWith("/")) {
      throw new Error(`Unsafe image path in archive: ${entry.name}`);
    }
    const destination = join(stageDir, ...relative.split("/"));
    if (!resolve(destination).startsWith(resolve(stageDir) + sep)) {
      throw new Error(`Unsafe image path in archive: ${entry.name}`);
    }
    const existing = await stat(destination).catch(() => null);
    if (!existing || existing.size !== entry.uncompressedSize) {
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const data = await readZipEntry(summary.archivePath, entry);
      if (data.length !== entry.uncompressedSize) throw new Error(`Image ${entry.name} size mismatch during staging`);
      const temp = `${destination}.${randomUUID().slice(0, 8)}.tmp`;
      await writeFile(temp, data, { mode: 0o600 });
      await rename(temp, destination);
    }
    cp.fileIndex += 1;
    summary.counters.filesStaged = cp.fileIndex;
    if (Date.now() > deadline) return;
  }
  summary.phase = "IMPORT_DB";
  cp.partIndex = 0;
  cp.statementIndex = 0;
  cp.createdTables = cp.createdTables ?? [];
}

// Split SQL into statements respecting quoted strings and backticks.
export function splitSqlStatements(sql) {
  const statements = [];
  let current = "";
  let inString = false;
  let inBacktick = false;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    current += char;
    if (inString) {
      if (char === "\\") { current += sql[i + 1] ?? ""; i += 1; }
      else if (char === "'") {
        if (sql[i + 1] === "'") { current += "'"; i += 1; }
        else inString = false;
      }
      continue;
    }
    if (inBacktick) {
      if (char === "`") inBacktick = false;
      continue;
    }
    if (char === "'") inString = true;
    else if (char === "`") inBacktick = true;
    else if (char === ";") {
      const statement = current.trim();
      if (statement && statement !== ";") statements.push(statement);
      current = "";
    }
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

async function importDb(summary, env, deadline) {
  const cp = summary.checkpoint;
  const { connection, database } = await connect(env);
  try {
    await connection.query(
      "CREATE TABLE IF NOT EXISTS `__epic_restore_applied` (`jobId` VARCHAR(64) NOT NULL, `partIndex` INT NOT NULL, `statementIndex` INT NOT NULL, PRIMARY KEY (`jobId`, `partIndex`, `statementIndex`)) ENGINE=InnoDB",
    );
    const parts = cp.manifest.sqlParts;
    while (cp.partIndex < parts.length) {
      const entry = cp.entries.find((e) => e.name === parts[cp.partIndex]);
      if (!entry) throw new Error(`Archive SQL part missing: ${parts[cp.partIndex]}`);
      const sql = (await readZipEntry(summary.archivePath, entry)).toString("utf8");
      const statements = splitSqlStatements(sql);
      while (cp.statementIndex < statements.length) {
        // Exporter headers put a `-- BACKUP_TABLE_COUNT ...` comment line
        // directly before each CREATE TABLE, so the split statement starts
        // with that comment. Strip leading comment lines before classifying,
        // otherwise every CREATE TABLE would be skipped as a comment and
        // the staging tables would never exist for the INSERTs.
        const statement = statements[cp.statementIndex].replace(/^(--[^\n]*\n)+/, "").trim();
        const index = cp.statementIndex;
        if (!statement || /^SET\s/i.test(statement) || /^CREATE\s+DATABASE/i.test(statement) || /^USE\s/i.test(statement)) {
          cp.statementIndex += 1;
          continue;
        }
        if (!isAllowedRestoreStatement(statement, database, summary.manifest?.databaseName ?? database, cp.includedTables)) {
          throw new Error(`Archive SQL contains a statement that is not allowed during restore (part ${cp.partIndex + 1}, statement ${index + 1})`);
        }
        const createMatch = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`([^`]+)`/i.exec(statement);
        if (createMatch) {
          const table = createMatch[1];
          if (!isExcludedTable(table)) {
            const staging = stagingTableName(summary.jobId, table);
            if (!cp.createdTables.includes(table)) {
              const rewritten = rewriteCreateTableForStaging(statement, summary.jobId, cp.includedTables);
              // Export order is not dependency order: a staging table may
              // reference another staging table not created yet (errno 150).
              await connection.query("SET FOREIGN_KEY_CHECKS=0");
              try {
                await connection.query(`DROP TABLE IF EXISTS ${quoteId(staging)}`);
                await connection.query(rewritten);
              } finally {
                await connection.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
              }
              cp.createdTables.push(table);
            }
          }
          cp.statementIndex += 1;
          continue;
        }
        const parsed = parseRestoreInsert(statement);
        if (!parsed) throw new Error(`Archive SQL INSERT could not be parsed safely (part ${cp.partIndex + 1}, statement ${index + 1})`);
        if (isExcludedTable(parsed.table)) { cp.statementIndex += 1; continue; }
        const staging = stagingTableName(summary.jobId, parsed.table);
        const rewritten = statement.replace(
          new RegExp(`^INSERT\\s+INTO\\s+\`${parsed.table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\``, "i"),
          `INSERT INTO ${quoteId(staging)}`,
        );
        // Idempotency: marker + data commit in one transaction.
        await connection.beginTransaction();
        try {
          const [marker] = await connection.query(
            "INSERT IGNORE INTO `__epic_restore_applied` (`jobId`, `partIndex`, `statementIndex`) VALUES (?, ?, ?)",
            [String(summary.jobId), cp.partIndex, index],
          );
          if (marker.affectedRows === 1) {
            await connection.query("SET FOREIGN_KEY_CHECKS=0");
            await connection.query(rewritten);
            await connection.query("SET FOREIGN_KEY_CHECKS=1");
            summary.counters.rowsImported += parsed.tupleCount;
          }
          await connection.commit();
        } catch (error) {
          await connection.rollback().catch(() => {});
          throw error;
        }
        cp.statementIndex += 1;
        if (Date.now() > deadline) return;
      }
      cp.partIndex += 1;
      cp.statementIndex = 0;
      summary.counters.tablesImported = cp.createdTables.length;
      if (Date.now() > deadline) return;
    }
  } finally {
    await connection.end().catch(() => {});
  }
  summary.counters.tablesImported = cp.createdTables.length;
  summary.phase = "TRANSFORM";
}

async function transform(summary, env) {
  const cp = summary.checkpoint;
  const { connection } = await connect(env);
  try {
    const staging = (table) => stagingTableName(summary.jobId, actualTableName(cp.includedTables, table));
    const included = new Set(cp.includedTables.map((t) => t.toLowerCase()));
    // 1. Current server storage config always wins.
    if (included.has("storeconfig")) {
      await connection.query(
        `UPDATE ${quoteId(staging("StoreConfig"))} SET storageConfig = ? WHERE id = 'store-config-singleton'`,
        [cp.currentStorageConfig === null ? null : JSON.stringify(cp.currentStorageConfig)],
      ).catch(async () => {
        await connection.query(
          `UPDATE ${quoteId(staging("StoreConfig"))} SET storageConfig = ? WHERE id = 'store-config-singleton'`,
          [cp.currentStorageConfig],
        );
      });
    }
    // 2. Rewrite source base URL to the current server base URL in staging.
    const currentBase = env.FRONTEND_URL ? `${env.FRONTEND_URL.replace(/\/+$/, "")}/uploads` : "/uploads";
    if (summary.oldBaseUrl && summary.oldBaseUrl !== currentBase) {
      const oldBase = normalizeBaseUrl(summary.oldBaseUrl);
      const newBase = normalizeBaseUrl(currentBase.startsWith("http") ? currentBase : `http://current.local${currentBase}`);
      for (const spec of SCALAR_URL_COLUMNS) {
        if (!included.has(spec.table.toLowerCase())) continue;
        const [rows] = await connection.query(
          `SELECT ${quoteId(spec.pk)} AS pk, ${quoteId(spec.column)} AS val FROM ${quoteId(staging(spec.table))} WHERE ${quoteId(spec.column)} IS NOT NULL`,
        ).catch(() => [[]]);
        for (const row of rows) {
          const rewritten = rewriteUrlString(row.val, oldBase, newBase);
          if (rewritten.changed) {
            const value = currentBase.startsWith("http") ? rewritten.value : rewritten.value.replace(/^https?:\/\/current\.local/, "");
            await connection.query(
              `UPDATE ${quoteId(staging(spec.table))} SET ${quoteId(spec.column)} = ? WHERE ${quoteId(spec.pk)} = ?`,
              [value, row.pk],
            );
          }
        }
      }
      for (const spec of JSON_URL_COLUMNS) {
        if (!included.has(spec.table.toLowerCase())) continue;
        if (spec.column === "storageConfig") continue;
        const [rows] = await connection.query(
          `SELECT ${quoteId(spec.pk)} AS pk, ${quoteId(spec.column)} AS val FROM ${quoteId(staging(spec.table))} WHERE ${quoteId(spec.column)} IS NOT NULL`,
        ).catch(() => [[]]);
        for (const row of rows) {
          let parsed = row.val;
          if (typeof parsed === "string") { try { parsed = JSON.parse(parsed); } catch { continue; } }
          const stats = { replacements: 0, rules: {}, skippedExternal: 0 };
          const updated = rewriteJsonValue(parsed, oldBase, newBase, stats);
          if (stats.replacements > 0) {
            await connection.query(
              `UPDATE ${quoteId(staging(spec.table))} SET ${quoteId(spec.column)} = ? WHERE ${quoteId(spec.pk)} = ?`,
              [JSON.stringify(updated), row.pk],
            );
          }
        }
      }
    }
    // 3. Secrets: if the archive was encrypted under a different key and no
    // old key was supplied for this job, flag for re-entry and clear the
    // envelopes rather than leaving half-converted values. When the old
    // key matches the current key, values already work.
    summary.secretsNeedReentry = summary.secretsNeedReentry ?? [];
    const flagAndClear = async (table, columns) => {
      if (!included.has(table.toLowerCase())) return;
      for (const column of columns) {
        const [rows] = await connection.query(
          `SELECT COUNT(*) AS n FROM ${quoteId(staging(table))} WHERE ${quoteId(column)} IS NOT NULL`,
        ).catch(() => [[{ n: 0 }]]);
        if (Number(rows[0]?.n ?? 0) > 0 && summary.checkpoint.secretsKeyMismatch) {
          await connection.query(`UPDATE ${quoteId(staging(table))} SET ${quoteId(column)} = NULL`);
          summary.secretsNeedReentry.push(`${table}.${column}`);
        }
      }
    };
    await flagAndClear("StoreConfig", STORE_CONFIG_ENCRYPTED_COLUMNS.filter((c) => c !== "storageConfig"));
    await flagAndClear("TrackingSetting", TRACKING_ENCRYPTED_COLUMNS);
  } finally {
    await connection.end().catch(() => {});
  }
  summary.phase = "VERIFY";
}

async function verify(summary, env) {
  const cp = summary.checkpoint;
  const { connection } = await connect(env);
  try {
    for (const table of cp.includedTables) {
      const expected = cp.manifest.tableCounts[table]?.exported ?? cp.manifest.tableCounts[table]?.source;
      if (expected === undefined) continue;
      const [[row]] = await connection.query(
        `SELECT COUNT(*) AS n FROM ${quoteId(stagingTableName(summary.jobId, table))}`,
      );
      if (Number(row.n) !== Number(expected)) {
        throw new Error(`Restore verification failed for ${table}: expected ${expected} rows, staged ${row.n}`);
      }
    }
    // FK integrity inside staging.
    await connection.query("SET FOREIGN_KEY_CHECKS=1");
  } finally {
    await connection.end().catch(() => {});
  }
  summary.phase = "CUTOVER";
  cp.cutover = cp.cutover ?? { journal: "prepared" };
}

async function excludedForeignKeys(connection, includedTables) {
  const [rows] = await connection.query(
    `SELECT k.TABLE_NAME AS tableName, k.CONSTRAINT_NAME AS constraintName, k.COLUMN_NAME AS columnName,
            k.REFERENCED_TABLE_NAME AS referencedTable, k.REFERENCED_COLUMN_NAME AS referencedColumn,
            r.UPDATE_RULE AS updateRule, r.DELETE_RULE AS deleteRule
     FROM information_schema.KEY_COLUMN_USAGE k
     JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
     WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
  );
  const included = new Set(includedTables.map((t) => t.toLowerCase()));
  return rows.filter((row) =>
    !included.has(String(row.tableName).toLowerCase())
    && included.has(String(row.referencedTable).toLowerCase()));
}

async function cutover(summary, env) {
  const cp = summary.checkpoint;
  const { connection } = await connect(env);
  try {
    if (cp.cutover.journal === "prepared") {
      cp.cutover.excludedFks = await excludedForeignKeys(connection, cp.includedTables);
      cp.cutover.journal = "fks-captured";
    }
    if (cp.cutover.journal === "fks-captured") {
      for (const fk of cp.cutover.excludedFks) {
        await connection.query(
          `ALTER TABLE ${quoteId(fk.tableName)} DROP FOREIGN KEY ${quoteId(fk.constraintName)}`,
        ).catch((error) => {
          if (!/check that.*exists|doesn't exist/i.test(error.message)) throw error;
        });
      }
      cp.cutover.journal = "fks-dropped";
    }
    if (cp.cutover.journal === "fks-dropped") {
      const tables = await listTables(connection);
      const present = new Set(tables.map((t) => t.name));
      const pairs = [];
      for (const table of cp.includedTables) {
        const staging = stagingTableName(summary.jobId, table);
        const old = oldTableName(summary.jobId, table);
        if (present.has(staging) && present.has(table) && !present.has(old)) {
          pairs.push(`${quoteId(table)} TO ${quoteId(old)}`, `${quoteId(staging)} TO ${quoteId(table)}`);
        } else if (present.has(old) && present.has(table) && !present.has(staging)) {
          // Already cut over for this table (replay after kill).
          continue;
        } else {
          throw new Error(`Cutover state is inconsistent for ${table}; refusing to guess. Tables present: staging=${present.has(staging)} live=${present.has(table)} old=${present.has(old)}`);
        }
      }
      if (pairs.length) {
        await connection.query("SET FOREIGN_KEY_CHECKS=0");
        try {
          await connection.query(`RENAME TABLE ${pairs.join(", ")}`);
        } finally {
          await connection.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
        }
      }
      cp.cutover.journal = "tables-renamed";
    }
    if (cp.cutover.journal === "tables-renamed") {
      // Sessions from before the restore must not survive into restored
      // accounts; delete them before re-adding the session FK, since
      // orphan sessions would make the FK fail on a cross-store restore.
      const sessionTable = (await listTables(connection)).map((t) => t.name)
        .find((name) => name.toLowerCase() === "session");
      if (sessionTable) await connection.query(`DELETE FROM ${quoteId(sessionTable)}`).catch(() => {});
      // Re-add excluded-table FKs against the new live tables.
      const byConstraint = new Map();
      for (const fk of cp.cutover.excludedFks) {
        const key = `${fk.tableName}.${fk.constraintName}`;
        if (!byConstraint.has(key)) byConstraint.set(key, { ...fk, columns: [], referencedColumns: [] });
        byConstraint.get(key).columns.push(fk.columnName);
        byConstraint.get(key).referencedColumns.push(fk.referencedColumn);
      }
      for (const fk of byConstraint.values()) {
        await connection.query(
          `ALTER TABLE ${quoteId(fk.tableName)} ADD CONSTRAINT ${quoteId(fk.constraintName)} FOREIGN KEY (${fk.columns.map(quoteId).join(", ")}) REFERENCES ${quoteId(fk.referencedTable)} (${fk.referencedColumns.map(quoteId).join(", ")}) ON UPDATE ${fk.updateRule || "NO ACTION"} ON DELETE ${fk.deleteRule || "NO ACTION"}`,
        ).catch((error) => {
          if (!/duplicate|already exists/i.test(error.message)) throw error;
        });
      }
      cp.cutover.journal = "fks-restored";
    }
  } finally {
    await connection.end().catch(() => {});
  }
  if (cp.cutover.journal === "fks-restored") {
    const stageDir = stagingFilesDir(summary);
    const oldDir = oldFilesDir(summary);
    const stageExists = await stat(stageDir).catch(() => null);
    const uploadsExists = await stat(summary.uploadsDir).catch(() => null);
    const oldExists = await stat(oldDir).catch(() => null);
    if (stageExists && uploadsExists && !oldExists) {
      await rename(summary.uploadsDir, oldDir);
      await rename(stageDir, summary.uploadsDir);
    } else if (!stageExists && uploadsExists && oldExists) {
      // Already promoted (replay).
    } else if (stageExists && !uploadsExists && oldExists) {
      await rename(stageDir, summary.uploadsDir);
    } else {
      throw new Error("Image folder cutover state is inconsistent; refusing to guess. Old images are retained for manual recovery.");
    }
    cp.cutover.journal = "files-promoted";
  }
  summary.phase = "POST_VERIFY";
}

async function postVerify(summary, env) {
  const cp = summary.checkpoint;
  const { connection } = await connect(env);
  try {
    for (const table of cp.includedTables) {
      const expected = cp.manifest.tableCounts[table]?.exported ?? cp.manifest.tableCounts[table]?.source;
      if (expected === undefined) continue;
      const [[row]] = await connection.query(`SELECT COUNT(*) AS n FROM ${quoteId(table)}`);
      if (Number(row.n) !== Number(expected)) {
        throw new Error(`Post-restore verification failed for ${table}: expected ${expected}, found ${row.n}. Rollback is available while old data is retained.`);
      }
    }
    const userTable = actualTableName(cp.includedTables, "User");
    const [[admins]] = await connection.query(`SELECT COUNT(*) AS n FROM ${quoteId(userTable)} WHERE role = 'ADMIN'`).catch(() => [[{ n: 0 }]]);
    if (Number(admins.n) === 0) throw new Error("Restored store has no admin account; rollback is available.");
  } finally {
    await connection.end().catch(() => {});
  }
  summary.phase = "COMPLETED";
  summary.maintenanceHeld = false;
  summary.retainedOldTables = cp.includedTables.map((t) => oldTableName(summary.jobId, t));
  summary.retainedOldFilesDir = oldFilesDir(summary);
}

// Rollback: reverse cutover if it happened, otherwise drop staging.
// Old tables/folder are retained on success; rollback consumes them.
export async function rollbackRestore(summary, env = process.env) {
  const cp = summary.checkpoint;
  const { connection } = await connect(env);
  try {
    const tables = await listTables(connection);
    const present = new Set(tables.map((t) => t.name));
    const pairs = [];
    for (const table of cp.includedTables ?? []) {
      const staging = stagingTableName(summary.jobId, table);
      const old = oldTableName(summary.jobId, table);
      if (present.has(old) && present.has(table)) {
        pairs.push(`${quoteId(table)} TO ${quoteId(staging)}`, `${quoteId(old)} TO ${quoteId(table)}`);
      }
    }
    if (!pairs.length && cp.cutover?.excludedFks?.length
      && ["fks-dropped", "tables-renamed", "fks-restored", "files-promoted"].includes(cp.cutover.journal)) {
      // Cutover failed after dropping excluded-table FKs but before the
      // rename: live tables never moved, so re-add the captured FKs or
      // rollback would leave e.g. Session without its user FK.
      const byConstraint = new Map();
      for (const fk of cp.cutover.excludedFks) {
        const key = `${fk.tableName}.${fk.constraintName}`;
        if (!byConstraint.has(key)) byConstraint.set(key, { ...fk, columns: [], referencedColumns: [] });
        byConstraint.get(key).columns.push(fk.columnName);
        byConstraint.get(key).referencedColumns.push(fk.referencedColumn);
      }
      for (const fk of byConstraint.values()) {
        await connection.query(
          `ALTER TABLE ${quoteId(fk.tableName)} ADD CONSTRAINT ${quoteId(fk.constraintName)} FOREIGN KEY (${fk.columns.map(quoteId).join(", ")}) REFERENCES ${quoteId(fk.referencedTable)} (${fk.referencedColumns.map(quoteId).join(", ")}) ON UPDATE ${fk.updateRule || "NO ACTION"} ON DELETE ${fk.deleteRule || "NO ACTION"}`,
        ).catch((error) => {
          if (!/duplicate|already exists/i.test(error.message)) throw error;
        });
      }
    }
    if (pairs.length) {
      const fks = await excludedForeignKeys(connection, cp.includedTables).catch(() => []);
      for (const fk of fks) {
        await connection.query(`ALTER TABLE ${quoteId(fk.tableName)} DROP FOREIGN KEY ${quoteId(fk.constraintName)}`).catch(() => {});
      }
      await connection.query("SET FOREIGN_KEY_CHECKS=0");
      try {
        await connection.query(`RENAME TABLE ${pairs.join(", ")}`);
      } finally {
        await connection.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
      }
      const byConstraint = new Map();
      for (const fk of cp.cutover?.excludedFks ?? fks) {
        const key = `${fk.tableName}.${fk.constraintName}`;
        if (!byConstraint.has(key)) byConstraint.set(key, { ...fk, columns: [], referencedColumns: [] });
        byConstraint.get(key).columns.push(fk.columnName);
        byConstraint.get(key).referencedColumns.push(fk.referencedColumn);
      }
      for (const fk of byConstraint.values()) {
        await connection.query(
          `ALTER TABLE ${quoteId(fk.tableName)} ADD CONSTRAINT ${quoteId(fk.constraintName)} FOREIGN KEY (${fk.columns.map(quoteId).join(", ")}) REFERENCES ${quoteId(fk.referencedTable)} (${fk.referencedColumns.map(quoteId).join(", ")}) ON UPDATE ${fk.updateRule || "NO ACTION"} ON DELETE ${fk.deleteRule || "NO ACTION"}`,
        ).catch(() => {});
      }
    }
    // Staging tables reference each other; dropping in archive order
    // fails on FK references, so checks must be off for the drop set.
    await connection.query("SET FOREIGN_KEY_CHECKS=0");
    try {
      for (const table of cp.includedTables ?? []) {
        await connection.query(`DROP TABLE IF EXISTS ${quoteId(stagingTableName(summary.jobId, table))}`);
      }
    } finally {
      await connection.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
    }
    await connection.query("DELETE FROM `__epic_restore_applied` WHERE jobId = ?", [String(summary.jobId)]).catch(() => {});
  } finally {
    await connection.end().catch(() => {});
  }
  const stageDir = stagingFilesDir(summary);
  const oldDir = oldFilesDir(summary);
  const oldExists = await stat(oldDir).catch(() => null);
  if (oldExists) {
    const failedDir = `${summary.uploadsDir}.epic-failed-${String(summary.jobId).slice(0, 8)}`;
    await rename(summary.uploadsDir, failedDir).catch(() => {});
    await rename(oldDir, summary.uploadsDir);
    summary.failedFilesDir = failedDir;
  }
  await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  if (cp.safety && cp.safety.phase !== "COMPLETED") {
    await discardIncompleteBackup(cp.safety).catch(() => {});
  }
  summary.phase = "ROLLED_BACK";
  summary.maintenanceHeld = false;
  return summary;
}

// Explicit admin cleanup of retained old data after a successful restore.
// Never called automatically.
export async function cleanupRetainedOldData(summary, env = process.env) {
  const { connection } = await connect(env);
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS=0");
    try {
      for (const table of summary.checkpoint.includedTables ?? []) {
        await connection.query(`DROP TABLE IF EXISTS ${quoteId(oldTableName(summary.jobId, table))}`);
      }
    } finally {
      await connection.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
    }
  } finally {
    await connection.end().catch(() => {});
  }
  await rm(oldFilesDir(summary), { recursive: true, force: true });
  summary.retainedOldTables = [];
  summary.retainedOldFilesDir = null;
  return summary;
}

export async function stepRestore(summary, { env = process.env, budgetMs = 40000, drainCheck } = {}) {
  const deadline = Date.now() + Math.min(90000, Math.max(5000, budgetMs));
  summary.heartbeatAt = new Date().toISOString();
  await mkdir(summary.workspace, { recursive: true, mode: 0o700 });
  switch (summary.phase) {
    case "PREFLIGHT": await preflight(summary, env); break;
    case "SAFETY_BACKUP": await safetyBackup(summary, env, deadline, drainCheck); break;
    case "DRAINING": {
      summary.maintenanceHeld = true;
      const drained = drainCheck ? await drainCheck() : true;
      if (drained) summary.phase = "STAGE_FILES";
      break;
    }
    case "STAGE_FILES": summary.maintenanceHeld = true; await stageFiles(summary, deadline); break;
    case "IMPORT_DB": summary.maintenanceHeld = true; await importDb(summary, env, deadline); break;
    case "TRANSFORM": summary.maintenanceHeld = true; await transform(summary, env); break;
    case "VERIFY": summary.maintenanceHeld = true; await verify(summary, env); break;
    case "CUTOVER":
      summary.maintenanceHeld = true;
      await cutover(summary, env);
      // Cutover deletes pre-restore sessions, including the operator's, so
      // no later step request could authenticate. Finish post-verify in
      // this same step; the admin signs in again with restored credentials.
      if (summary.phase === "POST_VERIFY") await postVerify(summary, env);
      break;
    case "POST_VERIFY": summary.maintenanceHeld = true; await postVerify(summary, env); break;
    default: break;
  }
  summary.heartbeatAt = new Date().toISOString();
  return summary;
}

export { EXCLUDED_TABLES };
