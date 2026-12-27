import "dotenv/config";
import mysql from "mysql2/promise";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { exportDatabaseSql } from "./lib/backup-sql.mjs";
import { discoverLocalFiles, parseDatabaseMediaReferences } from "./lib/backup-files.mjs";
import { S3StorageProvider } from "./lib/storage-provider.mjs";
import { createZipArchive, verifyBackupArchive } from "./lib/backup-archive.mjs";
import { verifyAndPublishBackup } from "./lib/backup-publication.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(name);
  if (index >= 0) return args[index + 1];
  const withEquals = args.find((arg) => arg.startsWith(`${name}=`));
  return withEquals?.slice(name.length + 1);
}

function usage() {
  throw new Error("Usage: node scripts/create-backup.mjs --confirm-db=<database> --out <folder> [--database=<database>]");
}

const outOption = option("--out");
if (!outOption) usage();
const configuredUrl = new URL(process.env.DATABASE_URL ?? "");
const databaseOverride = option("--database");
if (databaseOverride) {
  if (!/^[A-Za-z0-9_]+$/.test(databaseOverride)) throw new Error("Invalid database name");
  configuredUrl.pathname = `/${databaseOverride}`;
}
const target = requireConfirmedDatabase(configuredUrl.toString(), args);
const outDir = resolve(outOption);
const allowOverride = process.env.BACKUP_OUTPUT_ALLOW_IN_TREE === "1";
if (!allowOverride && (outDir === ROOT || outDir.startsWith(`${ROOT}${sep}`))) {
  const rel = outDir.slice(ROOT.length).toLowerCase();
  if (!rel.startsWith(`${sep}backups`.toLowerCase())) throw new Error("Backup output inside the repository is allowed only under the gitignored backups/ directory");
}

const controller = new AbortController();
let activeConnection;
let interrupted = false;
const onSignal = (signalName) => {
  if (interrupted) return;
  interrupted = true;
  controller.abort();
  activeConnection?.destroy();
  console.error(`[backup] interrupted by ${signalName}; cleaning partial output`);
};
process.once("SIGINT", () => onSignal("SIGINT"));
process.once("SIGTERM", () => onSignal("SIGTERM"));

const createdAt = new Date().toISOString();
const startedAtMonotonic = process.hrtime.bigint();
const compactStamp = createdAt.replace(/[-:]/g, "").replace(/\.\d{3}/, "").replace("T", "-").replace("Z", "Z");
const stem = `backup-${target.database}-${compactStamp}-${randomUUID().slice(0, 8)}`;
const finalPath = join(outDir, `${stem}.zip`);
const partialPath = join(outDir, `.${stem}.zip.partial`);
const failedPath = join(outDir, `${stem}.failed.json`);
let workspace;
let archivePath;
let tableCounts = {};
let storageManifest = null;
let peakRssBytes = process.memoryUsage().rss;
const baseRssBytes = peakRssBytes;
const stageRss = { startMiB: Number((baseRssBytes / 1024 / 1024).toFixed(1)) };
const markStage = (name) => { peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss); stageRss[name] = Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)); };
const memoryTimer = setInterval(() => { peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss); }, 100);
memoryTimer.unref();

try {
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  workspace = await mkdtemp(join(tmpdir(), "store-backup-"));
  activeConnection = await mysql.createConnection({
    host: decodeURIComponent(target.url.hostname),
    port: Number(target.url.port || 3306),
    user: decodeURIComponent(target.url.username),
    password: decodeURIComponent(target.url.password),
    database: target.database,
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

  const [unsupported] = await activeConnection.query("SELECT TABLE_NAME AS tableName, TABLE_TYPE AS tableType FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE <> 'BASE TABLE'");
  if (unsupported.length) throw new Error("Target schema contains views or non-base objects not supported by the Phase 1 exporter; refusing to skip them");

  const sqlPath = join(workspace, "database.sql");
  const databaseReferences = new Set();
  let storageRow = null;
  const databaseInfo = await exportDatabaseSql(activeConnection, target.database, sqlPath, {
    batchSize: 50,
    onRow(tableName, row) {
      if (tableName.toLowerCase() === "storeconfig" && row.id === "store-config-singleton") storageRow = row;
      parseDatabaseMediaReferences(row, databaseReferences);
    },
  });
  markStage("afterDatabaseExportMiB");
  tableCounts = databaseInfo.tableCounts;
  const sqlStat = await stat(sqlPath);
  databaseInfo.fileSize = sqlStat.size;

  const filesResult = await discoverLocalFiles({ storageRow, databaseReferences, includeRemote: true });
  storageManifest = filesResult.storageManifest;
  let backupFiles = [...filesResult.files];
  if (filesResult.storageConfig?.provider && filesResult.storageConfig.provider !== "local") {
    const provider = new S3StorageProvider(filesResult.storageConfig);
    try {
      let token;
      do {
        const page = await provider.list({ continuationToken: token });
        for (const object of page.objects) {
          const safeKey = object.key;
          const path = join(workspace, "remote", ...safeKey.split("/"));
          await mkdir(dirname(path), { recursive: true, mode: 0o700 });
          const hash = createHash("sha256"); let size = 0;
          const meter = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); size += chunk.length; callback(null, chunk); } });
          await pipeline(await provider.readStream(safeKey), meter, createWriteStream(path, { flags: "wx", mode: 0o600 }));
          const archiveKey = storageManifest.remote.prefix.replace(/^\/+|\/+$/g, "");
          backupFiles.push({ path, archivePath: `storage/s3/objects/${archiveKey}/${safeKey}`, size, sha256: hash.digest("hex"), modifiedAt: object.lastModified?.toISOString?.() || new Date(0).toISOString() });
          storageManifest.remote.objectCount += 1;
          storageManifest.remote.totalBytes += size;
        }
        token = page.nextToken;
      } while (token);
      const prefix = storageManifest.remote.prefix.replace(/\/$/, "");
      storageManifest.remote.archivePrefix = `storage/s3/objects/${prefix}`;
    } catch (error) {
      storageManifest.warnings.push({ rootId: null, path: "remote-storage", reason: `remote object backup failed: ${error instanceof Error ? error.message : "unknown error"}` });
      storageManifest.remote.included = false;
    } finally { await provider.close(); }
  }
  markStage("afterFileScanMiB");
  if (storageManifest.warnings.length) throw new Error(`Backup is incomplete: ${storageManifest.warnings.length} local or remote storage warning(s)`);
  if (controller.signal.aborted) throw new Error("Backup interrupted");

  const packageInfo = JSON.parse(await (await import("node:fs/promises")).readFile(join(ROOT, "package.json"), "utf8"));
  await createZipArchive({
    partialPath,
    finalPath,
    databasePath: sqlPath,
    databaseInfo,
    storageManifest,
    files: backupFiles,
    appVersion: packageInfo.version ?? "unversioned",
    createdAt,
    host: target.host,
    databaseName: target.database,
    signal: controller.signal,
  });
  markStage("afterArchiveWriteMiB");
  if (controller.signal.aborted) throw new Error("Backup interrupted");
  const verification = await verifyAndPublishBackup({
    partialPath,
    finalPath,
    verify: verifyBackupArchive,
    beforePublish: () => {
      if (controller.signal.aborted) throw new Error("Backup interrupted before publication");
    },
  });
  archivePath = finalPath;
  markStage("afterVerifyMiB");
  const archiveStat = await stat(finalPath);
  const result = {
    status: "SUCCESS",
    database: target.database,
    host: target.host,
    archive: finalPath,
    archiveBytes: archiveStat.size,
    databaseSqlBytes: databaseInfo.fileSize,
    tableCounts,
    totalRows: databaseInfo.totalRows,
    files: { count: storageManifest.fileCount, bytes: storageManifest.totalBytes, remoteCount: storageManifest.remote?.objectCount ?? 0, remoteBytes: storageManifest.remote?.totalBytes ?? 0, warnings: storageManifest.warnings.length, skippedTempFiles: storageManifest.skipped.tempFiles, skippedSymlinks: storageManifest.skipped.symlinks },
    candidateMediaReferences: databaseReferences.size,
    verifiedEntries: verification.archiveEntries,
    durationMs: Number((process.hrtime.bigint() - startedAtMonotonic) / 1_000_000n),
    baseRssMiB: Number((baseRssBytes / 1024 / 1024).toFixed(1)),
    peakRssMiB: Number((peakRssBytes / 1024 / 1024).toFixed(1)),
    peakRssDeltaMiB: Number(((peakRssBytes - baseRssBytes) / 1024 / 1024).toFixed(1)),
    stageRss,
  };
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  if (archivePath) await rm(archivePath, { force: true }).catch(() => {});
  await rm(partialPath, { force: true }).catch(() => {});
  const report = {
    status: "FAILED",
    database: target.database,
    host: target.host,
    failedAt: new Date().toISOString(),
    reason: interrupted ? "interrupted" : error instanceof Error ? error.message : "unknown failure",
    tableCounts,
    storageWarnings: storageManifest?.warnings ?? [],
    partialArchiveRemoved: true,
  };
  try { await writeFile(failedPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 }); } catch {}
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  clearInterval(memoryTimer);
  if (activeConnection) await activeConnection.end().catch(() => {});
  if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
  if (interrupted) process.exitCode = 130;
}
