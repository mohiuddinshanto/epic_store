import { createHash, createDecipheriv } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { createReadStream } from "node:fs";

const isWithin = (root, path) => path === root || path.startsWith(`${root}${sep}`);
const posix = (value) => value.split(sep).join("/").replaceAll("\\", "/");
const TEMP_FILE = /(?:\.tmp|\.temp|\.part|\.upload|\.swp|~|\.crdownload)$/i;

function parseJsonValue(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

function decryptAppSetting(ciphertext) {
  const secret = process.env.APP_ENCRYPTION_KEY;
  if (!secret || secret.length < 32) throw new Error("APP_ENCRYPTION_KEY is required to inspect encrypted local-storage settings");
  const parts = String(ciphertext).split(".");
  if (parts.length !== 3) throw new Error("Stored storage configuration has an unsupported encrypted format");
  const [iv, tag, content] = parts.map((part) => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(secret.slice(0, 32)), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8");
  return JSON.parse(plain);
}

export function storageConfigFromRow(row) {
  const raw = parseJsonValue(row?.storageConfig);
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.encrypted === "string") return decryptAppSetting(raw.encrypted);
  return raw;
}

export function makeRootMappings(storageConfig, uploadRoot) {
  const roots = [{ path: resolve(uploadRoot), source: "UPLOADS_DIR", publicBaseUrl: null }];
  if (storageConfig?.provider === "local") {
    if (typeof storageConfig.folderPath !== "string" || !storageConfig.folderPath) throw new Error("Local storage configuration is missing folderPath");
    if (!isAbsoluteSetting(storageConfig.folderPath)) throw new Error("Local storage folderPath must be absolute");
    roots.push({ path: resolve(storageConfig.folderPath), source: "StoreConfig.storageConfig", publicBaseUrl: typeof storageConfig.publicBaseUrl === "string" ? storageConfig.publicBaseUrl : null });
  }

  const canonical = [];
  for (const root of roots.sort((a, b) => a.path.length - b.path.length)) {
    const parent = canonical.find((candidate) => isWithin(candidate.path, root.path));
    if (parent) {
      root.canonical = parent;
      root.prefix = posix(relative(parent.path, root.path));
    } else {
      root.id = `root-${String(canonical.length + 1).padStart(3, "0")}`;
      root.canonical = root;
      root.prefix = "";
      canonical.push(root);
    }
  }
  for (const root of roots) {
    root.canonicalId = root.canonical.id;
    root.archivePrefix = ["storage/local", root.canonical.id, root.prefix].filter(Boolean).join("/");
  }

  const mappings = [
    { baseUrl: "/uploads", root: roots.find((root) => root.source === "UPLOADS_DIR") },
  ];
  const configuredLocal = roots.find((root) => root.source === "StoreConfig.storageConfig");
  if (configuredLocal?.publicBaseUrl) mappings.push({ baseUrl: configuredLocal.publicBaseUrl, root: configuredLocal });
  return { roots, canonical, mappings: mappings.filter((mapping) => mapping.root) };
}

function isAbsoluteSetting(path) {
  return process.platform === "win32" ? /^[a-z]:[\\/]/i.test(path) || /^\\\\/.test(path) : path.startsWith("/");
}

function publicPath(value, mapping) {
  let parsed;
  try { parsed = new URL(value, "http://backup.local"); } catch { return null; }
  let base;
  try { base = new URL(mapping.baseUrl, "http://backup.local"); } catch { return null; }
  if (/^https?:/i.test(value) && !/^https?:/i.test(mapping.baseUrl)) return null;
  if (/^https?:/i.test(value) && /^https?:/i.test(mapping.baseUrl) && parsed.origin !== base.origin) return null;
  const basePath = base.pathname.replace(/\/+$/, "");
  if (parsed.pathname !== basePath && !parsed.pathname.startsWith(`${basePath}/`)) return null;
  const suffix = decodeURIComponent(parsed.pathname.slice(basePath.length).replace(/^\//, ""));
  return suffix ? suffix.split("/").join(sep) : null;
}

function collectStrings(value, output, depth = 0) {
  if (depth > 12 || value == null) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed) || /^[a-z]:[\\/]/i.test(trimmed) || trimmed.startsWith("\\\\")) output.add(trimmed);
    else if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try { collectStrings(JSON.parse(trimmed), output, depth + 1); } catch {}
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output, depth + 1);
  } else if (typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, output, depth + 1);
  }
}

export async function hashFile(path, readStream = createReadStream) {
  const hash = createHash("sha256");
  for await (const chunk of readStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function walkRoot(root, rootIndex, warnings, skipped, readStream = createReadStream) {
  let realRoot;
  try {
    const info = await lstat(root.path);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      warnings.push({ rootId: root.id, path: ".", reason: "root is not a regular directory" });
      return [];
    }
    realRoot = await realpath(root.path);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    warnings.push({ rootId: root.id, path: ".", reason: "root is unreadable" });
    return [];
  }

  const result = [];
  const visit = async (directory, relativeDir) => {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch {
      warnings.push({ rootId: root.id, path: posix(relativeDir || "."), reason: "directory is unreadable" });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relativePath = relativeDir ? join(relativeDir, entry.name) : entry.name;
      if (TEMP_FILE.test(entry.name)) { skipped.tempFiles += 1; continue; }
      const path = join(directory, entry.name);
      let info;
      try { info = await lstat(path); }
      catch {
        warnings.push({ rootId: root.id, path: posix(relativePath), reason: "file metadata is unreadable" });
        continue;
      }
      if (info.isSymbolicLink()) {
        skipped.symlinks += 1;
        warnings.push({ rootId: root.id, path: posix(relativePath), reason: "symbolic link skipped" });
        continue;
      }
      if (info.isDirectory()) { await visit(path, relativePath); continue; }
      if (!info.isFile()) { skipped.specialFiles += 1; continue; }
      let resolved;
      try { resolved = await realpath(path); }
      catch {
        warnings.push({ rootId: root.id, path: posix(relativePath), reason: "file is unreadable" });
        continue;
      }
      if (!isWithin(realRoot, resolved)) {
        warnings.push({ rootId: root.id, path: posix(relativePath), reason: "resolved path escapes allowed root" });
        continue;
      }
      try {
        const sha256 = await hashFile(path, readStream);
        result.push({ path, rootId: root.id, relativePath: posix(relativePath), archivePath: `${root.archivePrefix}/${posix(relativePath)}`, size: info.size, modifiedAt: info.mtime.toISOString(), sha256 });
      } catch {
        warnings.push({ rootId: root.id, path: posix(relativePath), reason: "file could not be read" });
      }
    }
  };
  await visit(realRoot, "");
  return result;
}

export async function discoverLocalFiles({ storageRow, databaseReferences, uploadRoot = process.env.UPLOADS_DIR || join(process.cwd(), "public", "uploads"), includeRemote = false, readStream = createReadStream }) {
  const storageConfig = storageConfigFromRow(storageRow);
  const roots = makeRootMappings(storageConfig, uploadRoot);
  const warnings = [];
  const skipped = { tempFiles: 0, symlinks: 0, specialFiles: 0 };
  const files = [];
  for (const root of roots.canonical) files.push(...await walkRoot(root, 0, warnings, skipped, readStream));

  const found = new Set(files.map((file) => `${file.rootId}/${file.relativePath}`.toLowerCase()));
  const missing = new Set();
  for (const reference of databaseReferences) {
    for (const mapping of roots.mappings) {
      const relativePath = publicPath(reference, mapping);
      if (!relativePath) continue;
      const canonicalRelative = posix(join(mapping.root.prefix, relativePath));
      const rootId = mapping.root.canonicalId;
      if (!found.has(`${rootId}/${canonicalRelative}`.toLowerCase())) missing.add(`${rootId}/${canonicalRelative}`);
    }
  }
  for (const item of missing) {
    const [rootId, ...pathParts] = item.split("/");
    warnings.push({ rootId, path: pathParts.join("/"), reason: "database media reference has no readable local file" });
  }

  const remote = storageConfig?.provider && storageConfig.provider !== "local"
    ? { provider: String(storageConfig.provider), endpoint: safeUrl(storageConfig.endpoint), region: storageConfig.region ?? null, bucket: storageConfig.bucket ?? null, prefix: String(storageConfig.prefix || "uploads/products/").replace(/^\/+|\/+$/g, "") + "/", publicBaseUrl: safeUrl(storageConfig.publicBaseUrl), included: includeRemote, objectCount: 0, totalBytes: 0 }
    : null;
  if (remote && !includeRemote) warnings.push({ rootId: null, path: "remote-storage", reason: "remote objects were not included in this backup" });

  const storageManifest = {
    formatVersion: 1,
    primaryProvider: storageConfig?.provider ?? "unconfigured",
    remote,
    localRoots: roots.roots.map((root) => ({ id: root.canonicalId, archivePrefix: root.archivePrefix, rootPrefix: root.prefix, source: root.source, publicBaseUrl: safeUrl(root.publicBaseUrl) })),
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    skipped,
    missingCount: missing.size,
    unreadableCount: warnings.filter((warning) => warning.reason.includes("unreadable") || warning.reason.includes("could not be read")).length,
    warnings,
  };
  return { files, storageManifest, storageConfig };
}

function safeUrl(value) {
  if (!value || typeof value !== "string") return null;
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return value.startsWith("/") ? value : null;
  }
}

export function parseDatabaseMediaReferences(row, output) {
  for (const value of Object.values(row)) collectStrings(value, output);
}

export function safeStorageSummary(storageConfig) {
  if (!storageConfig || typeof storageConfig !== "object") return { provider: "unconfigured" };
  return {
    provider: typeof storageConfig.provider === "string" ? storageConfig.provider : "unknown",
    endpoint: safeUrl(storageConfig.endpoint),
    region: typeof storageConfig.region === "string" ? storageConfig.region : null,
    bucket: typeof storageConfig.bucket === "string" ? storageConfig.bucket : null,
    prefix: storageConfig.provider === "hostinger-object-storage" ? "uploads/products/" : null,
    localConfigured: storageConfig.provider === "local",
  };
}
