// Stepped, checkpointed validation of EPIC Store backup archives
// (format v1 and v2), for chunked-upload validation (Stage 2) and as the
// pre-restore gate (Stage 3).
//
// The ZIP central directory is parsed directly (no zip dependency), entry
// data is streamed from disk, and one entry is verified per step call.
// The state object is plain JSON: persist it after every step and resume
// by passing it back. Replaying a step is idempotent — an entry whose
// verification was interrupted is simply verified again.
//
// Checksums prove integrity, not authenticity: anyone can produce a
// valid-format archive with valid checksums. Compatibility here means
// "structurally sound and schema-compatible", never "trusted origin".

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { createInflateRaw, inflateRawSync } from "node:zlib";
import { crc32Update } from "./backup-zip-writer.mjs";
import { isAllowedRestoreStatement, parseRestoreInsert } from "./restore-sql-import.mjs";

export const VALIDATION_LIMITS = {
  maxEntries: 100_000,
  maxEntryBytes: 20 * 1024 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024 * 1024,
  maxCompressionRatio: 500, // for entries larger than 1 MiB uncompressed
  maxMetadataBytes: 64 * 1024 * 1024,
};

const REQUIRED_ENTRIES = ["manifest.json", "checksums/sha256.json", "configuration/storage-manifest.json"];
const SQL_ENTRY = /^database\/(?:database\.sql|part-\d+\.sql)$/;

export function isSafeEntryName(name) {
  return typeof name === "string"
    && name.length > 0
    && !name.includes("\\")
    && !name.includes("\0")
    && !name.startsWith("/")
    && !/^[a-zA-Z]:/.test(name)
    && !name.split("/").some((part) => part === ".." || part === "." || part === "");
}

function parseZip64Extra(extra, entry) {
  let offset = 0;
  while (offset + 4 <= extra.length) {
    const id = extra.readUInt16LE(offset);
    const size = extra.readUInt16LE(offset + 2);
    const data = extra.subarray(offset + 4, offset + 4 + size);
    if (id === 0x0001) {
      let cursor = 0;
      const read64 = () => {
        const value = Number(data.readBigUInt64LE(cursor));
        cursor += 8;
        return value;
      };
      if (entry.uncompressedSize === 0xffffffff) entry.uncompressedSize = read64();
      if (entry.compressedSize === 0xffffffff) entry.compressedSize = read64();
      if (entry.localHeaderOffset === 0xffffffff) entry.localHeaderOffset = read64();
    }
    offset += 4 + size;
  }
}

// Parse the ZIP central directory (including ZIP64) without extracting.
// Returns entry metadata only; throws on structural damage.
export async function parseCentralDirectory(path) {
  const info = await stat(path);
  if (info.size < 22) throw new Error("Archive is too small to be a ZIP file");
  const handle = await open(path, "r");
  try {
    const tailLength = Math.min(info.size, 65_557 + 22);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tailLength, info.size - tailLength);
    let eocdOffset = -1;
    for (let i = tailLength - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
    }
    if (eocdOffset < 0) throw new Error("Archive has no ZIP end-of-central-directory record");
    let entryCount = tail.readUInt16LE(eocdOffset + 10);
    let centralSize = tail.readUInt32LE(eocdOffset + 12);
    let centralOffset = tail.readUInt32LE(eocdOffset + 16);
    const commentLength = tail.readUInt16LE(eocdOffset + 20);
    if (eocdOffset + 22 + commentLength !== tailLength) {
      throw new Error("Archive end-of-central-directory record is malformed");
    }
    if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      // ZIP64 locator sits immediately before the EOCD.
      const locatorOffset = eocdOffset - 20;
      if (locatorOffset < 0 || tail.readUInt32LE(locatorOffset) !== 0x07064b50) {
        throw new Error("Archive ZIP64 locator is missing");
      }
      const zip64Offset = Number(tail.readBigUInt64LE(locatorOffset + 8));
      const record = Buffer.alloc(56);
      const { bytesRead } = await handle.read(record, 0, 56, zip64Offset);
      if (bytesRead !== 56 || record.readUInt32LE(0) !== 0x06064b50) {
        throw new Error("Archive ZIP64 end record is malformed");
      }
      entryCount = Number(record.readBigUInt64LE(32));
      centralSize = Number(record.readBigUInt64LE(40));
      centralOffset = Number(record.readBigUInt64LE(48));
    }
    if (centralOffset + centralSize > info.size) {
      throw new Error("Archive central directory extends beyond the file");
    }
    const central = Buffer.alloc(centralSize);
    let readTotal = 0;
    while (readTotal < centralSize) {
      const { bytesRead } = await handle.read(central, readTotal, centralSize - readTotal, centralOffset + readTotal);
      if (!bytesRead) throw new Error("Archive central directory is truncated");
      readTotal += bytesRead;
    }
    const entries = [];
    let cursor = 0;
    while (cursor < centralSize) {
      if (cursor + 46 > centralSize || central.readUInt32LE(cursor) !== 0x02014b50) {
        throw new Error("Archive central directory entry is malformed");
      }
      const flags = central.readUInt16LE(cursor + 8);
      const method = central.readUInt16LE(cursor + 10);
      const crc = central.readUInt32LE(cursor + 16);
      const compressedSize = central.readUInt32LE(cursor + 20);
      const uncompressedSize = central.readUInt32LE(cursor + 24);
      const nameLength = central.readUInt16LE(cursor + 28);
      const extraLength = central.readUInt16LE(cursor + 30);
      const entryCommentLength = central.readUInt16LE(cursor + 32);
      const externalAttrs = central.readUInt32LE(cursor + 38);
      const localHeaderOffset = central.readUInt32LE(cursor + 42);
      const nameStart = cursor + 46;
      const name = central.subarray(nameStart, nameStart + nameLength).toString("utf8");
      const entry = {
        name, flags, method, crc, compressedSize, uncompressedSize,
        externalAttrs, localHeaderOffset,
      };
      parseZip64Extra(central.subarray(nameStart + nameLength, nameStart + nameLength + extraLength), entry);
      entries.push(entry);
      cursor = nameStart + nameLength + extraLength + entryCommentLength;
    }
    if (entries.length !== entryCount) {
      throw new Error(`Archive entry count mismatch: directory says ${entryCount}, parsed ${entries.length}`);
    }
    return { entries, archiveSize: info.size };
  } finally {
    await handle.close().catch(() => {});
  }
}

function assertEntrySafety(entries, limits) {
  if (entries.length > limits.maxEntries) {
    throw new Error(`Archive has ${entries.length} entries, over the limit of ${limits.maxEntries}`);
  }
  const seen = new Set();
  let totalBytes = 0;
  for (const entry of entries) {
    if (!isSafeEntryName(entry.name)) {
      throw new Error(`Archive entry has an unsafe path: ${JSON.stringify(entry.name)}`);
    }
    if (seen.has(entry.name)) throw new Error(`Archive contains a duplicate entry: ${entry.name}`);
    seen.add(entry.name);
    const fileType = (entry.externalAttrs >>> 16) & 0o170000;
    if (fileType === 0o120000) throw new Error(`Archive entry is a symbolic link: ${entry.name}`);
    if (entry.flags & 0x0001) throw new Error(`Archive entry is encrypted and cannot be validated: ${entry.name}`);
    if (![0, 8].includes(entry.method)) {
      throw new Error(`Archive entry uses unsupported compression method ${entry.method}: ${entry.name}`);
    }
    if (entry.uncompressedSize > limits.maxEntryBytes) {
      throw new Error(`Archive entry exceeds the size limit: ${entry.name}`);
    }
    totalBytes += entry.uncompressedSize;
    if (totalBytes > limits.maxTotalBytes) throw new Error("Archive expands beyond the total size limit");
    if (entry.uncompressedSize > 1024 * 1024 && entry.compressedSize > 0
      && entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio) {
      throw new Error(`Archive entry has a suspicious compression ratio: ${entry.name}`);
    }
  }
  for (const required of REQUIRED_ENTRIES) {
    if (!seen.has(required)) throw new Error(`Required archive entry missing: ${required}`);
  }
  if (!entries.some((entry) => SQL_ENTRY.test(entry.name))) {
    throw new Error("Required archive entry missing: database SQL");
  }
  return { totalBytes };
}

async function entryDataRange(path, entry) {
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(30);
    const { bytesRead } = await handle.read(header, 0, 30, entry.localHeaderOffset);
    if (bytesRead !== 30 || header.readUInt32LE(0) !== 0x04034b50) {
      throw new Error(`Archive entry ${entry.name} has a damaged local header`);
    }
    const nameLength = header.readUInt16LE(26);
    const extraLength = header.readUInt16LE(28);
    const nameBuffer = Buffer.alloc(nameLength);
    await handle.read(nameBuffer, 0, nameLength, entry.localHeaderOffset + 30);
    if (nameBuffer.toString("utf8") !== entry.name) {
      throw new Error(`Archive entry name mismatch at offset ${entry.localHeaderOffset}`);
    }
    const start = entry.localHeaderOffset + 30 + nameLength + extraLength;
    return { start, end: start + entry.compressedSize - 1 };
  } finally {
    await handle.close().catch(() => {});
  }
}

// Stream one entry's uncompressed data, hashing and CRC-checking it.
// `onChunk` may collect metadata or inspect SQL lines. Returns
// { size, sha256, collected } where collected is a Buffer when keep=true.
async function streamEntry(path, entry, { keep = false, maxKeepBytes = VALIDATION_LIMITS.maxMetadataBytes, onTextLine = null, deadline = Infinity } = {}) {
  const { start, end } = await entryDataRange(path, entry);
  const hash = createHash("sha256");
  let crc = 0;
  let size = 0;
  const collected = keep ? [] : null;
  let lineBuffer = "";
  const source = entry.compressedSize === 0
    ? (async function* empty() {})()
    : createReadStream(path, { start, end });
  const stream = entry.method === 8 && entry.compressedSize > 0
    ? source.pipe(createInflateRaw())
    : source;
  for await (const rawChunk of stream) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    size += chunk.length;
    if (size > entry.uncompressedSize) {
      throw new Error(`Archive entry ${entry.name} expands beyond its declared size`);
    }
    hash.update(chunk);
    crc = crc32Update(crc, chunk);
    if (keep) {
      if (size > maxKeepBytes) throw new Error(`Metadata entry exceeds validation limit: ${entry.name}`);
      collected.push(chunk);
    }
    if (onTextLine) {
      lineBuffer += chunk.toString("utf8");
      if (lineBuffer.length > 16 * 1024 * 1024 && !lineBuffer.includes("\n")) {
        throw new Error(`Database SQL contains an oversized line in ${entry.name}`);
      }
      let newline;
      while ((newline = lineBuffer.indexOf("\n")) >= 0) {
        onTextLine(lineBuffer.slice(0, newline).replace(/\r$/, ""));
        lineBuffer = lineBuffer.slice(newline + 1);
      }
    }
    if (Date.now() > deadline) {
      stream.destroy?.();
      const error = new Error("Validation step budget exceeded");
      error.code = "STEP_BUDGET";
      throw error;
    }
  }
  if (onTextLine && lineBuffer.trim()) onTextLine(lineBuffer.replace(/\r$/, ""));
  if (size !== entry.uncompressedSize) throw new Error(`Archive entry ${entry.name} size mismatch`);
  if (crc !== entry.crc) throw new Error(`Archive entry ${entry.name} CRC mismatch`);
  return { size, sha256: hash.digest("hex"), collected: keep ? Buffer.concat(collected) : null };
}

function parseJsonEntry(buffer, name) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error(`Archive entry ${name} is not valid JSON`);
  }
}

export function initialValidationState(archivePath) {
  return {
    kind: "archive-validation",
    archivePath,
    phase: "INIT", // INIT -> ENTRIES -> DONE | FAILED
    entryIndex: 0,
    entriesTotal: 0,
    entriesVerified: 0,
    totalBytes: 0,
    manifest: null,
    checksums: null,
    storageManifest: null,
    sql: { insertCounts: {}, declaredCounts: {}, tablesSeen: [] },
    report: null,
    error: null,
    heartbeatAt: new Date().toISOString(),
  };
}

async function initValidation(state, limits) {
  const { entries, archiveSize } = await parseCentralDirectory(state.archivePath);
  const { totalBytes } = assertEntrySafety(entries, limits);
  state.entriesTotal = entries.length;
  state.totalBytes = totalBytes;
  state.archiveSize = archiveSize;
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const manifestEntry = byName.get("manifest.json");
  const checksumsEntry = byName.get("checksums/sha256.json");
  const storageEntry = byName.get("configuration/storage-manifest.json");
  const manifest = parseJsonEntry(
    (await streamEntry(state.archivePath, manifestEntry, { keep: true, maxKeepBytes: limits.maxMetadataBytes })).collected,
    "manifest.json",
  );
  const checksums = parseJsonEntry(
    (await streamEntry(state.archivePath, checksumsEntry, { keep: true, maxKeepBytes: limits.maxMetadataBytes })).collected,
    "checksums/sha256.json",
  );
  const storageManifest = parseJsonEntry(
    (await streamEntry(state.archivePath, storageEntry, { keep: true, maxKeepBytes: limits.maxMetadataBytes })).collected,
    "configuration/storage-manifest.json",
  );
  if (![1, 2].includes(manifest?.formatVersion)) {
    throw new Error(`Unsupported backup format version: ${manifest?.formatVersion}`);
  }
  if (!manifest.database?.tableCounts || !manifest.storage) {
    throw new Error("Backup manifest is missing required database or storage metadata");
  }
  if (checksums?.algorithm !== "SHA-256" || !checksums.entries || typeof checksums.entries !== "object") {
    throw new Error("Checksum index is malformed");
  }
  // The checksum index must cover every entry except itself.
  const covered = new Set(Object.keys(checksums.entries));
  covered.delete("checksums/sha256.json");
  if (covered.size !== entries.length - 1) {
    throw new Error("Checksum index does not cover every archive entry except itself");
  }
  for (const entry of entries) {
    if (entry.name === "checksums/sha256.json") continue;
    if (!covered.has(entry.name)) throw new Error(`Missing checksum for archive entry ${entry.name}`);
  }
  for (const name of covered) {
    if (!byName.has(name)) throw new Error(`Checksum index names missing archive entry ${name}`);
    if (!isSafeEntryName(name)) throw new Error(`Checksum index contains an unsafe path: ${JSON.stringify(name)}`);
  }
  state.manifest = manifest;
  state.checksums = checksums;
  state.storageManifest = storageManifest;
  state.phase = "ENTRIES";
  state.entryIndex = 0;
}

// Validate one SQL line stream: exporter-shaped statements only, row
// counts collected for the manifest cross-check at the end.
function makeSqlLineValidator(state) {
  const allowedTables = Object.keys(state.manifest.database.tableCounts);
  const sourceDatabase = typeof state.manifest.database.name === "string"
    ? state.manifest.database.name
    : "source_db";
  let pendingCreate = null;
  const validateStatement = (statement) => {
    const sql = statement.trim();
    if (!sql) return;
    if (/`[^`]+`\s*\.\s*`/.test(sql)) {
      throw new Error("SQL contains a cross-database qualified name");
    }
    if (/\bDEFINER\b|\bTRIGGER\b|\bPROCEDURE\b|\bFUNCTION\b|\bEVENT\b|\bVIEW\b/i.test(sql)) {
      throw new Error("SQL contains a forbidden object definition");
    }
    if (!isAllowedRestoreStatement(sql, sourceDatabase, sourceDatabase, allowedTables)) {
      throw new Error(`SQL statement is not in the exporter allowlist: ${sql.slice(0, 80)}…`);
    }
    if (/^INSERT\s+INTO\b/i.test(sql)) {
      const parsed = parseRestoreInsert(sql);
      if (!parsed) throw new Error("Malformed INSERT in database SQL");
      state.sql.insertCounts[parsed.table] = (state.sql.insertCounts[parsed.table] ?? 0) + parsed.tupleCount;
    }
    if (/^CREATE\s+TABLE\b/i.test(sql)) {
      const match = /^CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+`((?:``|[^`])+)`/i.exec(sql);
      if (match) state.sql.tablesSeen.push(match[1].replaceAll("``", "`"));
    }
  };
  return (line) => {
    const trimmed = line.trim();
    if (pendingCreate !== null) {
      pendingCreate += `\n${line}`;
      if (trimmed.endsWith(";")) {
        validateStatement(pendingCreate);
        pendingCreate = null;
      }
      return;
    }
    if (!trimmed) return;
    const marker = /^-- BACKUP_TABLE_COUNT ([A-Za-z0-9_-]+) (\d+)$/.exec(trimmed);
    if (marker) {
      const table = Buffer.from(marker[1], "base64url").toString("utf8");
      if (table in state.sql.declaredCounts) throw new Error(`Duplicate row count declaration for ${table}`);
      state.sql.declaredCounts[table] = Number(marker[2]);
      if (!(table in state.sql.insertCounts)) state.sql.insertCounts[table] = 0;
      return;
    }
    if (trimmed.startsWith("--")) return;
    if (/^CREATE\s+TABLE\b/i.test(trimmed) && !trimmed.endsWith(";")) {
      pendingCreate = line;
      return;
    }
    validateStatement(line);
  };
}

function finalizeValidation(state, expectedSchemaFingerprint) {
  const manifest = state.manifest;
  const expectedCounts = manifest.database.tableCounts;
  const insertTables = Object.keys(state.sql.insertCounts);
  if (insertTables.length !== Object.keys(expectedCounts).length) {
    throw new Error("SQL dump table set does not match the manifest");
  }
  let totalRows = 0;
  for (const [table, counts] of Object.entries(expectedCounts)) {
    const dumped = state.sql.insertCounts[table] ?? 0;
    if (counts.source !== counts.exported || dumped !== counts.exported
      || state.sql.declaredCounts[table] !== counts.source) {
      throw new Error(`Database row count mismatch for ${table}: manifest=${counts.exported}, SQL=${dumped}`);
    }
    totalRows += dumped;
  }
  const fingerprint = manifest.database.schemaFingerprint ?? null;
  const compatible = expectedSchemaFingerprint
    ? fingerprint !== null && fingerprint === expectedSchemaFingerprint
    : null;
  state.report = {
    valid: true,
    formatVersion: manifest.formatVersion,
    createdAt: manifest.createdAt ?? null,
    sourceDatabase: manifest.database.name ?? null,
    sourceAppVersion: manifest.application?.version ?? null,
    schemaFingerprint: fingerprint,
    migrationHead: manifest.database.migrationHead ?? null,
    compatible,
    compatibilityNote: expectedSchemaFingerprint
      ? (compatible
        ? "Schema fingerprint matches this store."
        : fingerprint
          ? "Schema fingerprint does not match this store; restore must be refused or migrated."
          : "Archive has no schema fingerprint (format v1); compatibility must be proven by table/column comparison before restore.")
      : "No expected fingerprint supplied; compatibility not judged.",
    tableCount: Object.keys(expectedCounts).length,
    totalRows,
    fileCount: manifest.storage.fileCount ?? null,
    fileBytes: manifest.storage.totalBytes ?? null,
    entriesVerified: state.entriesVerified,
    totalBytes: state.totalBytes,
    archiveSize: state.archiveSize ?? null,
    integrityNote: "Checksums prove the archive was not corrupted or altered after creation. They do not prove who created it.",
  };
  state.phase = "DONE";
}

// Advance validation by one bounded step. Options:
// { budgetMs, expectedSchemaFingerprint, limits }
export async function stepValidation(state, { budgetMs = 40_000, expectedSchemaFingerprint = null, limits = VALIDATION_LIMITS } = {}) {
  const mergedLimits = { ...VALIDATION_LIMITS, ...limits };
  state.heartbeatAt = new Date().toISOString();
  if (state.phase === "DONE" || state.phase === "FAILED") return state;
  try {
    if (state.phase === "INIT") {
      await initValidation(state, mergedLimits);
      return state;
    }
    const { entries } = await parseCentralDirectory(state.archivePath);
    if (entries.length !== state.entriesTotal) {
      throw new Error("Archive changed during validation (entry count differs)");
    }
    const deadline = Date.now() + budgetMs;
    // Verify entries until the budget is spent; at least one per step.
    let verifiedThisStep = 0;
    while (state.entryIndex < entries.length) {
      const entry = entries[state.entryIndex];
      const isSql = SQL_ENTRY.test(entry.name);
      // SQL counts must not double-count if a step is replayed: snapshot
      // and restore on budget interruption or failure.
      const sqlSnapshot = isSql ? JSON.parse(JSON.stringify(state.sql)) : null;
      try {
        const result = await streamEntry(state.archivePath, entry, {
          onTextLine: isSql ? makeSqlLineValidator(state) : null,
          deadline: verifiedThisStep > 0 ? deadline : Infinity,
        });
        if (entry.name !== "checksums/sha256.json") {
          const expected = state.checksums.entries[entry.name];
          if (!expected || expected.sha256 !== result.sha256 || expected.size !== result.size) {
            throw new Error(`SHA-256 or size mismatch for ${entry.name}`);
          }
        }
      } catch (error) {
        if (sqlSnapshot) state.sql = sqlSnapshot;
        if (error?.code === "STEP_BUDGET") break;
        throw error;
      }
      state.entryIndex += 1;
      state.entriesVerified = state.entryIndex;
      verifiedThisStep += 1;
      if (Date.now() > deadline) break;
    }
    if (state.entryIndex >= entries.length) {
      finalizeValidation(state, expectedSchemaFingerprint);
    }
  } catch (error) {
    state.phase = "FAILED";
    state.error = error instanceof Error ? error.message : String(error);
    state.report = { valid: false, error: state.error };
  }
  state.heartbeatAt = new Date().toISOString();
  return state;
}

// One-shot wrapper for tests and CLI use. Throws on invalid archives.
export async function validateArchive(path, options = {}) {
  let state = initialValidationState(path);
  for (let i = 0; i < 100_000 && state.phase !== "DONE" && state.phase !== "FAILED"; i += 1) {
    state = await stepValidation(state, options);
  }
  if (state.phase !== "DONE") {
    throw new Error(state.error || "Archive validation failed");
  }
  return state.report;
}

// Read one entry's uncompressed data (used by restore for manifest, SQL
// parts and images). Verifies size and CRC; throws on damage.
export async function readZipEntry(path, entry) {
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(30);
    const { bytesRead } = await handle.read(header, 0, 30, entry.localHeaderOffset);
    if (bytesRead !== 30 || header.readUInt32LE(0) !== 0x04034b50) {
      throw new Error(`Archive entry ${entry.name} has a damaged local header`);
    }
    const nameLength = header.readUInt16LE(26);
    const extraLength = header.readUInt16LE(28);
    const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
    const compressed = Buffer.alloc(entry.compressedSize);
    let readTotal = 0;
    while (readTotal < compressed.length) {
      const read = await handle.read(compressed, readTotal, compressed.length - readTotal, dataStart + readTotal);
      if (!read.bytesRead) throw new Error(`Archive entry ${entry.name} is truncated`);
      readTotal += read.bytesRead;
    }
    let data;
    if (entry.method === 0) data = compressed;
    else if (entry.method === 8) data = inflateRawSync(compressed);
    else throw new Error(`Archive entry ${entry.name} uses unsupported compression method ${entry.method}`);
    if (data.length !== entry.uncompressedSize) throw new Error(`Archive entry ${entry.name} size mismatch`);
    if (crc32Update(0, data) !== entry.crc) throw new Error(`Archive entry ${entry.name} CRC mismatch`);
    return data;
  } finally {
    await handle.close().catch(() => {});
  }
}
