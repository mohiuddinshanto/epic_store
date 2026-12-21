import "dotenv/config";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import { discoverLocalFiles } from "./lib/backup-files.mjs";

const args = process.argv.slice(2);
const database = args.find(arg => arg.startsWith("--database="))?.slice("--database=".length);
if (!database) throw new Error("Usage: node scripts/test-backup-path-mapping.mjs --database=<name ending _test or _bench> --confirm-db=<name>");
const url = new URL(process.env.DATABASE_URL || ""); url.pathname = `/${database}`;
requireConfirmedDatabase(url.toString(), args, ["_test", "_bench"]);
assertDisposableTestDatabase(url.toString());
const root = await mkdtemp(join(tmpdir(), "backup-path-mapping-"));
const media = join(root, "configured"); const uploadRoot = join(root, "uploads");
try {
  const relativePaths = ["Products/\u09AC\u09BE\u0982\u09B2\u09BE item #1%.png", "nested folder/Space (test) [a].png", "UpperCase/Name.PNG"];
  for (const relative of relativePaths) { const path = join(media, ...relative.split("/")); await mkdir(dirname(path), { recursive: true }); await writeFile(path, `bytes:${relative}`); }
  const encoded = ["Products/%E0%A6%AC%E0%A6%BE%E0%A6%82%E0%A6%B2%E0%A6%BE%20item%20%231%25.png", "nested%20folder/Space%20(test)%20%5Ba%5D.png", "uppercase/name.png"];
  const references = encoded.map(value => `https://backup-path.invalid/uploads/${value}`);
  const blockedPath = join(media, "Blocked File.png"); await writeFile(blockedPath, "not readable");
  references.push("https://backup-path.invalid/uploads/Blocked%20File.png");
  const result = await discoverLocalFiles({ storageRow: { storageConfig: { provider: "local", folderPath: media, publicBaseUrl: "https://backup-path.invalid/uploads" } }, databaseReferences: new Set(references), uploadRoot, readStream(path) { if (path === blockedPath) throw new Error("injected read denial"); return createReadStream(path); } });
  assert.equal(result.storageManifest.missingCount, 1);
  assert.equal(result.storageManifest.unreadableCount, 1);
  assert.equal(result.storageManifest.warnings.length, 2);
  assert.ok(result.storageManifest.warnings.some(warning => warning.reason === "file could not be read"));
  assert.equal(result.files.length, 3);
  const observed = new Set(result.files.map(file => file.relativePath.toLowerCase()));
  for (const relative of relativePaths) assert.ok(observed.has(relative.toLowerCase()), `valid file was skipped: ${relative}`);
  console.log(JSON.stringify({ status: "PASS", validFiles: result.files.length, nested: true, bangla: true, spacesAndSpecialCharacters: true, caseInsensitiveReference: true, unreadableWarnings: result.storageManifest.unreadableCount, missingCount: result.storageManifest.missingCount, warningCount: result.storageManifest.warnings.length }));
} finally { await rm(root, { recursive: true, force: true }); }
