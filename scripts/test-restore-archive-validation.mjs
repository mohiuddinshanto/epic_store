import "dotenv/config";
import { createWriteStream } from "node:fs";
import { copyFile, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import yazl from "yazl";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";
import { isSafeStorageKey } from "./lib/restore-storage.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const validArchive = process.argv[2];
if (!validArchive) throw new Error("Usage: node scripts/test-restore-archive-validation.mjs <verified-archive.zip>");
const workspace = await mkdtemp(join(tmpdir(), "restore-archive-security-"));
async function makeZip(name, items) {
  const path = join(workspace, name);
  const output = createWriteStream(path, { flags: "wx" });
  const complete = finished(output);
  const zip = new yazl.ZipFile();
  zip.outputStream.pipe(output);
  for (const item of items) zip.addBuffer(item.data, item.name, item.options || {});
  zip.end({ forceZip64Format: true });
  await complete;
  return path;
}
async function mustReject(name, callback) {
  try { await callback(); throw new Error(`${name} archive was accepted`); }
  catch (error) { if (error.message === `${name} archive was accepted`) throw error; }
}
try {
  const pathCases = ["../escape", "/absolute", "C:/drive", "storage\\local\\escape", "//server/share", "\\\\server\\share"];
  for (let i = 0; i < pathCases.length; i += 1) {
    const evilName = pathCases[i];
    const benignName = "x".repeat(Buffer.byteLength(evilName));
    const archive = await makeZip(`path-${i}.zip`, [{ name: benignName, data: Buffer.from("unrelated payload") }]);
    const bytes = await readFile(archive); const from = Buffer.from(benignName); const to = Buffer.from(evilName);
    for (let offset = 0; (offset = bytes.indexOf(from, offset)) >= 0; offset += to.length) to.copy(bytes, offset);
    await writeFile(archive, bytes);
    await mustReject(pathCases[i], () => verifyBackupArchive(archive));
  }
  assert.equal(isSafeStorageKey("%2e%2e/escape"), true, "URL-encoded text stays a literal path component in ZIP extraction");
  assert.equal(isSafeStorageKey("../escape"), false, "literal parent traversal is rejected");
  const symlink = await makeZip("symlink.zip", [{ name: "link", data: Buffer.from("outside"), options: { mode: 0o120777 } }]);
  await mustReject("symlink", () => verifyBackupArchive(symlink));
  const bomb = await makeZip("bomb.zip", [{ name: "payload", data: Buffer.alloc(2 * 1024 * 1024) }]);
  await mustReject("compression-ratio", () => verifyBackupArchive(bomb));
  await mustReject("entry-count-limit", () => verifyBackupArchive(validArchive, { maxEntries: 1 }));
  await mustReject("entry-size-limit", () => verifyBackupArchive(validArchive, { maxEntryBytes: 1024 }));
  const minimalEntries = [
    { name: "manifest.json", data: Buffer.from(JSON.stringify({ formatVersion: 99, database: { tableCounts: {} }, storage: {} })) },
    { name: "database/database.sql", data: Buffer.alloc(0) },
    { name: "configuration/storage-manifest.json", data: Buffer.from("{}") },
  ];
  const missingChecksum = await makeZip("missing-checksum.zip", minimalEntries);
  await mustReject("missing-checksum", () => verifyBackupArchive(missingChecksum));
  const wrongFormat = await makeZip("wrong-format.zip", [...minimalEntries, { name: "checksums/sha256.json", data: Buffer.from('{"algorithm":"SHA-256","entries":{}}') }]);
  await mustReject("wrong-format-version", () => verifyBackupArchive(wrongFormat));
  const corrupt = join(workspace, "corrupt.zip");
  await copyFile(validArchive, corrupt);
  const handle = await open(corrupt, "r+");
  try { const byte = Buffer.alloc(1); await handle.read(byte, 0, 1, 0); byte[0] ^= 1; await handle.write(byte, 0, 1, 0); } finally { await handle.close(); }
  await mustReject("corrupt", () => verifyBackupArchive(corrupt));
  console.log(JSON.stringify({ status: "PASS", rejected: [...pathCases, "symlink", "compression-ratio", "entry-count-limit", "entry-size-limit", "missing-checksum", "wrong-format-version", "corrupt"], encodedTraversal: "accepted only as literal text; no URL decoding in extraction key mapping" }, null, 2));
} finally { await rm(workspace, { recursive: true, force: true }); }
