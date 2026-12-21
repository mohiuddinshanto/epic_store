import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rm, statfs } from "node:fs/promises";
import { platform } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import yauzl from "yauzl";
import { LocalStorageProvider, S3StorageProvider } from "./storage-provider.mjs";

function validKey(value) {
  return typeof value === "string" && value.length > 0 && !value.includes("\\") && !value.includes("\0") && !value.split("/").some(part => !part || part === "." || part === "..");
}

export async function archiveStoragePlan(archivePath, verification, destinationKind) {
  const zip = await yauzl.openPromise(archivePath, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  const plan = [];
  const roots = new Set((verification.storageManifest.localRoots || []).map(root => root.id));
  const sourcePrefix = String(verification.storageManifest.remote?.prefix || "").replace(/^\/+|\/+$/g, "");
  try {
    for await (const entry of zip.eachEntry()) {
      let key; let sourceKind;
      if (entry.fileName.startsWith("storage/local/")) {
        const parts = entry.fileName.slice("storage/local/".length).split("/");
        if (!roots.has(parts[0])) throw new Error(`Unknown local storage root in archive: ${entry.fileName}`);
        key = parts.slice(1).join("/"); sourceKind = "local";
      } else if (entry.fileName.startsWith("storage/s3/objects/")) {
        const stored = entry.fileName.slice("storage/s3/objects/".length);
        if (!sourcePrefix || !stored.startsWith(`${sourcePrefix}/`)) throw new Error(`S3 object is outside the archived application prefix: ${entry.fileName}`);
        key = stored.slice(sourcePrefix.length + 1); sourceKind = "s3";
      } else continue;
      if (!validKey(key)) throw new Error(`Unsafe storage key in archive: ${entry.fileName}`);
      const destinationKey = destinationKind === "s3"
        ? (sourceKind === "s3" ? key : key.replace(/^products\//i, ""))
        : (sourceKind === "s3" ? `products/${key}` : key);
      if (!validKey(destinationKey)) throw new Error(`Unsafe mapped storage key: ${entry.fileName}`);
      const checksum = verification.checksumEntries?.[entry.fileName];
      if (!checksum) throw new Error(`Archive checksum missing for storage entry: ${entry.fileName}`);
      const localStageKey = destinationKind === "s3" && sourceKind === "s3" ? `products/${key}` : key;
      plan.push({ archivePath: entry.fileName, sourceKind, sourceKey: key, destinationKey, localStageKey, size: checksum.size, sha256: checksum.sha256 });
    }
  } finally { zip.close(); }
  const unique = new Map();
  for (const item of plan) {
    const previous = unique.get(item.destinationKey);
    if (previous && (previous.size !== item.size || previous.sha256 !== item.sha256)) throw new Error(`Archive maps different files to the same destination key: ${item.destinationKey}`);
    if (!previous) unique.set(item.destinationKey, item);
  }
  return [...unique.values()];
}

export function makeS3Destination({ endpoint, region, bucket, prefix, publicBaseUrl, pathStyle = true }, env = process.env) {
  const accessKeyId = env.S3_ACCESS_KEY_ID;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error("S3 destination credentials are missing; set S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY");
  if (!endpoint || !region || !bucket || !prefix) throw new Error("S3 destination requires --s3-endpoint, --s3-region, --s3-bucket, and --s3-prefix");
  const parsed = validatePublicBaseUrl(publicBaseUrl);
  return { provider: new S3StorageProvider({ endpoint, region, bucket, prefix, pathStyle, accessKeyId, secretAccessKey }), config: { provider: "hostinger-object-storage", endpoint, region, bucket, prefix, pathStyle, publicBaseUrl: parsed.toString().replace(/\/$/, ""), accessKeyId, secretAccessKey } };
}

export function validatePublicBaseUrl(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("--public-base-url is required when changing storage provider or public domain");
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("--public-base-url must be an absolute HTTP or HTTPS URL"); }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("--public-base-url must be HTTP(S) and cannot contain credentials, a query, or a fragment");
  return parsed;
}

export async function preflightStorageDestination(provider, plan, onConflict = "abort") {
  if (!["abort", "skip-identical", "overwrite"].includes(onConflict)) throw new Error("--on-conflict must be abort, skip-identical, or overwrite");
  const conflicts = []; let bytes = 0; let backupBytes = 0; const skip = new Set();
  for (const item of plan) {
    bytes += item.size;
    if (!await provider.exists(item.destinationKey)) continue;
    const current = await provider.verifyIntegrity(item.destinationKey, { size: item.size, sha256: item.sha256 });
    conflicts.push({ key: item.destinationKey, identical: current.valid });
    backupBytes += current.size || 0;
    if (onConflict === "abort") throw new Error(`Destination key collision: ${item.destinationKey}; pass --on-conflict=skip-identical or --on-conflict=overwrite`);
    if (onConflict === "skip-identical") {
      if (!current.valid) throw new Error(`Destination key conflicts with different content: ${item.destinationKey}`);
      skip.add(item.destinationKey);
    }
  }
  const probeKey = `.restore-probe-${randomBytes(12).toString("hex")}`;
  const rootExisted = provider.kind === "local" ? await import("node:fs/promises").then(({ stat }) => stat(provider.root).then(() => true, error => error.code === "ENOENT" ? false : Promise.reject(error))) : true;
  try {
    const probe = Buffer.from("store-app-restore-preflight");
    await provider.writeFromStream(probeKey, (async function* () { yield probe; })(), { size: probe.length, sha256: createHash("sha256").update(probe).digest("hex") });
    const checked = await provider.verifyIntegrity(probeKey, { size: probe.length, sha256: createHash("sha256").update(probe).digest("hex") });
    if (!checked.valid) throw new Error("Destination write preflight checksum failed");
  } finally {
    await provider.delete(probeKey).catch(error => { throw new Error(`Destination delete preflight failed: ${error.message}`); });
    if (!rootExisted && provider.kind === "local") await rm(provider.root, { recursive: true, force: true });
  }
  return { conflicts, skip, bytes, backupBytes };
}

export async function assertLocalFreeSpace(destination, requiredBytes) {
  let parent = resolve(destination);
  const { stat } = await import("node:fs/promises");
  while (true) {
    try { await stat(parent); break; } catch (error) { if (error.code !== "ENOENT") throw error; const next = dirname(parent); if (next === parent) throw error; parent = next; }
  }
  const info = await statfs(parent);
  const availableBytes = Number(info.bavail) * Number(info.bsize);
  if (availableBytes < requiredBytes) throw new Error(`Insufficient local disk space: need ${requiredBytes} bytes, have ${availableBytes}`);
  return availableBytes;
}

export async function extractPlannedObjects(archivePath, plan, destinationRoot, skipKeys = new Set()) {
  const zip = await yauzl.openPromise(archivePath, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  const byArchive = new Map(plan.map(item => [item.archivePath, item]));
  const staged = [];
  await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
  try {
    for await (const entry of zip.eachEntry()) {
      const item = byArchive.get(entry.fileName); if (!item) continue;
      const out = resolve(destinationRoot, ...item.localStageKey.split("/"));
      if (!out.startsWith(`${resolve(destinationRoot)}${sep}`)) throw new Error("Mapped storage path escaped staging root");
      await mkdir(dirname(out), { recursive: true, mode: 0o700 });
      const hash = createHash("sha256"); let size = 0;
      const meter = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); size += chunk.length; callback(null, chunk); } });
      await pipeline(await zip.openReadStreamPromise(entry), meter, createWriteStream(out, { flags: "wx", mode: 0o600 }));
      if (size !== item.size || hash.digest("hex") !== item.sha256) throw new Error(`Staged storage checksum mismatch: ${entry.fileName}`);
      staged.push({ ...item, path: out, skip: skipKeys.has(item.destinationKey) });
    }
  } finally { zip.close(); }
  if (staged.length !== plan.length) throw new Error(`Extracted ${staged.length} storage entries, expected ${plan.length}`);
  return staged;
}

export async function createStorageJournal(providerConfig, destinationKind, dataRoot = resolve("backups")) {
  const folder = join(resolve(dataRoot), "restore-journals", `restore-${Date.now()}-${randomBytes(8).toString("hex")}`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (platform() === "win32") {
    try {
      const who = execFileSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }).trim();
      const ownerSid = /^"[^"]+","([^"]+)"$/.exec(who)?.[1];
      if (!ownerSid || !/^S-1-\d(?:-\d+)+$/.test(ownerSid)) throw new Error("Could not resolve the current Windows user SID");
      execFileSync("icacls.exe", [folder, "/inheritance:r", "/grant:r", `*${ownerSid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw new Error(`Could not apply restrictive Windows ACLs to restore journal folder (${error.code || error.name})`);
    }
  }
  const path = join(folder, "journal.json");
  const provider = destinationKind === "s3"
    ? { endpoint: providerConfig.endpoint, region: providerConfig.region, bucket: providerConfig.bucket, prefix: providerConfig.prefix || "", pathStyle: providerConfig.pathStyle ?? true }
    : { root: providerConfig.root };
  const journal = { version: 1, destinationKind, provider, entries: [], state: "PREPARED" };
  await writeJournal(path, journal);
  return { path, folder, journal };
}

export async function journalStorageWrite(journalFile, journal, provider, item, staged, { overwrite = false } = {}) {
  const existing = await provider.exists(item.destinationKey);
  if (existing && !overwrite && !staged.skip) throw new Error(`Destination key appeared after preflight: ${item.destinationKey}`);
  if (staged.skip) {
    const current = await provider.verifyIntegrity(item.destinationKey, { size: item.size, sha256: item.sha256 });
    if (!existing || !current.valid) throw new Error(`Identical destination object changed after preflight: ${item.destinationKey}`);
  }
  let backupPath = null;
  let recordBackup;
  if (existing && overwrite) {
    const backupDir = join(dirname(journalFile), "objects"); await mkdir(backupDir, { recursive: true, mode: 0o700 });
    backupPath = join(backupDir, `${createHash("sha256").update(item.destinationKey).digest("hex")}.bak`);
    const backupHash = createHash("sha256"); let backupSize = 0;
    const meter = new Transform({ transform(chunk, _encoding, callback) { backupHash.update(chunk); backupSize += chunk.length; callback(null, chunk); } });
    await pipeline(await provider.readStream(item.destinationKey), meter, createWriteStream(backupPath, { flags: "wx", mode: 0o600 }));
    recordBackup = { size: backupSize, sha256: backupHash.digest("hex") };
  }
  const record = { key: item.destinationKey, existing, backupPath, ...(recordBackup || {}), status: "PLANNED" };
  journal.entries.push(record); await writeJournal(journalFile, journal);
  if (staged.skip) { record.status = "SKIPPED_IDENTICAL"; await writeJournal(journalFile, journal); return; }
  await provider.writeFromStream(item.destinationKey, createReadStream(staged.path), { size: item.size, sha256: item.sha256, overwrite });
  const verified = await provider.verifyIntegrity(item.destinationKey, { size: item.size, sha256: item.sha256 });
  if (!verified.valid) throw new Error(`Destination object verification failed: ${item.destinationKey}`);
  record.status = "WRITTEN"; await writeJournal(journalFile, journal);
}

export async function rollbackStorageJournal(journalFile, journal, provider) {
  const failures = [];
  for (const entry of [...journal.entries].reverse()) {
    try {
      if (entry.existing) {
        if (entry.backupPath) {
          await provider.writeFromStream(entry.key, createReadStream(entry.backupPath), { size: entry.size, sha256: entry.sha256, overwrite: true });
          const check = await provider.verifyIntegrity(entry.key, { size: entry.size, sha256: entry.sha256 });
          if (!check.valid) throw new Error("overwritten object could not be restored");
        }
      } else await provider.delete(entry.key);
    } catch (error) { failures.push(`${entry.key}: ${error.message}`); }
  }
  if (failures.length) throw new Error(`Storage rollback failed for ${failures.length} key(s)`);
  await rm(dirname(journalFile), { recursive: true, force: true });
}

async function writeJournal(path, journal) {
  const handle = await open(path, "w", 0o600);
  try { await handle.writeFile(`${JSON.stringify(journal)}\n`, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
}

export async function recoverStorageJournal(path, env = process.env) {
  const journal = JSON.parse(await (await import("node:fs/promises")).then(({ readFile }) => readFile(path, "utf8")));
  let provider;
  if (journal.destinationKind === "s3") {
    if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) throw new Error("S3 credentials are required to recover the restore journal");
    provider = new S3StorageProvider({ ...journal.provider, accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY });
  } else provider = new LocalStorageProvider(journal.provider.root);
  try { await rollbackStorageJournal(path, journal, provider); }
  finally { await provider.close(); }
}
