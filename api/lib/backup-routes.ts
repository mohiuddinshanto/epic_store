import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { prisma } from "./prisma.js";
import { rateLimit } from "./rate-limit.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const ROOT = process.cwd();

function getBackupDir(): string {
  return resolve(process.env.BACKUP_DIR || join(ROOT, "backups"));
}

function getAllowedRoots(): string[] {
  return [
    resolve(process.env.UPLOADS_DIR || join(ROOT, "public", "uploads")),
    ...(process.env.RESTORE_ALLOWED_ROOTS || "").split(";").filter(Boolean).map(p => resolve(p)),
  ];
}

function isSafeArchiveName(name: string): boolean {
  if (!name || typeof name !== "string") return false;
  if (name.includes("/") || name.includes("\\") || name.includes("..") || name.includes("\0")) return false;
  if (basename(name) !== name) return false;
  return /^[A-Za-z0-9._-]+\.(zip|zip\.enc)$/i.test(name);
}

function resolveSafeArchivePath(name: string): string | null {
  if (!isSafeArchiveName(name)) return null;
  const backupDir = getBackupDir();
  const full = resolve(backupDir, name);
  if (!full.startsWith(`${backupDir}${sep}`)) return null;
  return full;
}

function isAllowedDestination(dest: string): boolean {
  if (!dest || typeof dest !== "string") return false;
  if (!/^[A-Za-z]:[\\/]|^\\\\|^\//.test(dest)) return false;
  const resolved = resolve(dest);
  return getAllowedRoots().some(root => resolved === root || resolved.startsWith(`${root}${sep}`));
}

function databaseNameFromUrl(): string {
  try {
    return decodeURIComponent(new URL(process.env.DATABASE_URL || "").pathname.replace(/^\//, ""));
  } catch {
    return "";
  }
}

function redactSecrets(text: string, extras: string[] = []): string {
  let out = String(text ?? "");
  const secrets = [
    process.env.APP_ENCRYPTION_KEY,
    process.env.SETTINGS_ENC_KEY,
    process.env.VAPID_PRIVATE_KEY,
    process.env.S3_ACCESS_KEY_ID,
    process.env.S3_SECRET_ACCESS_KEY,
    ...extras,
  ];
  try {
    const pw = decodeURIComponent(new URL(process.env.DATABASE_URL || "").password);
    if (pw) secrets.push(pw);
  } catch {
    // ignore
  }
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.replaceAll(s, "[redacted]");
  }
  return out;
}

function serializeJob(job: {
  id: string;
  type: string;
  status: string;
  phase: string;
  progress: number;
  archiveName: string | null;
  archiveSize: bigint | null;
  encrypted: boolean;
  storageType: string | null;
  databaseName: string | null;
  actorId: string | null;
  actorEmail: string | null;
  summary: unknown;
  errorMessage: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    archiveName: job.archiveName,
    archiveSize: job.archiveSize !== null ? Number(job.archiveSize) : null,
    encrypted: job.encrypted,
    storageType: job.storageType,
    databaseName: job.databaseName,
    actorId: job.actorId,
    actorEmail: job.actorEmail,
    summary: job.summary,
    errorMessage: job.errorMessage,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

let activeWorkerLock = false;

export async function recoverStaleBackupJobs(): Promise<number> {
  try {
    const stale = await prisma.backupJob.findMany({
      where: { status: { in: ["QUEUED", "RUNNING"] } },
      select: { id: true, tempPath: true },
    });
    for (const job of stale) {
      if (job.tempPath) {
        const safeTemp = resolve(job.tempPath);
        const backupDir = getBackupDir();
        const tmpRoot = resolve(tmpdir());
        if (safeTemp.startsWith(`${backupDir}${sep}`) || safeTemp.startsWith(`${tmpRoot}${sep}`)) {
          await rm(safeTemp, { recursive: true, force: true }).catch(() => {});
        }
      }
      await prisma.backupJob.update({
        where: { id: job.id },
        data: {
          status: "INTERRUPTED",
          phase: "INTERRUPTED",
          errorMessage: "Server restarted while this job was active; partial temp files were cleaned.",
          completedAt: new Date(),
        },
      });
    }
    if (stale.length) {
      console.info(`[backup-jobs] marked ${stale.length} stale job(s) as INTERRUPTED`);
    }
    return stale.length;
  } catch {
    // Table may not exist on unmigrated DBs; do not crash startup
    return 0;
  }
}

async function hasActiveJob(): Promise<boolean> {
  if (activeWorkerLock) return true;
  const count = await prisma.backupJob.count({ where: { status: { in: ["QUEUED", "RUNNING"] } } });
  return count > 0;
}

const createBackupSchema = z.object({
  passphrase: z.string().min(8).max(256).optional().or(z.literal("")),
});

const validateSchema = z.object({
  archiveName: z.string().min(1).max(255),
  passphrase: z.string().max(256).optional(),
  storageDest: z.enum(["local", "s3"]).optional().default("local"),
  filesDest: z.string().max(500).optional(),
  publicBaseUrl: z.string().max(500).optional(),
  onConflict: z.enum(["abort", "skip-identical", "overwrite"]).optional().default("skip-identical"),
  s3Endpoint: z.string().max(500).optional(),
  s3Region: z.string().max(100).optional(),
  s3Bucket: z.string().max(120).optional(),
  s3Prefix: z.string().max(255).optional(),
});

const restoreSchema = validateSchema.extend({
  confirmation: z.string().min(1).max(128),
  oldBaseUrl: z.string().max(500).optional(),
  oldAppEncryptionKey: z.string().max(512).optional(),
  oldSettingsEncKey: z.string().max(512).optional(),
  s3AccessKeyId: z.string().max(256).optional(),
  s3SecretAccessKey: z.string().max(256).optional(),
  vapidChanged: z.boolean().optional(),
});

export function registerBackupRoutes(
  app: Express,
  recordActivity: (req: Request, action: string, entityType: string, entityId?: string, before?: unknown, after?: unknown) => Promise<void>,
) {
  const readLimiter = rateLimit({
    windowMs: 60_000,
    max: 60,
    keyGenerator: req => req.user?.id || req.ip || "anon",
    message: "Too many backup requests. Please wait a minute.",
  });
  const writeLimiter = rateLimit({
    windowMs: 60_000,
    max: Number(process.env.BACKUP_RATE_LIMIT_MAX || 10),
    keyGenerator: req => req.user?.id || req.ip || "anon",
    message: "Too many backup actions. Please slow down and try again.",
  });

  // List backup archives and recent jobs
  app.get("/api/admin/backups", requireAuth, requireRole("ADMIN"), readLimiter, async (_req, res) => {
    const backupDir = getBackupDir();
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    const entries = await readdir(backupDir, { withFileTypes: true }).catch(() => []);
    const archives = [];
    for (const entry of entries) {
      if (!entry.isFile() || !isSafeArchiveName(entry.name)) continue;
      const fullPath = join(backupDir, entry.name);
      const info = await stat(fullPath).catch(() => null);
      if (!info) continue;
      archives.push({
        name: entry.name,
        size: info.size,
        createdAt: info.mtime.toISOString(),
        encrypted: entry.name.toLowerCase().endsWith(".zip.enc"),
      });
    }
    archives.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const jobs = await prisma.backupJob.findMany({ orderBy: { createdAt: "desc" }, take: 25 });
    res.json({
      archives,
      jobs: jobs.map(serializeJob),
      allowedRoots: getAllowedRoots(),
      databaseName: databaseNameFromUrl(),
      largeArchiveHint: "For very large archives (above 100 MB), place them directly in the server backup directory instead of uploading via browser.",
    });
  });

  // Job status lookup
  app.get("/api/admin/backups/jobs/:id", requireAuth, requireRole("ADMIN"), readLimiter, async (req, res) => {
    const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
    if (!job) return res.status(404).json({ error: "Backup job not found" });
    res.json(serializeJob(job));
  });

  // Archive details
  app.get("/api/admin/backups/:name", requireAuth, requireRole("ADMIN"), readLimiter, async (req, res) => {
    const name = String(req.params.name);
    const fullPath = resolveSafeArchivePath(name);
    if (!fullPath) return res.status(400).json({ error: "Invalid archive name" });
    const info = await stat(fullPath).catch(() => null);
    if (!info || !info.isFile()) return res.status(404).json({ error: "Backup archive not found" });
    const job = await prisma.backupJob.findFirst({ where: { archiveName: name }, orderBy: { createdAt: "desc" } });
    res.json({
      name,
      size: info.size,
      createdAt: info.mtime.toISOString(),
      encrypted: name.toLowerCase().endsWith(".zip.enc"),
      integrity: job?.status === "COMPLETED" ? "VERIFIED" : "UNVERIFIED",
      job: job ? serializeJob(job) : null,
    });
  });

  // Authenticated streaming download
  app.get("/api/admin/backups/:name/download", requireAuth, requireRole("ADMIN"), readLimiter, async (req, res) => {
    const name = String(req.params.name);
    const fullPath = resolveSafeArchivePath(name);
    if (!fullPath) return res.status(400).json({ error: "Invalid archive name" });
    const info = await stat(fullPath).catch(() => null);
    if (!info || !info.isFile()) return res.status(404).json({ error: "Backup archive not found" });

    await recordActivity(req, "BACKUP_DOWNLOAD", "Backup", name, null, { size: info.size });
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("Content-Length", String(info.size));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const stream = createReadStream(fullPath);
    stream.on("error", () => { if (!res.headersSent) res.status(500).end(); });
    stream.pipe(res);
  });

  // Delete backup archive
  app.delete("/api/admin/backups/:name", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const name = String(req.params.name);
    const fullPath = resolveSafeArchivePath(name);
    if (!fullPath) return res.status(400).json({ error: "Invalid archive name" });
    if (!existsSync(fullPath)) return res.status(404).json({ error: "Backup archive not found" });
    await rm(fullPath, { force: true });
    await recordActivity(req, "BACKUP_DELETE", "Backup", name, null, { deleted: true });
    res.json({ ok: true, deleted: name });
  });

  // Create full backup (async background worker, single-job lock)
  app.post("/api/admin/backups", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const parsed = createBackupSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid backup options (passphrase must be at least 8 characters if provided)" });
    if (await hasActiveJob()) {
      return res.status(409).json({ error: "Another backup or restore job is already running. Please wait until it finishes." });
    }
    const dbName = databaseNameFromUrl();
    if (!dbName) return res.status(500).json({ error: "Database name is not configured" });
    const passphrase = parsed.data.passphrase || "";
    const encryptOutput = passphrase.length > 0;
    const backupDir = getBackupDir();
    await mkdir(backupDir, { recursive: true, mode: 0o700 });

    activeWorkerLock = true;
    const job = await prisma.backupJob.create({
      data: {
        type: "BACKUP",
        status: "RUNNING",
        phase: "STARTING",
        progress: 10,
        encrypted: encryptOutput,
        databaseName: dbName,
        actorId: req.user?.id ?? null,
        actorEmail: req.user?.email ?? null,
        startedAt: new Date(),
      },
    });
    await recordActivity(req, "BACKUP_START", "Backup", job.id, null, { encrypted: encryptOutput, database: dbName });
    res.status(202).json(serializeJob(job));

    // Background execution without blocking HTTP request
    void (async () => {
      let partialArchive: string | null = null;
      let encryptedPath: string | null = null;
      try {
        await prisma.backupJob.update({ where: { id: job.id }, data: { phase: "EXPORTING_DATABASE", progress: 30 } });
        const proc = spawn(
          process.execPath,
          ["--max-old-space-size=64", "--expose-gc", join(ROOT, "scripts", "create-backup.mjs"), `--confirm-db=${dbName}`, "--out", backupDir, `--database=${dbName}`],
          { cwd: ROOT, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = ""; let stderr = "";
        proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
        proc.stdout.on("data", c => { stdout += c; });
        proc.stderr.on("data", c => { stderr += c; });
        const exit = await new Promise<{ code: number | null }>((resolveRun, rejectRun) => {
          proc.once("error", rejectRun);
          proc.once("close", code => resolveRun({ code }));
        });
        if (exit.code !== 0) {
          throw new Error(redactSecrets(stderr.slice(-500) || stdout.slice(-500) || "Backup process failed", [passphrase]));
        }
        const jsonMatch = [...stdout.matchAll(/\n\{/g)].at(-1);
        const result = jsonMatch ? JSON.parse(stdout.slice(jsonMatch.index! + 1)) : JSON.parse(stdout.trim());
        partialArchive = result.archive;
        let finalName = basename(result.archive);
        let finalSize = BigInt((await stat(result.archive)).size);

        if (encryptOutput) {
          await prisma.backupJob.update({ where: { id: job.id }, data: { phase: "ENCRYPTING_ARCHIVE", progress: 80, tempPath: result.archive } });
          const encModuleUrl = (await import("node:url")).pathToFileURL(join(ROOT, "scripts", "lib", "archive-encryption.mjs")).href;
          const { encryptArchiveFile } = await import(encModuleUrl);
          encryptedPath = `${result.archive}.enc`;
          await encryptArchiveFile(result.archive, encryptedPath, passphrase);
          await rm(result.archive, { force: true });
          partialArchive = null;
          finalName = basename(encryptedPath);
          finalSize = BigInt((await stat(encryptedPath)).size);
        }

        await prisma.backupJob.update({
          where: { id: job.id },
          data: {
            status: "COMPLETED",
            phase: "COMPLETED",
            progress: 100,
            archiveName: finalName,
            archiveSize: finalSize,
            storageType: result.storageProvider || "local",
            tempPath: null,
            summary: {
              rows: result.totalRows ?? null,
              tables: result.tableCounts ? Object.keys(result.tableCounts).length : null,
              files: result.files?.count ?? null,
              encrypted: encryptOutput,
              peakRssMiB: result.peakRssMiB ?? null,
              durationMs: result.durationMs ?? null,
            },
            completedAt: new Date(),
          },
        });
        await recordActivity(req, "BACKUP_COMPLETE", "Backup", job.id, null, { archiveName: finalName, encrypted: encryptOutput, size: Number(finalSize) });
      } catch (err) {
        if (partialArchive) await rm(partialArchive, { force: true }).catch(() => {});
        if (encryptedPath) await rm(encryptedPath, { force: true }).catch(() => {});
        const msg = redactSecrets(err instanceof Error ? err.message : "Backup failed", [passphrase]).slice(0, 1000);
        await prisma.backupJob.update({
          where: { id: job.id },
          data: { status: "FAILED", phase: "FAILED", errorMessage: msg, tempPath: null, completedAt: new Date() },
        }).catch(() => {});
        await recordActivity(req, "BACKUP_FAILED", "Backup", job.id, null, { error: msg }).catch(() => {});
      } finally {
        activeWorkerLock = false;
      }
    })();
  });

  // Validate / dry-run restore
  app.post("/api/admin/backups/validate", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const parsed = validateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid validation request", issues: parsed.error.flatten() });
    const archivePath = resolveSafeArchivePath(parsed.data.archiveName);
    if (!archivePath) return res.status(400).json({ error: "Invalid archive name" });
    if (!existsSync(archivePath)) return res.status(404).json({ error: "Backup archive not found" });
    if (parsed.data.filesDest && !isAllowedDestination(parsed.data.filesDest)) {
      return res.status(400).json({ error: "Destination folder is outside the configured allow-list" });
    }
    const dbName = databaseNameFromUrl();
    const isEnc = archivePath.toLowerCase().endsWith(".zip.enc");
    let decryptedTemp: string | null = null;
    try {
      let targetZip = archivePath;
      if (isEnc) {
        if (!parsed.data.passphrase) return res.status(400).json({ error: "Passphrase is required to validate an encrypted backup archive" });
        const encModuleUrl = (await import("node:url")).pathToFileURL(join(ROOT, "scripts", "lib", "archive-encryption.mjs")).href;
        const { decryptArchiveFile } = await import(encModuleUrl);
        decryptedTemp = join(tmpdir(), `backup-val-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`);
        await decryptArchiveFile(archivePath, decryptedTemp, parsed.data.passphrase);
        targetZip = decryptedTemp;
      }
      const filesDest = parsed.data.filesDest || resolve(process.env.UPLOADS_DIR || join(ROOT, "public", "uploads"));
      const cliArgs = [
        join(ROOT, "scripts", "restore-backup.mjs"),
        "--archive", targetZip,
        `--confirm-db=${dbName}`,
        `--storage-dest=${parsed.data.storageDest}`,
        "--files-dest", filesDest,
        `--on-conflict=${parsed.data.onConflict}`,
        "--dry-run",
      ];
      if (parsed.data.publicBaseUrl) cliArgs.push("--public-base-url", parsed.data.publicBaseUrl);
      if (parsed.data.storageDest === "s3") {
        if (parsed.data.s3Endpoint) cliArgs.push("--s3-endpoint", parsed.data.s3Endpoint);
        if (parsed.data.s3Region) cliArgs.push("--s3-region", parsed.data.s3Region);
        if (parsed.data.s3Bucket) cliArgs.push("--s3-bucket", parsed.data.s3Bucket);
        if (parsed.data.s3Prefix) cliArgs.push("--s3-prefix", parsed.data.s3Prefix);
      }
      const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun, rejectRun) => {
        const proc = spawn(process.execPath, cliArgs, { cwd: ROOT, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = ""; let stderr = "";
        proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
        proc.stdout.on("data", c => { stdout += c; });
        proc.stderr.on("data", c => { stderr += c; });
        proc.once("error", rejectRun);
        proc.once("close", code => resolveRun({ code, stdout, stderr }));
      });
      if (out.code !== 0) {
        const msg = redactSecrets(out.stderr.slice(-600) || out.stdout.slice(-600) || "Validation failed", [parsed.data.passphrase || ""]);
        await recordActivity(req, "BACKUP_VALIDATE_FAILED", "Backup", parsed.data.archiveName, null, { error: msg });
        return res.status(400).json({ valid: false, error: msg });
      }
      const jsonMatch = [...out.stdout.matchAll(/\n\{/g)].at(-1);
      const report = jsonMatch ? JSON.parse(out.stdout.slice(jsonMatch.index! + 1)) : JSON.parse(out.stdout.trim());
      await recordActivity(req, "BACKUP_VALIDATE", "Backup", parsed.data.archiveName, null, { valid: true, tableCount: report.tableCount, totalRows: report.totalRows });
      res.json({ valid: true, report });
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : "Validation failed", [parsed.data.passphrase || ""]);
      await recordActivity(req, "BACKUP_VALIDATE_FAILED", "Backup", parsed.data.archiveName, null, { error: msg }).catch(() => {});
      res.status(400).json({ valid: false, error: msg });
    } finally {
      if (decryptedTemp) await rm(decryptedTemp, { force: true }).catch(() => {});
    }
  });

  // Execute restore (requires typed confirmation matching RESTORE or dbName)
  app.post("/api/admin/backups/restore", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const parsed = restoreSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid restore request", issues: parsed.error.flatten() });
    const dbName = databaseNameFromUrl();
    if (parsed.data.confirmation !== "RESTORE" && parsed.data.confirmation !== dbName) {
      return res.status(400).json({ error: `Type RESTORE or the database name (${dbName}) to confirm.` });
    }
    const archivePath = resolveSafeArchivePath(parsed.data.archiveName);
    if (!archivePath) return res.status(400).json({ error: "Invalid archive name" });
    if (!existsSync(archivePath)) return res.status(404).json({ error: "Backup archive not found" });
    if (parsed.data.filesDest && !isAllowedDestination(parsed.data.filesDest)) {
      return res.status(400).json({ error: "Destination folder is outside the configured allow-list" });
    }
    if (await hasActiveJob()) {
      return res.status(409).json({ error: "Another backup or restore job is already running. Please wait until it finishes." });
    }

    const isEnc = archivePath.toLowerCase().endsWith(".zip.enc");
    if (isEnc && !parsed.data.passphrase) {
      return res.status(400).json({ error: "Passphrase is required to restore an encrypted backup archive" });
    }

    activeWorkerLock = true;
    const job = await prisma.backupJob.create({
      data: {
        type: "RESTORE",
        status: "RUNNING",
        phase: "STARTING",
        progress: 10,
        archiveName: parsed.data.archiveName,
        encrypted: isEnc,
        storageType: parsed.data.storageDest,
        databaseName: dbName,
        actorId: req.user?.id ?? null,
        actorEmail: req.user?.email ?? null,
        startedAt: new Date(),
      },
    });
    await recordActivity(req, "RESTORE_START", "Backup", job.id, null, { archiveName: parsed.data.archiveName, storageDest: parsed.data.storageDest, database: dbName });
    res.status(202).json(serializeJob(job));

    const secretsToRedact = [
      parsed.data.passphrase || "",
      parsed.data.oldAppEncryptionKey || "",
      parsed.data.oldSettingsEncKey || "",
      parsed.data.s3AccessKeyId || "",
      parsed.data.s3SecretAccessKey || "",
    ].filter(Boolean);

    void (async () => {
      let decryptedTemp: string | null = null;
      try {
        let targetZip = archivePath;
        if (isEnc) {
          await prisma.backupJob.update({ where: { id: job.id }, data: { phase: "DECRYPTING_ARCHIVE", progress: 20 } });
          const encModuleUrl = (await import("node:url")).pathToFileURL(join(ROOT, "scripts", "lib", "archive-encryption.mjs")).href;
          const { decryptArchiveFile } = await import(encModuleUrl);
          decryptedTemp = join(tmpdir(), `backup-res-${job.id}.zip`);
          await decryptArchiveFile(archivePath, decryptedTemp, parsed.data.passphrase!);
          await prisma.backupJob.update({ where: { id: job.id }, data: { tempPath: decryptedTemp } });
          targetZip = decryptedTemp;
        }
        await prisma.backupJob.update({ where: { id: job.id }, data: { phase: "RESTORING", progress: 45 } });
        const filesDest = parsed.data.filesDest || resolve(process.env.UPLOADS_DIR || join(ROOT, "public", "uploads"));
        const cliArgs = [
          join(ROOT, "scripts", "restore-backup.mjs"),
          "--archive", targetZip,
          `--confirm-db=${dbName}`,
          `--storage-dest=${parsed.data.storageDest}`,
          "--files-dest", filesDest,
          `--on-conflict=${parsed.data.onConflict}`,
        ];
        if (parsed.data.publicBaseUrl) cliArgs.push("--public-base-url", parsed.data.publicBaseUrl);
        if (parsed.data.oldBaseUrl) cliArgs.push("--old-base-url", parsed.data.oldBaseUrl);
        if (parsed.data.vapidChanged) cliArgs.push("--vapid-changed");
        if (parsed.data.storageDest === "s3") {
          if (parsed.data.s3Endpoint) cliArgs.push("--s3-endpoint", parsed.data.s3Endpoint);
          if (parsed.data.s3Region) cliArgs.push("--s3-region", parsed.data.s3Region);
          if (parsed.data.s3Bucket) cliArgs.push("--s3-bucket", parsed.data.s3Bucket);
          if (parsed.data.s3Prefix) cliArgs.push("--s3-prefix", parsed.data.s3Prefix);
        }
        const env: NodeJS.ProcessEnv = { ...process.env };
        if (parsed.data.oldAppEncryptionKey) env.OLD_APP_ENCRYPTION_KEY = parsed.data.oldAppEncryptionKey;
        if (parsed.data.oldSettingsEncKey) env.OLD_SETTINGS_ENC_KEY = parsed.data.oldSettingsEncKey;
        if (parsed.data.s3AccessKeyId) env.S3_ACCESS_KEY_ID = parsed.data.s3AccessKeyId;
        if (parsed.data.s3SecretAccessKey) env.S3_SECRET_ACCESS_KEY = parsed.data.s3SecretAccessKey;

        const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveRun, rejectRun) => {
          const proc = spawn(process.execPath, cliArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
          let stdout = ""; let stderr = "";
          proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
          proc.stdout.on("data", c => { stdout += c; });
          proc.stderr.on("data", c => { stderr += c; });
          proc.once("error", rejectRun);
          proc.once("close", code => resolveRun({ code, stdout, stderr }));
        });
        if (out.code !== 0) {
          throw new Error(redactSecrets(out.stderr.slice(-800) || out.stdout.slice(-800) || "Restore failed", secretsToRedact));
        }
        const jsonMatch = [...out.stdout.matchAll(/\n\{/g)].at(-1);
        const result = jsonMatch ? JSON.parse(out.stdout.slice(jsonMatch.index! + 1)) : JSON.parse(out.stdout.trim());
        await prisma.backupJob.update({
          where: { id: job.id },
          data: {
            status: "COMPLETED",
            phase: "COMPLETED",
            progress: 100,
            tempPath: null,
            summary: {
              rows: result.rows,
              tables: result.tables,
              files: result.files,
              secretsReencrypted: result.secretsReencrypted || 0,
              checklistPath: result.checklistPath || null,
            },
            completedAt: new Date(),
          },
        });
        await recordActivity(req, "RESTORE_COMPLETE", "Backup", job.id, null, { archiveName: parsed.data.archiveName, rows: result.rows, tables: result.tables }).catch(() => {});
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : "Restore failed", secretsToRedact).slice(0, 1000);
        await prisma.backupJob.update({
          where: { id: job.id },
          data: { status: "FAILED", phase: "FAILED", errorMessage: msg, tempPath: null, completedAt: new Date() },
        }).catch(() => {});
        await recordActivity(req, "RESTORE_FAILED", "Backup", job.id, null, { error: msg }).catch(() => {});
      } finally {
        if (decryptedTemp) await rm(decryptedTemp, { force: true }).catch(() => {});
        activeWorkerLock = false;
      }
    })();
  });
}
