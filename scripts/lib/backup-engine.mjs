// Stepped, checkpointed full-backup engine (Phase 1).
//
// One step() call does a bounded slice of work and returns a JSON
// checkpoint. The caller persists the checkpoint (BackupJob.summary) after
// every step. If the process dies mid-step, the next step resumes from the
// last persisted checkpoint: every append-only file (SQL parts, reference
// log, partial ZIP) is truncated back to its checkpointed byte length
// before work continues, so replaying a step is idempotent.
//
// Consistency: the caller puts the store into maintenance (write-block)
// before EXPORT_DB and holds it until ARCHIVE completes. Database export
// therefore needs no long-lived snapshot transaction, which cannot survive
// across HTTP requests on managed hosting. Maintenance is released before
// VERIFY because the archive is immutable by then.

import mysql from "mysql2/promise";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { BINARY_TYPES, quoteId, sqlValue } from "./backup-sql.mjs";
import { hashFile, makeRootMappings, parseDatabaseMediaReferences, storageConfigFromRow } from "./backup-files.mjs";
import { ResumableZipWriter, emptyZipState, truncateToCheckpoint as truncateTo, verifyZipEntry } from "./backup-zip-writer.mjs";

// Operational / ephemeral tables are never part of a store backup. Sessions
// and verification tokens must not travel in an archive; activity and job
// history belong to the server that produced them. This list is recorded
// in the manifest so restore phases know exactly what was excluded.
export const EXCLUDED_TABLES = [
  "BackupJob",
  "ActivityLog",
  "Session",
  "Verification",
  "PushSubscription",
  "PushNotificationEvent",
  "FailedEmail",
  "_prisma_migrations",
];
const EXCLUDED_LOWER = new Set(EXCLUDED_TABLES.map((name) => name.toLowerCase()));
export const isExcludedTable = (name) =>
  EXCLUDED_LOWER.has(String(name).toLowerCase()) || String(name).startsWith("__epic_");

const SQL_PART_BYTES = 8 * 1024 * 1024;
const IMAGE_SLICE_BYTES = 8 * 1024 * 1024;
const TEMP_FILE = /(?:\.tmp|\.temp|\.part|\.upload|\.swp|~|\.crdownload)$/i;

export function backupStepBudgetMs(env = process.env) {
  const configured = Number(env.BACKUP_STEP_BUDGET_MS || 40000);
  if (!Number.isFinite(configured)) return 40000;
  return Math.min(90000, Math.max(5000, configured));
}

export function inactivityTimeoutMs(env = process.env) {
  const minutes = Number(env.BACKUP_INACTIVITY_TIMEOUT_MINUTES || 30);
  if (!Number.isFinite(minutes) || minutes <= 0) return 30 * 60 * 1000;
  return minutes * 60 * 1000;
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
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    typeCast(field, next) {
      if (field.type === "JSON") return field.string();
      return next();
    },
  });
  return { connection, database };
}

export function initialBackupSummary({ jobId, backupDir, databaseName, appVersion, allowMissingImages = false }) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "").replace("T", "-").replace("Z", "Z");
  const finalName = `backup-${databaseName}-${stamp}-${String(jobId).slice(0, 8)}.zip`;
  return {
    kind: "phase1-backup",
    formatVersion: 2,
    phase: "PREFLIGHT_DB",
    heartbeatAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    appVersion: appVersion || "unversioned",
    databaseName,
    backupDir,
    workspace: join(backupDir, ".jobs", String(jobId)),
    partialName: `.${finalName}.partial`,
    finalName,
    maintenanceHeld: false,
    counters: {
      tablesTotal: 0, tablesDone: 0, rowsTotal: 0, rowsDone: 0,
      filesTotal: 0, filesHashed: 0, fileBytesTotal: 0, fileBytesHashed: 0,
      entriesTotal: 0, entriesArchived: 0, entriesVerified: 0,
      archiveBytes: 0,
    },
    checkpoint: {},
    tableCounts: {},
    // Only the pre-restore safety backup may set this: a store with a
    // missing/unreadable image must still be restorable, and the safety
    // archive records exactly what was missing (manifest missingCount).
    // A normal backup still refuses, so it never silently loses images.
    allowMissingImages: allowMissingImages === true,
    missingImageCount: 0,
    unreadableFileCount: 0,
    error: null,
  };
}

async function writeJsonAtomic(path, value) {
  const temp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, path);
}

async function readJson(path, fallback = null) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function schemaFingerprintParts(connection, database, tables) {
  const placeholders = tables.map(() => "?").join(",");
  const [columns] = await connection.query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, ORDINAL_POSITION AS o, COLUMN_TYPE AS ty, IS_NULLABLE AS n, COLUMN_DEFAULT AS d, EXTRA AS e, CHARACTER_SET_NAME AS cs, COLLATION_NAME AS co
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${placeholders}) ORDER BY t, o`,
    [database, ...tables],
  );
  const [indexes] = await connection.query(
    `SELECT TABLE_NAME AS t, INDEX_NAME AS i, SEQ_IN_INDEX AS s, COLUMN_NAME AS c, NON_UNIQUE AS u
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${placeholders}) ORDER BY t, i, s`,
    [database, ...tables],
  );
  const [foreignKeyRows] = await connection.query(
    `SELECT k.TABLE_NAME AS t, k.CONSTRAINT_NAME AS k, k.COLUMN_NAME AS c,
            k.REFERENCED_TABLE_NAME AS rt, k.REFERENCED_COLUMN_NAME AS rc,
            r.UPDATE_RULE AS ur, r.DELETE_RULE AS dr
     FROM information_schema.KEY_COLUMN_USAGE k
     JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
     WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME IN (${placeholders}) AND k.REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY t, k, c`,
    [database, ...tables],
  );
  // Columns, referenced table/columns and update/delete rules are all
  // compared. Only the restore job prefix on constraint names is
  // normalised, so a restored store's fingerprint matches the archive it
  // came from (backup -> restore -> backup -> restore stays compatible)
  // without weakening the schema check.
  const foreignKeys = foreignKeyRows
    .map((row) => ({ ...row, k: String(row.k).replace(/^(?:__epic_fk_[a-z0-9]+_)+/i, "") }))
    .sort((a, b) => `${a.t}.${a.k}.${a.c}`.localeCompare(`${b.t}.${b.k}.${b.c}`));
  // InnoDB may name an FK supporting index after its constraint, so the
  // same job prefix can appear in index names after a restore.
  const normalizedIndexes = indexes
    .map((row) => ({ ...row, i: String(row.i).replace(/^(?:__epic_fk_[a-z0-9]+_)+/i, "") }))
    .sort((a, b) => `${a.t}.${a.i}.${a.s}`.localeCompare(`${b.t}.${b.i}.${b.s}`));
  return { tables: [...tables].sort(), columns, indexes: normalizedIndexes, foreignKeys };
}

export async function schemaFingerprint(connection, database, tables) {
  const parts = await schemaFingerprintParts(connection, database, tables);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function preflightDb(summary, env) {
  const { connection, database } = await connect(env);
  try {
    const [unsupported] = await connection.query(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE <> 'BASE TABLE'",
    );
    if (unsupported.length) {
      throw new Error("The database contains views or other non-table objects that backup cannot include; refusing an incomplete backup");
    }
    const [rows] = await connection.query(
      `SELECT TABLE_NAME AS name, COALESCE(DATA_LENGTH,0) AS dataBytes, COALESCE(INDEX_LENGTH,0) AS indexBytes, COALESCE(TABLE_ROWS,0) AS approxRows
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
    );
    const included = rows.filter((row) => !isExcludedTable(row.name));
    if (!included.length) throw new Error("The database contains no store tables to back up");
    const [[versionRow]] = await connection.query("SELECT VERSION() AS version");
    const [[schemaRow]] = await connection.query(
      "SELECT DEFAULT_CHARACTER_SET_NAME AS charsetName, DEFAULT_COLLATION_NAME AS collationName FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()",
    );
    let migrationHead = null;
    if (rows.some((row) => row.name === "_prisma_migrations")) {
      const [migrations] = await connection.query(
        "SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1",
      ).catch(() => [[]]);
      migrationHead = migrations[0]?.name ?? null;
    }
    // Ensure the tracking-settings row exists before maintenance starts, so
    // read paths never need to create it during the backup.
    const trackingTable = rows.find((row) => row.name.toLowerCase() === "trackingsetting")?.name;
    if (trackingTable) {
      await connection.query(`INSERT IGNORE INTO ${quoteId(trackingTable)} (\`id\`) VALUES (1)`).catch(() => {});
    }
    summary.checkpoint.tables = included.map((row) => row.name);
    summary.checkpoint.engineVersion = String(versionRow.version);
    summary.checkpoint.defaultCharset = schemaRow?.charsetName ?? null;
    summary.checkpoint.defaultCollation = schemaRow?.collationName ?? null;
    summary.checkpoint.migrationHead = migrationHead;
    summary.checkpoint.schemaFingerprint = await schemaFingerprint(connection, database, summary.checkpoint.tables);
    summary.checkpoint.estimatedDbBytes = included.reduce(
      (sum, row) => sum + Number(row.dataBytes) + Number(row.indexBytes), 0,
    );
    summary.counters.tablesTotal = included.length;
    summary.counters.rowsTotal = included.reduce((sum, row) => sum + Number(row.approxRows), 0);
    summary.phase = "PREFLIGHT_FILES";
    summary.checkpoint.walkStack = null;
    summary.checkpoint.estimatedFileBytes = 0;
    summary.checkpoint.estimatedFileCount = 0;
  } finally {
    await connection.end().catch(() => {});
  }
}

// Stat-only walk of the upload roots to estimate archive size before any
// maintenance is taken. The walk stack is checkpointed in a sidecar file.
async function preflightFiles(summary, env, deadline) {
  const uploadRoot = resolve(env.UPLOADS_DIR || join(process.cwd(), "public", "uploads"));
  const walkPath = join(summary.workspace, "preflight-walk.json");
  let walk = summary.checkpoint.walkStack
    ? await readJson(walkPath, null)
    : null;
  if (!walk) {
    walk = { stack: [uploadRoot], bytes: 0, count: 0, roots: [uploadRoot] };
  }
  while (walk.stack.length) {
    const directory = walk.stack.pop();
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk.stack.push(path);
      else if (entry.isFile() && !TEMP_FILE.test(entry.name)) {
        const info = await stat(path).catch(() => null);
        if (info) { walk.bytes += info.size; walk.count += 1; }
      }
    }
    if (Date.now() > deadline && walk.stack.length) {
      await mkdir(summary.workspace, { recursive: true, mode: 0o700 });
      await writeJsonAtomic(walkPath, walk);
      summary.checkpoint.walkStack = true;
      summary.checkpoint.estimatedFileBytes = walk.bytes;
      summary.checkpoint.estimatedFileCount = walk.count;
      return;
    }
  }
  summary.checkpoint.walkStack = null;
  summary.checkpoint.estimatedFileBytes = walk.bytes;
  summary.checkpoint.estimatedFileCount = walk.count;

  // Size gate: refuse before blocking the store if the estimated archive
  // cannot fit safely. SQL text is larger than the stored data, hence the
  // factor on database bytes; images are stored uncompressed.
  const estimatedArchiveBytes = Math.ceil(summary.checkpoint.estimatedDbBytes * 1.5) + walk.bytes;
  summary.checkpoint.estimatedArchiveBytes = estimatedArchiveBytes;
  const maxArchive = Number(env.BACKUP_MAX_ARCHIVE_BYTES || 0);
  if (maxArchive > 0 && estimatedArchiveBytes > maxArchive) {
    throw new Error(
      `Backup refused by size gate: estimated archive ${(estimatedArchiveBytes / 1048576).toFixed(0)} MB exceeds the configured limit ${(maxArchive / 1048576).toFixed(0)} MB`,
    );
  }
  await mkdir(summary.backupDir, { recursive: true, mode: 0o700 });
  const info = await statfs(summary.backupDir);
  const freeBytes = Number(info.bavail) * Number(info.bsize);
  const reserve = Math.max(512 * 1024 * 1024, Math.ceil(estimatedArchiveBytes * 0.1));
  summary.checkpoint.freeDiskBytes = freeBytes;
  if (freeBytes < estimatedArchiveBytes + reserve) {
    throw new Error(
      `Backup refused by size gate: estimated archive ${(estimatedArchiveBytes / 1048576).toFixed(0)} MB plus safety reserve does not fit in ${(freeBytes / 1048576).toFixed(0)} MB free disk`,
    );
  }
  summary.phase = "DRAINING";
}

async function exportDb(summary, env, deadline) {
  const cp = summary.checkpoint;
  await mkdir(join(summary.workspace, "parts"), { recursive: true, mode: 0o700 });
  if (cp.tableIndex === undefined) {
    cp.tableIndex = 0;
    cp.cursor = null;
    cp.partIndex = 1;
    cp.partBytes = 0;
    cp.parts = [];
    cp.referencesBytes = 0;
    cp.storageRowSaved = false;
    cp.currentTable = null;
  }
  const partPath = () => join(summary.workspace, "parts", `part-${String(cp.partIndex).padStart(6, "0")}.sql`);
  await truncateTo(partPath(), cp.partBytes);
  const referencesPath = join(summary.workspace, "references.ndjson");
  await truncateTo(referencesPath, cp.referencesBytes);

  const { connection, database } = await connect(env);
  try {
    while (cp.tableIndex < cp.tables.length) {
      const tableName = cp.tables[cp.tableIndex];
      if (!cp.currentTable || cp.currentTable.name !== tableName) {
        const [[createRow]] = await connection.query(`SHOW CREATE TABLE ${quoteId(database)}.${quoteId(tableName)}`);
        const createSql = createRow?.["Create Table"];
        if (typeof createSql !== "string") throw new Error(`Unable to read table definition for ${tableName}`);
        const [columns] = await connection.query(
          "SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
          [tableName],
        );
        const [primaryKeys] = await connection.query(
          "SELECT COLUMN_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'PRIMARY' ORDER BY SEQ_IN_INDEX",
          [tableName],
        );
        if (!primaryKeys.length) throw new Error(`Table ${tableName} has no primary key; refusing a non-resumable export`);
        const [[countRow]] = await connection.query(`SELECT COUNT(*) AS rowCount FROM ${quoteId(tableName)}`);
        const expected = Number(countRow.rowCount);
        cp.currentTable = {
          name: tableName,
          createSql,
          columns: columns.map((column) => ({ name: column.name, binary: BINARY_TYPES.has(String(column.dataType).toLowerCase()) })),
          keys: primaryKeys.map((key) => key.name),
          expected,
          exported: 0,
          headerWritten: false,
        };
        cp.cursor = null;
      }
      const meta = cp.currentTable;
      if (!meta.headerWritten) {
        const header = `-- BACKUP_TABLE_COUNT ${Buffer.from(tableName, "utf8").toString("base64url")} ${meta.expected}\n${meta.createSql};\n\n`;
        await appendFile(partPath(), header, { mode: 0o600 });
        cp.partBytes += Buffer.byteLength(header, "utf8");
        meta.headerWritten = true;
      }
      const columnsSql = meta.columns.map((column) => quoteId(column.name)).join(", ");
      while (true) {
        const where = cp.cursor === null ? "" : ` WHERE ${meta.keys.map((key, index) => {
          const equal = meta.keys.slice(0, index).map((prior) => `${quoteId(prior)} = ?`);
          return `(${[...equal, `${quoteId(key)} > ?`].join(" AND ")})`;
        }).join(" OR ")}`;
        const cursorValues = cp.cursor === null ? [] : meta.keys.flatMap((_key, index) => [
          ...meta.keys.slice(0, index).map((_prior, priorIndex) => cp.cursor[priorIndex]),
          cp.cursor[index],
        ]);
        const order = meta.keys.map(quoteId).join(", ");
        const projections = meta.columns.map((column) => (
          column.binary ? `HEX(${quoteId(column.name)}) AS ${quoteId(column.name)}` : quoteId(column.name)
        )).join(", ");
        const [rows] = await connection.query(
          `SELECT ${projections} FROM ${quoteId(tableName)}${where} ORDER BY ${order} LIMIT ?`,
          [...cursorValues, 500],
        );
        if (!rows.length) break;
        let insertRows = [];
        let statementBytes = 0;
        const statements = [];
        const flush = () => {
          if (!insertRows.length) return;
          statements.push(`INSERT INTO ${quoteId(tableName)} (${columnsSql}) VALUES ${insertRows.join(",")};\n`);
          insertRows = [];
          statementBytes = 0;
        };
        const references = new Set();
        for (const row of rows) {
          const tuple = `(${meta.columns.map((column) => sqlValue(row[column.name], column.binary)).join(",")})`;
          const bytes = Buffer.byteLength(tuple, "utf8");
          if (insertRows.length && (insertRows.length >= 200 || statementBytes + bytes > 1024 * 1024)) flush();
          insertRows.push(tuple);
          statementBytes += bytes;
          parseDatabaseMediaReferences(row, references);
          if (tableName.toLowerCase() === "storeconfig" && row.id === "store-config-singleton" && !cp.storageRowSaved) {
            await writeJsonAtomic(join(summary.workspace, "storage-row.json"), row);
            cp.storageRowSaved = true;
          }
          cp.cursor = meta.keys.map((key) => row[key]);
        }
        flush();
        for (const statement of statements) {
          await appendFile(partPath(), statement, { mode: 0o600 });
          cp.partBytes += Buffer.byteLength(statement, "utf8");
        }
        if (references.size) {
          const text = `${[...references].map((value) => JSON.stringify(value)).join("\n")}\n`;
          await appendFile(referencesPath, text, { mode: 0o600 });
          cp.referencesBytes += Buffer.byteLength(text, "utf8");
        }
        meta.exported += rows.length;
        summary.counters.rowsDone += rows.length;
        if (cp.partBytes >= SQL_PART_BYTES) {
          cp.parts.push({ index: cp.partIndex, bytes: cp.partBytes });
          cp.partIndex += 1;
          cp.partBytes = 0;
          await truncateTo(partPath(), 0);
        }
        if (Date.now() > deadline) return;
      }
      if (meta.exported !== meta.expected) {
        throw new Error(`Row count changed during backup of ${tableName}: expected ${meta.expected}, exported ${meta.exported}. A write reached the database during maintenance; the backup is invalid.`);
      }
      summary.tableCounts[tableName] = { source: meta.expected, exported: meta.exported };
      summary.counters.tablesDone += 1;
      cp.tableIndex += 1;
      cp.currentTable = null;
      cp.cursor = null;
      if (Date.now() > deadline) return;
    }
  } finally {
    await connection.end().catch(() => {});
  }
  if (cp.partBytes > 0 || !cp.parts.length) {
    cp.parts.push({ index: cp.partIndex, bytes: cp.partBytes });
  }
  for (const part of cp.parts) {
    const path = join(summary.workspace, "parts", `part-${String(part.index).padStart(6, "0")}.sql`);
    part.sha256 = await sha256File(path);
    part.archivePath = `database/part-${String(part.index).padStart(6, "0")}.sql`;
  }
  summary.counters.rowsTotal = Object.values(summary.tableCounts).reduce((sum, c) => sum + c.exported, 0);
  summary.phase = "SCAN_FILES";
  cp.scanIndex = 0;
  cp.scanListed = false;
  cp.hashedBytes = 0;
}

async function scanFiles(summary, env, deadline) {
  const cp = summary.checkpoint;
  const filesPath = join(summary.workspace, "files.json");
  const hashedPath = join(summary.workspace, "files-hashed.ndjson");
  if (!cp.scanListed) {
    const storageRow = await readJson(join(summary.workspace, "storage-row.json"), null);
    const storageConfig = storageConfigFromRow(storageRow);
    if (storageConfig?.provider && storageConfig.provider !== "local") {
      throw new Error("This store uses remote object storage. Phase 1 backs up local uploaded images only; refusing an incomplete backup.");
    }
    const uploadRoot = resolve(env.UPLOADS_DIR || join(process.cwd(), "public", "uploads"));
    const { roots, canonical, mappings } = makeRootMappings(storageConfig, uploadRoot);
    const listed = [];
    const warnings = [];
    for (const root of canonical) {
      const stack = [{ directory: root.path, relativeDir: "" }];
      while (stack.length) {
        const { directory, relativeDir } = stack.pop();
        const entries = await readdir(directory, { withFileTypes: true }).catch(() => null);
        if (!entries) {
          if (relativeDir) warnings.push({ rootId: root.id, path: relativeDir, reason: "directory is unreadable" });
          continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
          const path = join(directory, entry.name);
          if (TEMP_FILE.test(entry.name)) continue;
          if (entry.isSymbolicLink()) {
            warnings.push({ rootId: root.id, path: relativePath, reason: "symbolic link skipped" });
            continue;
          }
          if (entry.isDirectory()) stack.push({ directory: path, relativeDir: relativePath });
          else if (entry.isFile()) {
            const info = await stat(path).catch(() => null);
            if (!info) {
              warnings.push({ rootId: root.id, path: relativePath, reason: "file metadata is unreadable" });
              continue;
            }
            listed.push({
              path, rootId: root.id, relativePath,
              archivePath: `${root.archivePrefix}/${relativePath}`,
              size: info.size, modifiedAt: info.mtime.toISOString(),
            });
          }
        }
      }
    }
    // Referenced-media check: every database reference that maps into a
    // local root must have a readable file, otherwise the backup would
    // silently lose images.
    const referencesText = await readFile(join(summary.workspace, "references.ndjson"), "utf8").catch(() => "");
    const references = new Set(referencesText.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    const found = new Set(listed.map((file) => `${file.rootId}/${file.relativePath}`.toLowerCase()));
    const missing = [];
    for (const reference of references) {
      for (const mapping of mappings) {
        let parsed;
        let base;
        try {
          parsed = new URL(reference, "http://backup.local");
          base = new URL(mapping.baseUrl, "http://backup.local");
        } catch { continue; }
        if (/^https?:/i.test(reference) && !/^https?:/i.test(mapping.baseUrl)) continue;
        if (/^https?:/i.test(reference) && /^https?:/i.test(mapping.baseUrl) && parsed.origin !== base.origin) continue;
        const basePath = base.pathname.replace(/\/+$/, "");
        if (parsed.pathname !== basePath && !parsed.pathname.startsWith(`${basePath}/`)) continue;
        const suffix = decodeURIComponent(parsed.pathname.slice(basePath.length).replace(/^\//, ""));
        if (!suffix) continue;
        const canonicalRelative = [mapping.root.prefix, suffix].filter(Boolean).join("/");
        const key = `${mapping.root.canonicalId}/${canonicalRelative}`.toLowerCase();
        if (!found.has(key)) missing.push(`${mapping.root.canonicalId}/${canonicalRelative}`);
      }
    }
    const storageManifest = {
      formatVersion: 1,
      primaryProvider: storageConfig?.provider ?? "unconfigured",
      remote: null,
      localRoots: roots.map((root) => ({
        id: root.canonicalId, archivePrefix: root.archivePrefix,
        rootPrefix: root.prefix, source: root.source,
        publicBaseUrl: root.publicBaseUrl ?? null,
      })),
      fileCount: listed.length,
      totalBytes: listed.reduce((sum, file) => sum + file.size, 0),
      missingCount: missing.length,
      warnings,
    };
    await writeJsonAtomic(filesPath, listed);
    await writeJsonAtomic(join(summary.workspace, "storage-manifest.json"), storageManifest);
    await truncateTo(hashedPath, 0);
    cp.scanListed = true;
    cp.scanIndex = 0;
    cp.hashedBytes = 0;
    summary.counters.filesTotal = listed.length;
    summary.counters.fileBytesTotal = storageManifest.totalBytes;
    summary.missingImageCount = missing.length;
    summary.unreadableFileCount = warnings.length;
    if (missing.length && !summary.allowMissingImages) {
      throw new Error(`Backup failed: ${missing.length} image(s) referenced by the database are missing from the uploads folder (first: ${missing[0]}). Fix or remove the broken references, then retry.`);
    }
    if (warnings.length && !summary.allowMissingImages) {
      throw new Error(`Backup failed: ${warnings.length} upload file(s) could not be read safely (first: ${warnings[0].path}: ${warnings[0].reason}).`);
    }
  }
  const listed = await readJson(filesPath, []);
  await truncateTo(hashedPath, cp.hashedBytes);
  while (cp.scanIndex < listed.length) {
    const file = listed[cp.scanIndex];
    const sha256 = await hashFile(file.path);
    const line = `${JSON.stringify({ archivePath: file.archivePath, sha256 })}\n`;
    await appendFile(hashedPath, line, { mode: 0o600 });
    cp.hashedBytes += Buffer.byteLength(line, "utf8");
    cp.scanIndex += 1;
    summary.counters.filesHashed = cp.scanIndex;
    summary.counters.fileBytesHashed += file.size;
    if (Date.now() > deadline) return;
  }
  summary.phase = "ARCHIVE";
  cp.archiveQueueIndex = 0;
  cp.zip = emptyZipState();
  cp.currentFileOffset = 0;
}

async function buildManifestAndChecksums(summary) {
  const cp = summary.checkpoint;
  const listed = await readJson(join(summary.workspace, "files.json"), []);
  const hashedText = await readFile(join(summary.workspace, "files-hashed.ndjson"), "utf8").catch(() => "");
  const hashes = new Map(hashedText.split("\n").filter(Boolean).map((line) => {
    const parsed = JSON.parse(line);
    return [parsed.archivePath, parsed.sha256];
  }));
  const storageManifest = await readJson(join(summary.workspace, "storage-manifest.json"), null);
  const storageBuffer = Buffer.from(`${JSON.stringify(storageManifest, null, 2)}\n`, "utf8");
  const payloadEntries = {};
  for (const part of cp.parts) payloadEntries[part.archivePath] = { size: part.bytes, sha256: part.sha256 };
  payloadEntries["configuration/storage-manifest.json"] = {
    size: storageBuffer.length,
    sha256: createHash("sha256").update(storageBuffer).digest("hex"),
  };
  for (const file of listed) {
    payloadEntries[file.archivePath] = { size: file.size, sha256: hashes.get(file.archivePath) };
  }
  const manifest = {
    formatVersion: 2,
    application: { name: "store-app", version: summary.appVersion },
    createdAt: summary.createdAt,
    database: {
      name: summary.databaseName,
      engineVersion: cp.engineVersion,
      defaultCharset: cp.defaultCharset,
      defaultCollation: cp.defaultCollation,
      schemaFingerprint: cp.schemaFingerprint,
      migrationHead: cp.migrationHead,
      excludedTables: EXCLUDED_TABLES,
      tableCounts: summary.tableCounts,
      totalRows: summary.counters.rowsTotal,
      sqlParts: cp.parts.map((part) => ({ path: part.archivePath, bytes: part.bytes, sha256: part.sha256 })),
    },
    storage: {
      provider: storageManifest.primaryProvider,
      fileCount: storageManifest.fileCount,
      totalBytes: storageManifest.totalBytes,
      warningCount: storageManifest.warnings.length,
      missingCount: storageManifest.missingCount,
      remoteIncluded: false,
    },
    checksums: {
      algorithm: "SHA-256",
      path: "checksums/sha256.json",
      entryCount: Object.keys(payloadEntries).length + 1,
      note: "Checksums prove the archive was not corrupted or altered after creation. They do not prove who created it.",
    },
  };
  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  payloadEntries["manifest.json"] = {
    size: manifestBuffer.length,
    sha256: createHash("sha256").update(manifestBuffer).digest("hex"),
  };
  const checksumsBuffer = Buffer.from(
    `${JSON.stringify({ algorithm: "SHA-256", entries: payloadEntries }, null, 2)}\n`, "utf8",
  );
  await writeFile(join(summary.workspace, "manifest.json"), manifestBuffer, { mode: 0o600 });
  await writeFile(join(summary.workspace, "checksums.json"), checksumsBuffer, { mode: 0o600 });
  await writeFile(join(summary.workspace, "storage-manifest-entry.json"), storageBuffer, { mode: 0o600 });
  cp.manifestReady = true;
}

async function archive(summary, deadline) {
  const cp = summary.checkpoint;
  if (!cp.manifestReady) await buildManifestAndChecksums(summary);
  const listed = await readJson(join(summary.workspace, "files.json"), []);
  const hashedText = await readFile(join(summary.workspace, "files-hashed.ndjson"), "utf8").catch(() => "");
  const hashes = new Map(hashedText.split("\n").filter(Boolean).map((line) => {
    const parsed = JSON.parse(line);
    return [parsed.archivePath, parsed.sha256];
  }));
  const queue = [
    ...cp.parts.map((part) => ({
      kind: "deflate", archivePath: part.archivePath,
      path: join(summary.workspace, "parts", `part-${String(part.index).padStart(6, "0")}.sql`),
    })),
    { kind: "deflate", archivePath: "configuration/storage-manifest.json", path: join(summary.workspace, "storage-manifest-entry.json") },
    ...listed.map((file) => ({ kind: "stored", archivePath: file.archivePath, path: file.path, size: file.size, modifiedAt: file.modifiedAt })),
    { kind: "deflate", archivePath: "manifest.json", path: join(summary.workspace, "manifest.json") },
    { kind: "deflate", archivePath: "checksums/sha256.json", path: join(summary.workspace, "checksums.json") },
  ];
  summary.counters.entriesTotal = queue.length;
  const partialPath = join(summary.backupDir, summary.partialName);
  const writer = await ResumableZipWriter.open(partialPath, cp.zip);
  try {
    while (cp.archiveQueueIndex < queue.length) {
      const item = queue[cp.archiveQueueIndex];
      if (item.kind === "deflate") {
        const buffer = await readFile(item.path);
        await writer.addDeflatedEntry(item.archivePath, buffer);
        cp.archiveQueueIndex += 1;
        cp.currentFileOffset = 0;
      } else {
        if (!cp.zip.current) {
          await writer.beginStoredEntry(item.archivePath, item.size, new Date(item.modifiedAt));
          cp.currentFileOffset = 0;
        }
        const handle = await open(item.path, "r");
        try {
          while (cp.currentFileOffset < item.size) {
            const length = Math.min(IMAGE_SLICE_BYTES, item.size - cp.currentFileOffset);
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, cp.currentFileOffset);
            if (!bytesRead) throw new Error(`Image ${item.archivePath} changed size during backup`);
            await writer.appendStoredSlice(buffer.subarray(0, bytesRead));
            cp.currentFileOffset += bytesRead;
            if (Date.now() > deadline) {
              await writer.sync();
              summary.counters.entriesArchived = cp.zip.entries.length;
              summary.counters.archiveBytes = cp.zip.offset;
              return;
            }
          }
        } finally {
          await handle.close();
        }
        await writer.finishStoredEntry(hashes.get(item.archivePath) ?? null);
        cp.archiveQueueIndex += 1;
        cp.currentFileOffset = 0;
      }
      summary.counters.entriesArchived = cp.zip.entries.length;
      summary.counters.archiveBytes = cp.zip.offset;
      if (Date.now() > deadline) {
        await writer.sync();
        return;
      }
    }
    const finished = await writer.finalize();
    summary.counters.archiveBytes = finished.size;
    summary.counters.entriesArchived = finished.entryCount;
  } finally {
    await writer.close().catch(() => {});
  }
  summary.phase = "VERIFY";
  cp.verifyIndex = 0;
  // The archive is immutable now; the caller releases maintenance so the
  // store can trade again while verification runs.
  summary.maintenanceHeld = false;
}

async function verify(summary, deadline) {
  const cp = summary.checkpoint;
  const partialPath = join(summary.backupDir, summary.partialName);
  const entries = cp.zip.entries;
  while (cp.verifyIndex < entries.length) {
    const entry = entries[cp.verifyIndex];
    await verifyZipEntry(partialPath, entry, entry.sha256 ?? null);
    cp.verifyIndex += 1;
    summary.counters.entriesVerified = cp.verifyIndex;
    if (Date.now() > deadline) return;
  }
  summary.phase = "PUBLISH";
}

async function publish(summary) {
  const partialPath = join(summary.backupDir, summary.partialName);
  const finalPath = join(summary.backupDir, summary.finalName);
  await rename(partialPath, finalPath);
  const info = await stat(finalPath);
  summary.archiveSize = info.size;
  summary.phase = "COMPLETED";
  summary.maintenanceHeld = false;
  await rm(summary.workspace, { recursive: true, force: true }).catch(() => {});
}

export function backupProgress(summary) {
  const c = summary.counters;
  const phaseWeight = {
    PREFLIGHT_DB: [0, 2], PREFLIGHT_FILES: [2, 5], DRAINING: [5, 6],
    EXPORT_DB: [6, 45], SCAN_FILES: [45, 60], ARCHIVE: [60, 90],
    VERIFY: [90, 99], PUBLISH: [99, 100], COMPLETED: [100, 100],
  }[summary.phase] || [0, 100];
  let fraction = 0;
  if (summary.phase === "EXPORT_DB" && c.rowsTotal > 0) fraction = Math.min(1, c.rowsDone / c.rowsTotal);
  else if (summary.phase === "SCAN_FILES" && c.filesTotal > 0) fraction = c.filesHashed / c.filesTotal;
  else if (summary.phase === "ARCHIVE" && c.entriesTotal > 0) fraction = c.entriesArchived / c.entriesTotal;
  else if (summary.phase === "VERIFY" && c.entriesTotal > 0) fraction = c.entriesVerified / c.entriesTotal;
  else if (summary.phase === "COMPLETED") fraction = 1;
  return Math.round(phaseWeight[0] + (phaseWeight[1] - phaseWeight[0]) * fraction);
}

// Advance one bounded step. `drainCheck` is supplied by the caller and
// resolves true when no in-flight write leases remain.
export async function stepBackup(summary, { env = process.env, budgetMs, drainCheck } = {}) {
  const deadline = Date.now() + (budgetMs ?? backupStepBudgetMs(env));
  summary.heartbeatAt = new Date().toISOString();
  await mkdir(summary.workspace, { recursive: true, mode: 0o700 });
  switch (summary.phase) {
    case "PREFLIGHT_DB":
      await preflightDb(summary, env);
      break;
    case "PREFLIGHT_FILES":
      await preflightFiles(summary, env, deadline);
      break;
    case "DRAINING": {
      summary.maintenanceHeld = true;
      const drained = drainCheck ? await drainCheck() : true;
      if (drained) summary.phase = "EXPORT_DB";
      break;
    }
    case "EXPORT_DB":
      summary.maintenanceHeld = true;
      await exportDb(summary, env, deadline);
      break;
    case "SCAN_FILES":
      summary.maintenanceHeld = true;
      await scanFiles(summary, env, deadline);
      break;
    case "ARCHIVE":
      summary.maintenanceHeld = summary.phase === "ARCHIVE" && summary.checkpoint.archiveQueueIndex < (summary.counters.entriesTotal || Infinity);
      await archive(summary, deadline);
      break;
    case "VERIFY":
      summary.maintenanceHeld = false;
      await verify(summary, deadline);
      break;
    case "PUBLISH":
      await publish(summary);
      break;
    default:
      break;
  }
  summary.heartbeatAt = new Date().toISOString();
  return summary;
}

// Discard only this job's incomplete artifacts. Completed archives are
// never touched here.
export async function discardIncompleteBackup(summary) {
  if (summary.phase === "COMPLETED") return;
  await rm(join(summary.backupDir, summary.partialName), { force: true }).catch(() => {});
  await rm(summary.workspace, { recursive: true, force: true }).catch(() => {});
}

// Current schema fingerprint for archive compatibility checks.
export async function currentSchemaFingerprintParts(env = process.env) {
  const { connection, database } = await connect(env);
  try {
    const [rows] = await connection.query(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
    );
    const tables = rows.map((r) => r.name).filter((name) => !isExcludedTable(name));
    return await schemaFingerprintParts(connection, database, tables);
  } finally {
    await connection.end().catch(() => {});
  }
}

export async function currentSchemaFingerprint(env = process.env) {
  const parts = await currentSchemaFingerprintParts(env);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
