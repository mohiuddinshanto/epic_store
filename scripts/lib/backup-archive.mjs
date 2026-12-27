import yazl from "yazl";
import yauzl from "yauzl";
import { createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { createInterface } from "node:readline";
import { countInsertRowsFromSqlLine } from "./backup-sql.mjs";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

function updateCrc(crc, buffer) {
  let value = crc ^ 0xffffffff;
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function safeEntryName(name) {
  return typeof name === "string" && name.length > 0 && !name.includes("\\") && !name.includes("\0") && !name.startsWith("/") && !/^[a-z]:/i.test(name) && !name.split("/").some((part) => part === ".." || part === "." || part === "");
}

function openZip(path) {
  return yauzl.openPromise(path, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true, decodeStrings: true });
}

async function readEntry(zip, entry) {
  return zip.openReadStreamPromise(entry);
}

async function consumeEntry(zip, entry, { keep = false, maxKeepBytes = 64 * 1024 * 1024, sqlCounts = null, declaredCounts = null } = {}) {
  const stream = await readEntry(zip, entry);
  const hash = createHash("sha256");
  let crc = 0;
  let bytes = 0;
  let collected = keep ? [] : null;
  let lineBuffer = "";
  let gcChunks = 0;
  const insertCounts = sqlCounts;
  for await (const rawChunk of stream) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    bytes += chunk.length;
    if (bytes > 50 * 1024 * 1024 * 1024) throw new Error(`Entry exceeds 50 GiB verification limit: ${entry.fileName}`);
    hash.update(chunk);
    crc = updateCrc(crc, chunk);
    if (keep) {
      if (bytes > maxKeepBytes) throw new Error(`Metadata entry exceeds verification limit: ${entry.fileName}`);
      collected.push(chunk);
    }
    if (insertCounts) {
      lineBuffer += chunk.toString("utf8");
      if (lineBuffer.length > 16 * 1024 * 1024 && !lineBuffer.includes("\n")) throw new Error("Database SQL contains an oversized line");
      let newline;
      while ((newline = lineBuffer.indexOf("\n")) >= 0) {
        const line = lineBuffer.slice(0, newline).replace(/\r$/, "");
        lineBuffer = lineBuffer.slice(newline + 1);
        const parsed = countInsertRowsFromSqlLine(line);
        if (parsed) {
          if (parsed.declared) {
            if (insertCounts.has(parsed.table)) throw new Error(`Duplicate row count declaration for ${parsed.table}`);
            insertCounts.set(parsed.table, 0);
            declaredCounts.set(parsed.table, parsed.expected);
          } else {
            if (!insertCounts.has(parsed.table)) throw new Error(`INSERT has no table count declaration for ${parsed.table}`);
            insertCounts.set(parsed.table, insertCounts.get(parsed.table) + parsed.count);
          }
        }
      }
    }
    if (insertCounts && typeof global.gc === "function" && ++gcChunks % 64 === 0) global.gc();
  }
  if (insertCounts && lineBuffer.trim()) {
    const parsed = countInsertRowsFromSqlLine(lineBuffer.trim());
    if (parsed) {
      if (parsed.declared) {
        if (insertCounts.has(parsed.table)) throw new Error(`Duplicate row count declaration for ${parsed.table}`);
        insertCounts.set(parsed.table, 0);
        declaredCounts.set(parsed.table, parsed.expected);
      } else {
        if (!insertCounts.has(parsed.table)) throw new Error(`INSERT has no table count declaration for ${parsed.table}`);
        insertCounts.set(parsed.table, insertCounts.get(parsed.table) + parsed.count);
      }
    }
  }
  const sha256 = hash.digest("hex");
  if (bytes !== entry.uncompressedSize) throw new Error(`Uncompressed size mismatch for ${entry.fileName}`);
  if (crc !== entry.crc32) throw new Error(`ZIP CRC mismatch for ${entry.fileName}`);
  return { size: bytes, sha256, data: keep ? Buffer.concat(collected) : null };
}

function assertManifestCounts(manifest, checksums, actualEntries, insertCounts, declaredCounts) {
  if (![1, 2].includes(manifest?.formatVersion)) throw new Error("Unsupported backup manifest version");
  if (!manifest.database || !manifest.database.tableCounts || !manifest.storage) throw new Error("Backup manifest is missing required database or storage metadata");
  const expectedNames = new Set(Object.keys(checksums.entries ?? {}));
  expectedNames.delete("checksums/sha256.json");
  if (expectedNames.size !== actualEntries.size - 1) throw new Error("Checksum index does not cover every archive entry except itself");
  for (const name of actualEntries.keys()) {
    if (name === "checksums/sha256.json") continue;
    if (!expectedNames.has(name)) throw new Error(`Missing checksum for archive entry ${name}`);
  }
  for (const [name, expected] of Object.entries(checksums.entries ?? {})) {
    const actual = actualEntries.get(name);
    if (!actual) throw new Error(`Checksum index names missing archive entry ${name}`);
    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) throw new Error(`SHA-256 or size mismatch for ${name}`);
  }

  const expectedCounts = manifest.database.tableCounts;
  if (Object.keys(expectedCounts).length !== insertCounts.size) throw new Error("SQL dump table count set does not match manifest");
  for (const [table, counts] of Object.entries(expectedCounts)) {
    const dumped = insertCounts.get(table) ?? 0;
    if (counts.source !== counts.exported || dumped !== counts.exported || declaredCounts.get(table) !== counts.source) throw new Error(`Database row count mismatch for ${table}: snapshot=${counts.source}, exported=${counts.exported}, SQL=${dumped}`);
  }

  const fileEntries = [...actualEntries.keys()].filter((name) => name.startsWith("storage/local/"));
  if (fileEntries.length !== manifest.storage.fileCount) throw new Error("Storage file count does not match manifest");
  const fileBytes = fileEntries.reduce((sum, name) => sum + actualEntries.get(name).size, 0);
  if (fileBytes !== manifest.storage.totalBytes) throw new Error("Storage byte total does not match manifest");
}

export async function verifyBackupArchive(path, limits = {}) {
  const maxEntries = limits.maxEntries ?? 100_000;
  const maxEntryBytes = limits.maxEntryBytes ?? 20 * 1024 * 1024 * 1024;
  const maxTotalBytes = limits.maxTotalBytes ?? 50 * 1024 * 1024 * 1024;
  const maxCompressionRatio = limits.maxCompressionRatio ?? 500;
  const zip = await openZip(path);
  const entries = new Map();
  const actualEntries = new Map();
  const insertCounts = new Map();
  const declaredCounts = new Map();
  let entryCount = 0;
  let totalUncompressedBytes = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      entryCount += 1;
      if (entryCount > maxEntries) throw new Error(`Archive contains too many entries (limit ${maxEntries})`);
      if (!safeEntryName(entry.fileName)) throw new Error(`Unsafe archive path: ${entry.fileName}`);
      if (entries.has(entry.fileName)) throw new Error(`Duplicate archive entry: ${entry.fileName}`);
      if (entry.uncompressedSize > maxEntryBytes) throw new Error(`Archive entry exceeds size limit: ${entry.fileName}`);
      totalUncompressedBytes += entry.uncompressedSize;
      if (totalUncompressedBytes > maxTotalBytes) throw new Error("Archive exceeds total uncompressed size limit");
      const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
      if ((unixMode & 0xf000) === 0xa000) throw new Error(`Archive contains a symbolic link: ${entry.fileName}`);
      if (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize / Math.max(1, entry.compressedSize) > maxCompressionRatio) throw new Error(`Archive entry compression ratio exceeds limit: ${entry.fileName}`);
      if (entry.isEncrypted()) throw new Error("Encrypted ZIP entries are not supported in Phase 1");
      if (!entry.canDecodeFileData()) throw new Error(`Unsupported compression method for ${entry.fileName}`);
      const keep = entry.fileName === "manifest.json" || entry.fileName === "checksums/sha256.json" || entry.fileName === "configuration/storage-manifest.json";
      const detail = await consumeEntry(zip, entry, { keep, sqlCounts: entry.fileName === "database/database.sql" || /^database\/part-\d+\.sql$/.test(entry.fileName) ? insertCounts : null, declaredCounts });
      entries.set(entry.fileName, detail.data);
      actualEntries.set(entry.fileName, { size: detail.size, sha256: detail.sha256 });
    }
  } finally {
    zip.close();
  }
  for (const required of ["manifest.json", "configuration/storage-manifest.json", "checksums/sha256.json"]) if (!entries.has(required)) throw new Error(`Required archive entry missing: ${required}`);
  const hasDatabaseSql = entries.has("database/database.sql")
    || [...entries.keys()].some((name) => /^database\/part-\d+\.sql$/.test(name));
  if (!hasDatabaseSql) throw new Error("Required archive entry missing: database SQL");

  let manifest;
  let checksums;
  let storageManifest;
  try {
    manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
    checksums = JSON.parse(entries.get("checksums/sha256.json").toString("utf8"));
    storageManifest = JSON.parse(entries.get("configuration/storage-manifest.json").toString("utf8"));
  } catch { throw new Error("Archive manifest or checksum index is invalid JSON"); }
  assertManifestCounts(manifest, checksums, actualEntries, insertCounts, declaredCounts);
  if (storageManifest.fileCount !== manifest.storage.fileCount || storageManifest.totalBytes !== manifest.storage.totalBytes) throw new Error("Storage manifest counts do not match backup manifest");
  if (storageManifest.remote?.included) {
    const remotePrefix = storageManifest.remote.archivePrefix;
    if (typeof remotePrefix !== "string" || !remotePrefix.startsWith("storage/s3/objects/")) throw new Error("Remote storage archive prefix is invalid");
    const remoteEntries = [...actualEntries.entries()].filter(([name]) => name.startsWith(`${remotePrefix}/`));
    const remoteBytes = remoteEntries.reduce((sum, [, detail]) => sum + detail.size, 0);
    if (remoteEntries.length !== storageManifest.remote.objectCount || remoteBytes !== storageManifest.remote.totalBytes) throw new Error("Remote storage object counts do not match the archive entries");
  }
  if (manifest.database.totalRows !== Object.values(manifest.database.tableCounts).reduce((sum, counts) => sum + counts.exported, 0)) throw new Error("Database total row count does not match table counts");
  return {
    status: "VERIFIED",
    database: manifest.database.name,
    engineVersion: manifest.database.engineVersion,
    tableCount: Object.keys(manifest.database.tableCounts).length,
    totalRows: Object.values(manifest.database.tableCounts).reduce((sum, count) => sum + count.exported, 0),
    fileCount: manifest.storage.fileCount,
    fileBytes: manifest.storage.totalBytes,
    warningCount: manifest.storage.warningCount,
    archiveEntries: entryCount,
    manifest,
    storageManifest,
    checksumEntries: checksums.entries,
    totalUncompressedBytes,
  };
}

export async function createZipArchive({ partialPath, finalPath, databasePath, databaseInfo, storageManifest, files, appVersion, createdAt, host, databaseName, signal }) {
  const output = createWriteStream(partialPath, { flags: "wx", mode: 0o600 });
  const archive = new yazl.ZipFile();
  const completion = finished(output);
  const archiveOutputCompletion = finished(archive.outputStream);
  const abort = () => {
    const error = new Error("Backup interrupted");
    archive.outputStream.destroy(error);
    output.destroy(error);
  };
  signal?.addEventListener("abort", abort, { once: true });
  archive.outputStream.pipe(output);
  archive.addFile(databasePath, "database/database.sql", { compress: true, compressionLevel: 6, mode: 0o600 });
  const storageBuffer = Buffer.from(`${JSON.stringify(storageManifest, null, 2)}\n`, "utf8");
  archive.addBuffer(storageBuffer, "configuration/storage-manifest.json", { compress: true, compressionLevel: 6, mode: 0o600 });
  for (const file of files) archive.addFile(file.path, file.archivePath, { compress: true, compressionLevel: 6, mtime: new Date(file.modifiedAt), mode: 0o600 });

  const payloadEntries = {
    "database/database.sql": { size: databaseInfo.fileSize, sha256: databaseInfo.sha256 },
    "configuration/storage-manifest.json": { size: storageBuffer.length, sha256: createHash("sha256").update(storageBuffer).digest("hex") },
  };
  for (const file of files) payloadEntries[file.archivePath] = { size: file.size, sha256: file.sha256 };
  const manifest = {
    formatVersion: 1,
    application: { name: "store-app", version: appVersion },
    createdAt,
    database: { name: databaseName, host, engineVersion: databaseInfo.schema.engineVersion, defaultCharset: databaseInfo.schema.defaultCharset, defaultCollation: databaseInfo.schema.defaultCollation, tableCounts: databaseInfo.tableCounts, totalRows: databaseInfo.totalRows, sqlBytes: databaseInfo.fileSize },
    storage: { provider: storageManifest.primaryProvider, fileCount: storageManifest.fileCount, totalBytes: storageManifest.totalBytes, warningCount: storageManifest.warnings.length, missingCount: storageManifest.missingCount, unreadableCount: storageManifest.unreadableCount, remoteIncluded: Boolean(storageManifest.remote?.included) },
    checksums: { algorithm: "SHA-256", path: "checksums/sha256.json", entryCount: Object.keys(payloadEntries).length + 1, selfHash: "checksums/sha256.json is protected by ZIP CRC; a file cannot contain its own SHA-256" },
  };
  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  payloadEntries["manifest.json"] = { size: manifestBuffer.length, sha256: createHash("sha256").update(manifestBuffer).digest("hex") };
  const checksumsBuffer = Buffer.from(`${JSON.stringify({ algorithm: "SHA-256", entries: payloadEntries }, null, 2)}\n`, "utf8");
  archive.addBuffer(manifestBuffer, "manifest.json", { compress: true, compressionLevel: 6, mode: 0o600 });
  archive.addBuffer(checksumsBuffer, "checksums/sha256.json", { compress: true, compressionLevel: 6, mode: 0o600 });

  try {
    if (signal?.aborted) abort();
    archive.end({ forceZip64Format: true });
    await Promise.all([archiveOutputCompletion, completion]);
  } catch (error) {
    archive.outputStream.destroy();
    output.destroy();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
  return { manifest, checksumEntryCount: Object.keys(payloadEntries).length, finalPath };
}
