import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { resolve } from "node:path";
import yauzl from "yauzl";
import yazl from "yazl";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";

const source = resolve(process.argv[2] || "");
const output = resolve(process.argv[3] || "");
if (!process.argv[2] || !process.argv[3]) throw new Error("Usage: node scripts/make-old-schema-fixture.mjs <verified-archive> <output.zip>");
const verified = await verifyBackupArchive(source);
const zip = await yauzl.openPromise(source, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
const entries = new Map();
try {
  for await (const entry of zip.eachEntry()) {
    const stream = await zip.openReadStreamPromise(entry);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    entries.set(entry.fileName, Buffer.concat(chunks));
  }
} finally { zip.close(); }
const originalManifest = verified.manifest;
const sql = Buffer.from("-- Older schema fixture intentionally has no application tables.\nCREATE DATABASE IF NOT EXISTS `old_fixture` CHARACTER SET `utf8mb4` COLLATE `utf8mb4_unicode_ci`;\nUSE `old_fixture`;\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET FOREIGN_KEY_CHECKS=1;\n", "utf8");
const manifest = structuredClone(originalManifest);
manifest.database.tableCounts = {};
manifest.database.totalRows = 0;
manifest.database.sqlBytes = sql.length;
entries.set("database/database.sql", sql);
const checksumEntries = {};
for (const [name, data] of entries) {
  if (name === "checksums/sha256.json") continue;
  checksumEntries[name] = { size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
}
const manifestBuffer = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
checksumEntries["manifest.json"] = { size: manifestBuffer.length, sha256: createHash("sha256").update(manifestBuffer).digest("hex") };
entries.set("manifest.json", manifestBuffer);
entries.set("checksums/sha256.json", Buffer.from(`${JSON.stringify({ algorithm: "SHA-256", entries: checksumEntries }, null, 2)}\n`, "utf8"));
const outputStream = createWriteStream(output, { flags: "wx" });
const complete = finished(outputStream);
const archive = new yazl.ZipFile(); archive.outputStream.pipe(outputStream);
for (const [name, data] of entries) archive.addBuffer(data, name, { compress: true });
archive.end({ forceZip64Format: true }); await complete;
const check = await verifyBackupArchive(output);
console.log(JSON.stringify({ status: "CREATED_VERIFIED_OLD_SCHEMA_FIXTURE", sourceDatabase: check.database, removedAllApplicationTables: true, archiveEntries: check.archiveEntries }, null, 2));
