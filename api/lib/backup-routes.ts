import { spawn } from "node:child_process";
import { constants as fsConstants, createReadStream, existsSync } from "node:fs";
import { lstat, mkdir, open as openFile, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import express, { type Express, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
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

function restoreEnabled(): boolean {
  if (process.env.RESTORE_ENABLED === "false") return false;
  return process.env.RESTORE_ENABLED === "true" || process.env.NODE_ENV !== "production";
}

async function sha256File(path: string): Promise<string> {
  return await new Promise((resolveHash, rejectHash) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", rejectHash);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

async function trustedBackupHashes(name: string, archivePath: string, databaseName: string): Promise<{ archiveSha256: string; contentSha256: string; jobId: string; archiveSize: bigint; completedAt: Date } | null> {
  const info = await lstat(archivePath).catch(() => null);
  if (!info || info.isSymbolicLink() || !info.isFile()) return null;
  const realTarget = await realpath(archivePath).catch(() => null);
  if (!realTarget || dirname(realTarget) !== getBackupDir()) return null;
  const job = await prisma.backupJob.findFirst({
    where: { type: "BACKUP", status: "COMPLETED", archiveName: name, databaseName },
    orderBy: { completedAt: "desc" },
  });
  const summary = job?.summary;
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const values = summary as Record<string, unknown>;
  const archiveSha256 = values.archiveSha256;
  const contentSha256 = values.contentSha256;
  if (typeof archiveSha256 !== "string" || !/^[a-f0-9]{64}$/.test(archiveSha256)
    || typeof contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(contentSha256)) return null;
  const actual = await sha256File(archivePath);
  if (actual !== archiveSha256) return null;
  return { archiveSha256, contentSha256, jobId: job.id, archiveSize: job.archiveSize ?? BigInt(info.size), completedAt: job.completedAt ?? new Date() };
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

// ---- Backup maintenance (write-block) -------------------------------------
// Operational tables are created with idempotent raw SQL (no Prisma schema
// change) and are excluded from backups. __epic_backup_state holds the
// maintenance mode; __epic_write_leases tracks in-flight mutating requests
// so a backup can wait for them to finish before exporting. A mirror file
// in RESTORE_STATE_DIR lets background timers and startup recovery see the
// state without a database query.

type MaintenanceState = { mode: string; jobId: string | null; heartbeatAt: Date | null };

let operationalReady: Promise<boolean> | null = null;
let inProcessWrites = 0;

function maintenanceFilePath(): string {
  const root = resolve(process.env.RESTORE_STATE_DIR || join(tmpdir(), "store-app-restore-locks"));
  return join(root, "backup-maintenance.json");
}

async function writeMaintenanceMirror(state: MaintenanceState | null): Promise<void> {
  const path = maintenanceFilePath();
  try {
    if (!state || state.mode === "OFF") {
      await rm(path, { force: true });
      return;
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(temp, JSON.stringify({
      mode: state.mode, jobId: state.jobId,
      heartbeatAt: state.heartbeatAt?.toISOString() ?? null,
    }), { mode: 0o600 });
    await rename(temp, path);
  } catch {
    // The database row is authoritative; the mirror is best-effort.
  }
}

async function ensureOperationalTables(): Promise<boolean> {
  if (!operationalReady) {
    operationalReady = (async () => {
      try {
        await prisma.$executeRawUnsafe(
          "CREATE TABLE IF NOT EXISTS `__epic_backup_state` (`id` INT NOT NULL PRIMARY KEY, `mode` VARCHAR(24) NOT NULL DEFAULT 'OFF', `jobId` VARCHAR(191) NULL, `heartbeatAt` DATETIME(3) NULL, `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB",
        );
        await prisma.$executeRawUnsafe(
          "CREATE TABLE IF NOT EXISTS `__epic_write_leases` (`id` VARCHAR(64) NOT NULL PRIMARY KEY, `createdAt` DATETIME(3) NOT NULL, `expiresAt` DATETIME(3) NOT NULL, INDEX `__epic_write_leases_expires_idx` (`expiresAt`)) ENGINE=InnoDB",
        );
        await prisma.$executeRawUnsafe(
          "INSERT IGNORE INTO `__epic_backup_state` (`id`, `mode`) VALUES (1, 'OFF')",
        );
        return true;
      } catch (error) {
        console.error("[backup-maintenance] operational tables unavailable; using in-process write tracking only:", error instanceof Error ? error.message : error);
        return false;
      }
    })();
  }
  return operationalReady;
}

async function readMaintenanceState(): Promise<MaintenanceState> {
  if (!(await ensureOperationalTables())) return { mode: "OFF", jobId: null, heartbeatAt: null };
  const rows = await prisma.$queryRaw<Array<{ mode: string; jobId: string | null; heartbeatAt: Date | null }>>`
    SELECT mode, jobId, heartbeatAt FROM __epic_backup_state WHERE id = 1`;
  const row = rows[0];
  return row
    ? { mode: row.mode, jobId: row.jobId, heartbeatAt: row.heartbeatAt ? new Date(row.heartbeatAt) : null }
    : { mode: "OFF", jobId: null, heartbeatAt: null };
}

async function setMaintenanceState(mode: string, jobId: string | null): Promise<void> {
  const heartbeatAt = new Date();
  if (await ensureOperationalTables()) {
    await prisma.$executeRaw`
      UPDATE __epic_backup_state SET mode = ${mode}, jobId = ${jobId}, heartbeatAt = ${heartbeatAt}, updatedAt = ${heartbeatAt} WHERE id = 1`;
  }
  await writeMaintenanceMirror(mode === "OFF" ? null : { mode, jobId, heartbeatAt });
}

function inactivityTimeoutMs(): number {
  const minutes = Number(process.env.BACKUP_INACTIVITY_TIMEOUT_MINUTES || 30);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 30 * 60_000;
}

// Literal specifiers only: webpack must resolve and bundle these modules
// into the production build. A computed import() expression produces the
// "Critical dependency: the request of a dependency is an expression"
// warning and leaves the module out of the bundle, so it may not load on
// Hostinger where only build output is deployed.
async function loadBackupEngine() {
  return import("../../scripts/lib/backup-engine.mjs");
}

async function loadArchiveEncryption() {
  return import("../../scripts/lib/archive-encryption.mjs");
}

async function loadRestoreEngine() {
  return import("../../scripts/lib/restore-engine.mjs");
}

async function loadBackupValidate() {
  return import("../../scripts/lib/backup-validate.mjs");
}

async function loadBackupUpload() {
  return import("../../scripts/lib/backup-upload.mjs");
}

// Mark an active backup INVALID, discard only its incomplete artifacts and
// release maintenance. Completed backups are never touched.
async function invalidateActiveBackup(jobId: string, reason: string): Promise<void> {
  const job = await prisma.backupJob.findUnique({ where: { id: jobId } }).catch(() => null);
  if (job && job.type === "BACKUP" && ["QUEUED", "RUNNING"].includes(job.status)) {
    const summary = job.summary as Record<string, unknown> | null;
    if (summary?.kind === "phase1-backup") {
      const engine = await loadBackupEngine().catch(() => null);
      await engine?.discardIncompleteBackup(summary).catch(() => {});
    }
    await prisma.backupJob.update({
      where: { id: jobId },
      data: {
        status: "INVALID", phase: "INVALID", errorMessage: reason,
        completedAt: new Date(),
        summary: { ...(summary ?? {}), phase: "INVALID", error: reason } as never,
      },
    }).catch(() => {});
  }
  await setMaintenanceState("OFF", null);
  activeWorkerLock = false;
}

// If maintenance heartbeat is older than the inactivity timeout, the
// backup is invalid: discard its incomplete artifacts and unlock. This is
// the verified recovery path for a process that died and never resumed.
async function recoverStaleMaintenance(): Promise<MaintenanceState> {
  const state = await readMaintenanceState();
  if (state.mode === "OFF" || !state.jobId) return state;
  const heartbeat = state.heartbeatAt?.getTime() ?? 0;
  if (Date.now() - heartbeat <= inactivityTimeoutMs()) return state;
  await invalidateActiveBackup(
    state.jobId,
    "Backup invalidated: no progress within the inactivity timeout. Incomplete temporary files were discarded and the store was unlocked.",
  );
  return { mode: "OFF", jobId: null, heartbeatAt: null };
}

const MAINTENANCE_ALLOWLIST = [
  /^\/api\/admin\/backups(\/.*)?$/,
  /^\/api\/auth\/sign-in$/,
  /^\/api\/auth\/sign-out$/,
];

export function isAllowedDuringMaintenance(method: string, path: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return true;
  return MAINTENANCE_ALLOWLIST.some((pattern) => pattern.test(path));
}

// Blocks every mutating request while a backup holds maintenance, and
// registers a lease for mutating requests at all other times so the backup
// can drain in-flight writes. Webhooks and checkout get a retryable 503,
// never a success acknowledgement for work that was not done.
export async function backupMaintenanceMiddleware(
  req: Request,
  res: Response,
  next: () => void,
): Promise<void> {
  const method = req.method.toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return next();
  let state: MaintenanceState;
  try {
    state = await recoverStaleMaintenance();
  } catch {
    // Database unreachable: mutating requests would fail anyway; fail
    // closed with a retryable status instead of letting writes race a
    // possible backup.
    res.setHeader("Retry-After", "60");
    res.status(503).json({ error: "The store is temporarily unavailable. Please retry shortly.", code: "MAINTENANCE_CHECK_FAILED" });
    return;
  }
  const maintenanceActive = state.mode === "DRAINING" || state.mode === "ACTIVE";
  if (maintenanceActive && !isAllowedDuringMaintenance(method, req.path)) {
    res.setHeader("Retry-After", "60");
    res.status(503).json({
      error: "The store is temporarily read-only while a full backup runs. Orders and changes are paused; please retry shortly.",
      code: "BACKUP_MAINTENANCE",
    });
    return;
  }
  if (isAllowedDuringMaintenance(method, req.path) && req.path.startsWith("/api/admin/backups")) return next();
  if (req.path === "/api/auth/sign-in" || req.path === "/api/auth/sign-out") return next();
  // Register an in-flight write lease (best-effort DB row + in-process count).
  inProcessWrites += 1;
  const leaseId = randomUUID();
  let leaseStored = false;
  if (await ensureOperationalTables().catch(() => false)) {
    const now = new Date();
    leaseStored = await prisma.$executeRaw`
      INSERT INTO __epic_write_leases (id, createdAt, expiresAt)
      VALUES (${leaseId}, ${now}, ${new Date(now.getTime() + 150_000)})`
      .then(() => true)
      .catch(() => false);
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    inProcessWrites = Math.max(0, inProcessWrites - 1);
    if (leaseStored) {
      void prisma.$executeRaw`DELETE FROM __epic_write_leases WHERE id = ${leaseId}`.catch(() => {});
    }
  };
  res.on("finish", release);
  res.on("close", release);
  next();
}

async function countInFlightWrites(): Promise<number> {
  let dbLeases = 0;
  if (await ensureOperationalTables().catch(() => false)) {
    await prisma.$executeRaw`DELETE FROM __epic_write_leases WHERE expiresAt < ${new Date()}`.catch(() => {});
    const rows = await prisma.$queryRaw<Array<{ n: number | bigint }>>`
      SELECT COUNT(*) AS n FROM __epic_write_leases`.catch(() => [{ n: 0 }]);
    dbLeases = Number(rows[0]?.n ?? 0);
  }
  return Math.max(dbLeases, inProcessWrites);
}


export async function recoverStaleBackupJobs(): Promise<number> {
  try {
    await ensureOperationalTables().catch(() => false);
    // A backup interrupted by a restart keeps its checkpoint and the
    // maintenance state; it resumes from the panel. Only inactivity
    // beyond the timeout invalidates it and unlocks the store.
    await recoverStaleMaintenance().catch(() => null);
    const active = await prisma.backupJob.findMany({
      where: { status: { in: ["QUEUED", "RUNNING"] } },
      select: { id: true, type: true, tempPath: true, summary: true },
    });
    let changed = 0;
    for (const job of active) {
      const summary = job.summary as Record<string, unknown> | null;
      if (job.type === "BACKUP" && summary?.kind === "phase1-backup") {
        const heartbeat = Date.parse(String(summary.heartbeatAt ?? "")) || 0;
        if (Date.now() - heartbeat > inactivityTimeoutMs()) {
          await invalidateActiveBackup(job.id, "Backup invalidated after restart: no progress within the inactivity timeout.");
          changed += 1;
        }
        continue;
      }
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
      changed += 1;
    }
    if (changed) console.info(`[backup-jobs] recovered ${changed} stale job(s)`);
    return changed;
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

// Atomically reserve the single active backup/restore slot. The check and the job
// insert run inside one transaction holding a MySQL named lock, so two concurrent
// requests (even in different processes/instances) cannot both pass the check.
// Returns the created job, or null when another job is already active.
async function acquireJobSlot(data: Parameters<typeof prisma.backupJob.create>[0]["data"]) {
  if (activeWorkerLock) return null;
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ got: number | bigint }>>`SELECT GET_LOCK('backup_job_lease', 5) AS got`;
    if (!locked.length || Number(locked[0].got) !== 1) return null;
    try {
      const active = await tx.backupJob.count({ where: { status: { in: ["QUEUED", "RUNNING"] } } });
      if (active > 0 || activeWorkerLock) return null;
      const job = await tx.backupJob.create({ data });
      activeWorkerLock = true;
      return job;
    } finally {
      await tx.$queryRaw`SELECT RELEASE_LOCK('backup_job_lease')`.catch(() => {});
    }
  });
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
  accountPassword: z.string().min(1).max(128),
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
  // Stepped backup and chunked download legitimately make many small
  // requests; they get their own generous limiter (still admin-only).
  const stepLimiter = rateLimit({
    windowMs: 60_000,
    max: 600,
    keyGenerator: req => req.user?.id || req.ip || "anon",
    message: "Too many backup step requests. Please wait a minute.",
  });
  const reauthLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 5,
    keyGenerator: req => req.user?.id || req.ip || "anon",
    message: "Too many restore password checks. Please wait before trying again.",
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
    const maintenance = await recoverStaleMaintenance().catch(() => ({ mode: "OFF", jobId: null, heartbeatAt: null }));
    res.json({
      maintenance: {
        active: maintenance.mode === "ACTIVE" || maintenance.mode === "DRAINING",
        mode: maintenance.mode,
        jobId: maintenance.jobId,
        heartbeatAt: maintenance.heartbeatAt,
        inactivityTimeoutMinutes: Math.round(inactivityTimeoutMs() / 60000),
      },
      archives,
      jobs: jobs.map(serializeJob),
      allowedRoots: getAllowedRoots(),
      databaseName: databaseNameFromUrl(),
      restoreEnabled: restoreEnabled(),
      largeArchiveHint: "Upload a backup ZIP in chunks to validate it. Checksums prove the file was not corrupted; they do not prove who created it.",
    });
  });

  // ---- Stage 2: chunked resumable upload + stepped validation ----
  // No store data changes in this stage. Chunks land in
  // BACKUP_DIR/.uploads/<jobId>/, assembly and validation advance in
  // bounded steps through the generic job step endpoint.
  const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
  const uploadDirFor = (jobId: string) => join(getBackupDir(), ".uploads", jobId);

  app.post("/api/admin/backups/upload/init", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const parsed = z.object({
      name: z.string().min(1).max(255),
      size: z.number().int().positive(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid upload request: name, size and SHA-256 are required" });
    if (!isSafeArchiveName(parsed.data.name) || !parsed.data.name.toLowerCase().endsWith(".zip")) {
      return res.status(400).json({ error: "Only a plain .zip backup archive name is accepted" });
    }
    const maxBytes = Number(process.env.BACKUP_MAX_ARCHIVE_BYTES || 20 * 1024 * 1024 * 1024);
    if (parsed.data.size > maxBytes) {
      return res.status(413).json({ error: `Archive is larger than the configured upload limit (${Math.floor(maxBytes / 1048576)} MB)` });
    }
    if (await hasActiveJob()) return res.status(409).json({ error: "Another backup, upload or restore job is already running." });
    const chunkCount = Math.ceil(parsed.data.size / UPLOAD_CHUNK_BYTES);
    const job = await acquireJobSlot({
      type: "UPLOAD", status: "RUNNING", phase: "RECEIVING", progress: 0,
      archiveName: parsed.data.name, archiveSize: BigInt(parsed.data.size),
      databaseName: databaseNameFromUrl(),
      actorId: req.user?.id ?? null, actorEmail: req.user?.email ?? null,
      startedAt: new Date(),
    }).catch(error => { activeWorkerLock = false; throw error; });
    if (!job) return res.status(409).json({ error: "Another backup, upload or restore job is already running." });
    try {
      const summary = {
        kind: "phase2-upload", phase: "RECEIVING", heartbeatAt: new Date().toISOString(),
        name: parsed.data.name, size: parsed.data.size, sha256: parsed.data.sha256.toLowerCase(),
        chunkBytes: UPLOAD_CHUNK_BYTES, chunkCount,
        received: Array.from({ length: chunkCount }, () => false),
        assembledChunks: 0, validation: null, report: null, error: null,
      };
      await mkdir(uploadDirFor(job.id), { recursive: true, mode: 0o700 });
      const updated = await prisma.backupJob.update({
        where: { id: job.id }, data: { summary: summary as never },
      });
      res.status(202).json({ ...serializeJob(updated), uploadId: job.id, chunkBytes: UPLOAD_CHUNK_BYTES, chunkCount });
    } finally {
      activeWorkerLock = false;
    }
  });

  app.get("/api/admin/backups/upload/:id", requireAuth, requireRole("ADMIN"), readLimiter, async (req, res) => {
    const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
    const summary = job?.summary as Record<string, unknown> | null;
    if (!job || summary?.kind !== "phase2-upload") return res.status(404).json({ error: "Upload not found" });
    const received = summary.received as boolean[];
    res.json({
      ...serializeJob(job),
      missingChunks: received.map((ok, index) => (ok ? -1 : index)).filter(index => index >= 0),
    });
  });

  app.post(
    "/api/admin/backups/upload/:id/chunk/:index",
    requireAuth, requireRole("ADMIN"), stepLimiter,
    express.raw({ type: "application/octet-stream", limit: UPLOAD_CHUNK_BYTES + 1024 }),
    async (req, res) => {
      const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
      const summary = job?.summary as Record<string, any> | null;
      if (!job || summary?.kind !== "phase2-upload") return res.status(404).json({ error: "Upload not found" });
      const index = Number(req.params.index);
      if (!Number.isInteger(index) || index < 0 || index >= summary.chunkCount) {
        return res.status(400).json({ error: "Chunk index out of range" });
      }
      const body = req.body as Buffer;
      const expectedSize = Math.min(summary.chunkBytes, summary.size - index * summary.chunkBytes);
      if (!Buffer.isBuffer(body) || body.length !== expectedSize) {
        return res.status(400).json({ error: `Chunk ${index} must be exactly ${expectedSize} bytes` });
      }
      const declared = String(req.get("x-chunk-sha256") || "").toLowerCase();
      const actual = createHash("sha256").update(body).digest("hex");
      if (declared !== actual) return res.status(400).json({ error: `Chunk ${index} checksum mismatch; re-send it` });
      // Use the upload module's canonical chunk file name: assembly looks
      // for exactly this name, so the two must never drift apart.
      const upload = await loadBackupUpload();
      const chunkPath = join(uploadDirFor(job.id), upload.chunkFileName(index));
      if (summary.received[index]) {
        const existingHash = await sha256File(chunkPath).catch(() => null);
        // Idempotent duplicate: identical chunk already stored. This must
        // win over the phase check, because receiving the final chunk moves
        // the upload to ASSEMBLE and a network retry of that chunk would
        // otherwise be refused even though nothing is wrong.
        if (existingHash === actual) return res.json({ ok: true, index, duplicate: true });
        if (existingHash !== null) {
          return res.status(409).json({ error: `Chunk ${index} was already received with different content` });
        }
        // Chunk file is gone (upload finished/failed, or was cleaned):
        // fall through to the phase check below.
      }
      if (summary.phase !== "RECEIVING") return res.status(409).json({ error: `Upload is ${summary.phase}; chunks are no longer accepted` });
      const temp = `${chunkPath}.${randomUUID().slice(0, 8)}.tmp`;
      await writeFile(temp, body, { mode: 0o600 });
      await rename(temp, chunkPath);
      summary.received[index] = true;
      summary.heartbeatAt = new Date().toISOString();
      const receivedCount = summary.received.filter(Boolean).length;
      if (receivedCount === summary.chunkCount) summary.phase = "ASSEMBLE";
      await prisma.backupJob.update({
        where: { id: job.id },
        data: {
          summary: summary as never,
          progress: Math.round((receivedCount / summary.chunkCount) * 50),
          phase: receivedCount === summary.chunkCount ? "ASSEMBLE" : "RECEIVING",
        },
      });
      res.json({ ok: true, index, received: receivedCount, chunkCount: summary.chunkCount, phase: summary.phase });
    },
  );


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
    const info = await lstat(fullPath).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) return res.status(404).json({ error: "Backup archive not found" });
    const job = await prisma.backupJob.findFirst({ where: { archiveName: name }, orderBy: { createdAt: "desc" } });
    const trusted = await trustedBackupHashes(name, fullPath, databaseNameFromUrl()).catch(() => null);
    res.json({
      name,
      size: info.size,
      createdAt: info.mtime.toISOString(),
      encrypted: name.toLowerCase().endsWith(".zip.enc"),
      integrity: trusted ? "VERIFIED_SERVER_BACKUP" : "UNTRUSTED_OR_CHANGED",
      restorable: Boolean(trusted),
      job: job ? serializeJob(job) : null,
    });
  });

  // Chunk manifest for resumable download
  app.get("/api/admin/backups/:name/download-manifest", requireAuth, requireRole("ADMIN"), stepLimiter, async (req, res) => {
    const name = String(req.params.name);
    const fullPath = resolveSafeArchivePath(name);
    if (!fullPath) return res.status(400).json({ error: "Invalid archive name" });
    const info = await lstat(fullPath).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) return res.status(404).json({ error: "Backup archive not found" });
    const chunkBytes = 8 * 1024 * 1024;
    res.json({
      name,
      size: info.size,
      chunkBytes,
      chunkCount: Math.max(1, Math.ceil(info.size / chunkBytes)),
    });
  });

  // Authenticated streaming download (Range and chunk resumable)
  app.get("/api/admin/backups/:name/download", requireAuth, requireRole("ADMIN"), stepLimiter, async (req, res) => {
    const name = String(req.params.name);
    const fullPath = resolveSafeArchivePath(name);
    if (!fullPath) return res.status(400).json({ error: "Invalid archive name" });
    // lstat does not follow symlinks: reject links, junctions, and non-regular files
    // so a symlink placed in the backup directory cannot stream an arbitrary target.
    const info = await lstat(fullPath).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) return res.status(404).json({ error: "Backup archive not found" });
    // Defence in depth: the resolved real path must still sit inside the backup dir.
    const realTarget = await realpath(fullPath).catch(() => null);
    const backupDir = getBackupDir();
    if (!realTarget || !realTarget.startsWith(`${backupDir}${sep}`)) return res.status(404).json({ error: "Backup archive not found" });

    // Bind the download to an already-open file handle before any further await.
    // Compare file identity with lstat so replacement between validation and open
    // is rejected; streaming from the handle prevents later path replacement.
    let archiveHandle;
    try {
      archiveHandle = await openFile(fullPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
      const openedInfo = await archiveHandle.stat();
      if (!openedInfo.isFile() || openedInfo.dev !== info.dev || openedInfo.ino !== info.ino || openedInfo.size !== info.size) {
        await archiveHandle.close();
        return res.status(404).json({ error: "Backup archive changed during download validation" });
      }
    } catch {
      await archiveHandle?.close().catch(() => {});
      return res.status(404).json({ error: "Backup archive not found" });
    }

    try {
      await recordActivity(req, "BACKUP_DOWNLOAD", "Backup", name, null, { size: info.size });
    } catch (error) {
      await archiveHandle.close().catch(() => {});
      throw error;
    }
    // Resumable download: single-range requests and fixed-size chunks.
    // A chunk response carries its SHA-256 so the panel can verify every
    // piece before writing it to disk and resume after any interruption.
    const CHUNK_BYTES = 8 * 1024 * 1024;
    let start = 0;
    let end = info.size - 1;
    let chunkIndex: number | null = null;
    const chunkParam = typeof req.query.chunk === "string" ? Number(req.query.chunk) : NaN;
    const rangeHeader = req.get("range");
    if (Number.isInteger(chunkParam) && chunkParam >= 0) {
      chunkIndex = chunkParam;
      start = chunkIndex * CHUNK_BYTES;
      if (start >= info.size && info.size > 0) {
        await archiveHandle.close().catch(() => {});
        return res.status(416).json({ error: "Download chunk is beyond the end of the archive" });
      }
      end = Math.min(info.size - 1, start + CHUNK_BYTES - 1);
    } else if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || (!match[1] && !match[2])) {
        await archiveHandle.close().catch(() => {});
        res.setHeader("Content-Range", `bytes */${info.size}`);
        return res.status(416).json({ error: "Invalid download range" });
      }
      if (!match[1]) {
        const suffix = Number(match[2]);
        start = Math.max(0, info.size - suffix);
      } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(info.size - 1, Number(match[2])) : info.size - 1;
      }
      if (start > end || start >= info.size) {
        await archiveHandle.close().catch(() => {});
        res.setHeader("Content-Range", `bytes */${info.size}`);
        return res.status(416).json({ error: "Download range is beyond the end of the archive" });
      }
    }
    const length = Math.max(0, end - start + 1);
    res.setHeader("Content-Type", "application/octet-stream");
    // Only a plain download is an attachment. Chunk responses are read by
    // the panel with fetch(); sending Content-Disposition: attachment on
    // them lets download-manager browser integrations intercept the
    // response and hand the page an empty body (observed 0-byte chunks
    // in Chrome on Windows while the server sent the full chunk).
    if (chunkIndex === null) {
      res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    }
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    // A chunk or explicit Range request is partial content even when it
    // happens to cover the whole archive (small backup, chunk 0): clients
    // resume by chunk and rely on 206 + Content-Range for every piece.
    if (length > 0 && (chunkIndex !== null || rangeHeader || start > 0 || end < info.size - 1)) {
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${info.size}`);
    }
    res.setHeader("Content-Length", String(length));
    if (chunkIndex !== null) {
      // Read the chunk with a path stream. Positional FileHandle.read
      // and handle streams were observed returning 0 bytes for a
      // non-empty archive in the browser flow on Windows, producing
      // a 0-byte download. The archive was already validated above
      // (lstat, realpath inside backup dir, handle identity check),
      // and the chunk length + SHA-256 below verify what was read.
      await archiveHandle.close().catch(() => {});
      const parts: Buffer[] = [];
      await new Promise<void>((resolveStream, rejectStream) => {
        const stream = createReadStream(fullPath, { start, end });
        stream.on("data", (part) => parts.push(part as Buffer));
        stream.on("end", () => resolveStream());
        stream.on("error", rejectStream);
      }).catch(() => null); 
      const chunk = Buffer.concat(parts);
      if (chunk.length !== length) {
        res.removeHeader("Content-Length");
        res.removeHeader("Content-Range");
        res.removeHeader("Content-Disposition");
        return res.status(500).json({ error: "Backup archive could not be read completely; try the download again." });
      }
      res.setHeader("X-Chunk-Index", String(chunkIndex));
      res.setHeader("X-Chunk-Sha256", createHash("sha256").update(chunk).digest("hex"));
      res.setHeader("Content-Length", String(chunk.length));
      return res.end(chunk);
    }
    const stream = archiveHandle.createReadStream({ autoClose: true, start, end });
    stream.on("error", () => { if (!res.headersSent) res.status(500).end(); });
    stream.pipe(res);
  });

  // Delete backup archive
  app.delete("/api/admin/backups/:name", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const name = String(req.params.name);
    if (req.query.confirm !== name) {
      return res.status(400).json({ error: "Deleting a backup requires confirmation with the archive name." });
    }
    const maintenance = await readMaintenanceState().catch(() => ({ mode: "OFF", jobId: null, heartbeatAt: null }));
    if (maintenance.mode === "ACTIVE" || maintenance.mode === "DRAINING") {
      return res.status(409).json({ error: "Backups cannot be deleted while a backup is running." });
    }
    const fullPath = resolveSafeArchivePath(name);
    if (!fullPath) return res.status(400).json({ error: "Invalid archive name" });
    if (!existsSync(fullPath)) return res.status(404).json({ error: "Backup archive not found" });
    await rm(fullPath, { force: true });
    await recordActivity(req, "BACKUP_DELETE", "Backup", name, null, { deleted: true });
    res.json({ ok: true, deleted: name });
  });

  // Create a stepped full backup. The job advances one bounded step per
  // request (the panel loops); checkpoints are persisted after every step
  // so a restart or a closed tab resumes instead of restarting. Orders and
  // other writes are blocked from the DRAINING phase until the archive is
  // written; verification then runs with the store unlocked.
  app.post("/api/admin/backups", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const parsed = createBackupSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid backup options" });
    if (parsed.data.passphrase) {
      return res.status(400).json({ error: "Passphrase-encrypted backups are not available in this phase. The ZIP contains password hashes and customer data: store it somewhere private." });
    }
    await recoverStaleMaintenance().catch(() => null);
    if (await hasActiveJob()) {
      return res.status(409).json({ error: "Another backup or restore job is already running. Resume it or unlock it first." });
    }
    const dbName = databaseNameFromUrl();
    if (!dbName) return res.status(500).json({ error: "Database name is not configured" });
    const backupDir = getBackupDir();
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    const job = await acquireJobSlot({
      type: "BACKUP",
      status: "RUNNING",
      phase: "PREFLIGHT_DB",
      progress: 0,
      encrypted: false,
      databaseName: dbName,
      actorId: req.user?.id ?? null,
      actorEmail: req.user?.email ?? null,
      startedAt: new Date(),
    }).catch(error => { activeWorkerLock = false; throw error; });
    if (!job) {
      return res.status(409).json({ error: "Another backup or restore job is already running. Resume it or unlock it first." });
    }
    try {
      const engine = await loadBackupEngine();
      const packageInfo = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8").catch(() => "{}"));
      const summary = engine.initialBackupSummary({
        jobId: job.id, backupDir, databaseName: dbName,
        appVersion: packageInfo.version ?? "unversioned",
      });
      const updated = await prisma.backupJob.update({
        where: { id: job.id },
        data: { summary: summary as never, archiveName: summary.finalName },
      });
      await setMaintenanceState("PREFLIGHT", job.id);
      await recordActivity(req, "BACKUP_START", "Backup", job.id, null, { database: dbName }).catch(() => {});
      res.status(202).json({
        ...serializeJob(updated),
        warning: "Orders and other changes will be blocked while the backup runs. Keep this tab open; if it closes, reopen Backup & Restore to resume.",
      });
    } finally {
      activeWorkerLock = false;
    }
  });

  async function persistJobStep(job: { id: string; updatedAt: Date }, working: Record<string, any>, status: string, progress: number) {
    const persisted = await prisma.backupJob.updateMany({
      where: { id: job.id, updatedAt: job.updatedAt },
      data: {
        status, phase: String(working.phase), progress,
        summary: working as never,
        completedAt: ["COMPLETED", "FAILED", "INVALID", "ROLLED_BACK"].includes(status) ? new Date() : null,
        errorMessage: working.error ? String(working.error).slice(0, 1000) : null,
      },
    });
    return persisted.count === 1;
  }

  async function stepUploadJob(req: Request, res: Response, job: any, summary: Record<string, any>) {
    const working = JSON.parse(JSON.stringify(summary));
    working.heartbeatAt = new Date().toISOString();
    try {
      if (working.phase === "RECEIVING") {
        const missing = working.received.map((ok: boolean, i: number) => (ok ? -1 : i)).filter((i: number) => i >= 0);
        return res.json({ ...serializeJob(job), missingChunks: missing });
      }
      if (working.phase === "ASSEMBLE") {
        const upload = await loadBackupUpload();
        const assembledPath = join(uploadDirFor(job.id), "assembled.zip.partial");
        await upload.assembleUploadChunks({
          chunkDir: uploadDirFor(job.id),
          chunkCount: working.chunkCount,
          outPath: assembledPath,
          expectedSize: working.size,
          expectedSha256: working.sha256,
        });
        working.assembledPath = assembledPath;
        working.phase = "VALIDATE";
        const validate = await loadBackupValidate();
        working.validation = validate.initialValidationState(assembledPath);
        if (!(await persistJobStep(job, working, "RUNNING", 55))) {
          return res.status(409).json({ error: "The upload job changed while this step ran. Reload and resume." });
        }
        const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
        return res.json(fresh ? serializeJob(fresh) : { id: job.id, phase: working.phase });
      }
      if (working.phase === "VALIDATE") {
        const validate = await loadBackupValidate();
        const engine = await loadBackupEngine();
        const expectedSchemaFingerprint = await engine.currentSchemaFingerprint().catch(() => null);
        working.validation = await validate.stepValidation(working.validation, {
          budgetMs: 40000, expectedSchemaFingerprint,
        });
        if (working.validation.phase === "FAILED") {
          working.phase = "FAILED";
          working.error = working.validation.error || "Archive validation failed";
          working.report = working.validation.report ?? null;
          await persistJobStep(job, working, "FAILED", 100);
          if (!working.validateOnly) await rm(uploadDirFor(job.id), { recursive: true, force: true }).catch(() => {});
          const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
          return res.json(fresh ? serializeJob(fresh) : { id: job.id, status: "FAILED", error: working.error });
        }
        if (working.validation.phase === "DONE") {
          working.report = working.validation.report;
          if (working.validateOnly) {
            working.phase = "COMPLETED";
            await persistJobStep(job, working, "COMPLETED", 100);
            const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
            return res.json(fresh ? serializeJob(fresh) : { id: job.id, status: "COMPLETED", report: working.report });
          }
          // Publish into the backup folder under a safe, non-colliding name.
          let finalName = working.name;
          if (existsSync(join(getBackupDir(), finalName))) {
            finalName = `${finalName.replace(/\.zip$/i, "")}-${String(job.id).slice(0, 8)}.zip`;
          }
          await rename(working.assembledPath, join(getBackupDir(), finalName));
          working.archiveName = finalName;
          working.phase = "COMPLETED";
          await persistJobStep(job, working, "COMPLETED", 100);
          await prisma.backupJob.update({ where: { id: job.id }, data: { archiveName: finalName } }).catch(() => {});
          await rm(uploadDirFor(job.id), { recursive: true, force: true }).catch(() => {});
          await recordActivity(req, "BACKUP_UPLOAD_VALIDATED", "Backup", job.id, null, { archiveName: finalName }).catch(() => {});
          const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
          return res.json(fresh ? serializeJob(fresh) : { id: job.id, status: "COMPLETED", archiveName: finalName });
        }
        const progress = 55 + Math.round((working.validation.entryIndex / Math.max(1, working.validation.entries?.length ?? 1)) * 45);
        if (!(await persistJobStep(job, working, "RUNNING", progress))) {
          return res.status(409).json({ error: "The upload job changed while this step ran. Reload and resume." });
        }
        const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
        return res.json(fresh ? serializeJob(fresh) : { id: job.id, phase: working.phase });
      }
      return res.json(serializeJob(job));
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : "Upload step failed").slice(0, 1000);
      working.phase = "FAILED";
      working.error = message;
      await persistJobStep(job, working, "FAILED", 100).catch(() => {});
      await rm(uploadDirFor(job.id), { recursive: true, force: true }).catch(() => {});
      return res.status(500).json({ error: message, status: "FAILED" });
    }
  }

  async function stepRestoreJob(req: Request, res: Response, job: any, summary: Record<string, any>) {
    const working = JSON.parse(JSON.stringify(summary));
    try {
      const engine = await loadRestoreEngine();
      await engine.stepRestore(working, {
        drainCheck: async () => (await countInFlightWrites()) === 0,
      });
      const completed = working.phase === "COMPLETED";
      if (!(await persistJobStep(job, working, completed ? "COMPLETED" : "RUNNING", engine.restoreProgress(working)))) {
        return res.status(409).json({ error: "The restore job changed while this step ran. Reload and resume." });
      }
      const held = working.maintenanceHeld === true
        || ["DRAINING", "STAGE_FILES", "IMPORT_DB", "TRANSFORM", "VERIFY", "CUTOVER", "POST_VERIFY"].includes(working.phase)
        || (working.phase === "SAFETY_BACKUP" && working.checkpoint?.safety?.maintenanceHeld);
      await setMaintenanceState(completed ? "OFF" : held ? "ACTIVE" : "PREFLIGHT", completed ? null : job.id);
      if (completed) {
        await recordActivity(req, "RESTORE_COMPLETE", "Backup", job.id, null, {
          archiveName: working.archiveName, safetyBackupName: working.safetyBackupName,
          secretsNeedReentry: working.secretsNeedReentry,
        }).catch(() => {});
      }
      const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
      return res.json(fresh ? serializeJob(fresh) : { id: job.id, phase: working.phase });
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : "Restore failed").slice(0, 1000);
      // Attempt rollback automatically only before cutover completes;
      // after cutover the admin decides via the rollback endpoint.
      const cutoverDone = ["tables-renamed", "fks-restored", "files-promoted"].includes(working.checkpoint?.cutover?.journal);
      if (!cutoverDone) {
        const engine = await loadRestoreEngine().catch(() => null);
        await engine?.rollbackRestore(working).catch(() => {});
        working.phase = "ROLLED_BACK";
        await persistJobStep(job, working, "ROLLED_BACK", 100).catch(() => {});
        await setMaintenanceState("OFF", null).catch(() => {});
      } else {
        working.error = message;
        await persistJobStep(job, working, "FAILED", engineProgressSafe(working)).catch(() => {});
      }
      await recordActivity(req, "RESTORE_FAILED", "Backup", job.id, null, { error: message }).catch(() => {});
      return res.status(500).json({ error: message, status: cutoverDone ? "FAILED" : "ROLLED_BACK" });
    }
  }

  function engineProgressSafe(working: Record<string, any>): number {
    return typeof working.progress === "number" ? working.progress : 90;
  }

  // Advance a backup job by one bounded step.
  app.post("/api/admin/backups/jobs/:id/step", requireAuth, requireRole("ADMIN"), stepLimiter, async (req, res) => {
    const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
    if (!job) return res.status(404).json({ error: "Job not found" });
    // Test-only observability delay for browser checklist items 3/4/12.
    // Off by default; the helper refuses non-_test databases, so this
    // cannot slow a production store.
    if (["RUNNING", "QUEUED"].includes(job.status)) {
      const delay = await import("../../scripts/lib/test-step-delay.mjs").catch(() => null);
      await delay?.applyTestStepDelay().catch(() => 0);
    }
    const summary = job.summary as Record<string, any> | null;
    if (summary?.kind === "phase2-upload" || summary?.kind === "phase4-restore") {
      if (["COMPLETED", "FAILED", "INVALID", "ROLLED_BACK"].includes(job.status)) return res.json(serializeJob(job));
      if (activeWorkerLock) return res.status(409).json({ error: "A step is already running. Wait for it to finish." });
      activeWorkerLock = true;
      try {
        return summary.kind === "phase2-upload"
          ? await stepUploadJob(req, res, job, summary)
          : await stepRestoreJob(req, res, job, summary);
      } finally {
        activeWorkerLock = false;
      }
    }
    if (job.type !== "BACKUP" || summary?.kind !== "phase1-backup") {
      return res.status(409).json({ error: "This job cannot be stepped by the current backup engine." });
    }
    if (["COMPLETED", "FAILED", "INVALID"].includes(job.status)) {
      return res.json(serializeJob(job));
    }
    const heartbeat = Date.parse(String(summary.heartbeatAt ?? "")) || 0;
    if (Date.now() - heartbeat > inactivityTimeoutMs()) {
      await invalidateActiveBackup(job.id, "Backup invalidated: no progress within the inactivity timeout. Incomplete temporary files were discarded and the store was unlocked.");
      const invalid = await prisma.backupJob.findUnique({ where: { id: job.id } });
      return res.json(invalid ? serializeJob(invalid) : { id: job.id, status: "INVALID" });
    }
    if (activeWorkerLock) return res.status(409).json({ error: "A backup step is already running. Wait for it to finish." });
    activeWorkerLock = true;
    try {
      const engine = await loadBackupEngine();
      const working = JSON.parse(JSON.stringify(summary)) as Record<string, unknown>;
      await engine.stepBackup(working, {
        drainCheck: async () => (await countInFlightWrites()) === 0,
      });
      const phase = String(working.phase);
      const progress = engine.backupProgress(working);
      const completed = phase === "COMPLETED";
      // Optimistic concurrency: only persist if nobody else stepped the
      // job since we read it.
      const persisted = await prisma.backupJob.updateMany({
        where: { id: job.id, updatedAt: job.updatedAt },
        data: {
          status: completed ? "COMPLETED" : "RUNNING",
          phase,
          progress,
          summary: working as never,
          archiveName: String(working.finalName ?? job.archiveName ?? ""),
          archiveSize: typeof working.archiveSize === "number" ? BigInt(working.archiveSize) : job.archiveSize,
          completedAt: completed ? new Date() : null,
          errorMessage: null,
        },
      });
      if (persisted.count !== 1) {
        return res.status(409).json({ error: "The backup job changed while this step ran. Reload and resume." });
      }
      const maintenanceHeld = working.maintenanceHeld === true
        || ["DRAINING", "EXPORT_DB", "SCAN_FILES", "ARCHIVE"].includes(phase);
      await setMaintenanceState(
        completed || phase === "VERIFY" || phase === "PUBLISH" ? "OFF"
          : phase.startsWith("PREFLIGHT") ? "PREFLIGHT"
          : "ACTIVE",
        completed ? null : job.id,
      );
      if (!maintenanceHeld && phase === "VERIFY") {
        // Store is trading again; verification continues in the panel loop.
      }
      if (completed) {
        await recordActivity(req, "BACKUP_COMPLETE", "Backup", job.id, null, {
          archiveName: working.finalName, size: working.archiveSize ?? null,
        }).catch(() => {});
      }
      const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
      res.json(fresh ? serializeJob(fresh) : { id: job.id, status: completed ? "COMPLETED" : "RUNNING", phase, progress });
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : "Backup failed").slice(0, 1000);
      const engine = await loadBackupEngine().catch(() => null);
      await engine?.discardIncompleteBackup(summary).catch(() => {});
      await prisma.backupJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED", phase: "FAILED", errorMessage: message, completedAt: new Date(),
          summary: { ...summary, phase: "FAILED", error: message } as never,
        },
      }).catch(() => {});
      await setMaintenanceState("OFF", null).catch(() => {});
      await recordActivity(req, "BACKUP_FAILED", "Backup", job.id, null, { error: message }).catch(() => {});
      res.status(500).json({ error: message, status: "FAILED" });
    } finally {
      activeWorkerLock = false;
    }
  });

  // Manual unlock: explicit admin confirmation invalidates the active
  // backup, discards only its incomplete files and releases maintenance.
  app.post("/api/admin/backups/jobs/:id/unlock", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    if (req.body?.confirm !== true) {
      return res.status(400).json({ error: "Confirm the unlock: the active backup will be marked invalid and its incomplete files discarded." });
    }
    const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
    if (!job || job.type !== "BACKUP") return res.status(404).json({ error: "Backup job not found" });
    if (job.status === "COMPLETED") {
      return res.status(409).json({ error: "This backup is complete and verified; unlock does not delete completed backups." });
    }
    if (activeWorkerLock) {
      return res.status(409).json({ error: "A backup step is running right now. Wait for it to finish, then unlock." });
    }
    await invalidateActiveBackup(job.id, "Backup invalidated by manual unlock. Incomplete temporary files were discarded and the store was unlocked.");
    await recordActivity(req, "BACKUP_UNLOCK", "Backup", job.id, null, { invalidated: true }).catch(() => {});
    const fresh = await prisma.backupJob.findUnique({ where: { id: job.id } });
    res.json(fresh ? serializeJob(fresh) : { id: job.id, status: "INVALID" });
  });

  // Validate an archive already on the server (stepped, no data changes).
  app.post("/api/admin/backups/validate", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    const parsed = z.object({ archiveName: z.string().min(1).max(255) }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid validation request" });
    const archivePath = resolveSafeArchivePath(parsed.data.archiveName);
    if (!archivePath || !existsSync(archivePath)) return res.status(404).json({ error: "Backup archive not found" });
    if (await hasActiveJob()) return res.status(409).json({ error: "Another backup, upload or restore job is already running." });
    const info = await stat(archivePath);
    const job = await acquireJobSlot({
      type: "UPLOAD", status: "RUNNING", phase: "VALIDATE", progress: 55,
      archiveName: parsed.data.archiveName, archiveSize: BigInt(info.size),
      databaseName: databaseNameFromUrl(),
      actorId: req.user?.id ?? null, actorEmail: req.user?.email ?? null,
      startedAt: new Date(),
    }).catch(error => { activeWorkerLock = false; throw error; });
    if (!job) return res.status(409).json({ error: "Another backup, upload or restore job is already running." });
    try {
      const validate = await loadBackupValidate();
      const summary = {
        kind: "phase2-upload", phase: "VALIDATE", validateOnly: true,
        heartbeatAt: new Date().toISOString(),
        name: parsed.data.archiveName, size: info.size, sha256: "",
        chunkBytes: 0, chunkCount: 0, received: [],
        assembledPath: archivePath,
        validation: validate.initialValidationState(archivePath),
        report: null, error: null,
      };
      const updated = await prisma.backupJob.update({
        where: { id: job.id }, data: { summary: summary as never },
      });
      res.status(202).json(serializeJob(updated));
    } finally {
      activeWorkerLock = false;
    }
  });

  // ---- Stage 4: stepped restore + rollback ----
  app.post("/api/admin/backups/restore", requireAuth, requireRole("ADMIN"), writeLimiter, reauthLimiter, async (req, res) => {
    if (!restoreEnabled()) {
      return res.status(503).json({ error: "Restore is disabled. Set RESTORE_ENABLED=true only for the restore window, then turn it off again." });
    }
    const parsed = z.object({
      archiveName: z.string().min(1).max(255),
      confirmation: z.string().min(1).max(128),
      accountPassword: z.string().min(1).max(128),
      oldBaseUrl: z.string().max(500).optional(),
      secretsKeyMismatch: z.boolean().optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid restore request" });
    const archivePath = resolveSafeArchivePath(parsed.data.archiveName);
    if (!archivePath || !existsSync(archivePath)) return res.status(404).json({ error: "Backup archive not found" });
    const dbName = databaseNameFromUrl();
    if (parsed.data.confirmation !== "RESTORE" && parsed.data.confirmation !== dbName) {
      return res.status(400).json({ error: `Type RESTORE or the database name (${dbName}) to confirm` });
    }
    const actor = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!actor || !(await bcrypt.compare(parsed.data.accountPassword, actor.passwordHash))) {
      return res.status(403).json({ error: "Account password is incorrect" });
    }
    await recoverStaleMaintenance().catch(() => null);
    if (await hasActiveJob()) return res.status(409).json({ error: "Another backup, upload or restore job is already running." });
    const job = await acquireJobSlot({
      type: "RESTORE", status: "RUNNING", phase: "PREFLIGHT", progress: 0,
      archiveName: parsed.data.archiveName, databaseName: dbName,
      actorId: req.user?.id ?? null, actorEmail: req.user?.email ?? null,
      startedAt: new Date(),
    }).catch(error => { activeWorkerLock = false; throw error; });
    if (!job) return res.status(409).json({ error: "Another backup, upload or restore job is already running." });
    try {
      const engine = await loadRestoreEngine();
      const summary = engine.initialRestoreSummary({
        jobId: job.id,
        archiveName: parsed.data.archiveName,
        archivePath,
        backupDir: getBackupDir(),
        databaseName: dbName,
        uploadsDir: resolve(process.env.UPLOADS_DIR || join(ROOT, "public", "uploads")),
        oldBaseUrl: parsed.data.oldBaseUrl || null,
      }) as Record<string, any>;
      summary.checkpoint.secretsKeyMismatch = parsed.data.secretsKeyMismatch === true;
      const updated = await prisma.backupJob.update({
        where: { id: job.id }, data: { summary: summary as never },
      });
      await setMaintenanceState("PREFLIGHT", job.id);
      await recordActivity(req, "RESTORE_START", "Backup", job.id, null, { archiveName: parsed.data.archiveName }).catch(() => {});
      res.status(202).json({
        ...serializeJob(updated),
        warning: "Orders and other changes will be blocked during restore. A verified safety backup is taken first. You will sign in again with the archived admin credentials afterwards.",
      });
    } finally {
      activeWorkerLock = false;
    }
  });

  app.post("/api/admin/backups/jobs/:id/rollback", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm rollback of this restore." });
    const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
    const summary = job?.summary as Record<string, any> | null;
    if (!job || summary?.kind !== "phase4-restore") return res.status(404).json({ error: "Restore job not found" });
    if (activeWorkerLock) return res.status(409).json({ error: "A step is running right now. Wait for it to finish." });
    activeWorkerLock = true;
    try {
      const engine = await loadRestoreEngine();
      const working = JSON.parse(JSON.stringify(summary));
      await engine.rollbackRestore(working);
      const updated = await prisma.backupJob.update({
        where: { id: job.id },
        data: { status: "ROLLED_BACK", phase: "ROLLED_BACK", summary: working as never, completedAt: new Date() },
      });
      await setMaintenanceState("OFF", null);
      await recordActivity(req, "RESTORE_ROLLBACK", "Backup", job.id, null, {}).catch(() => {});
      res.json(serializeJob(updated));
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : "Rollback failed").slice(0, 1000);
      res.status(500).json({ error: message });
    } finally {
      activeWorkerLock = false;
    }
  });

  // Explicit cleanup of retained old tables/files after a successful
  // restore. Never automatic.
  app.post("/api/admin/backups/jobs/:id/cleanup-old", requireAuth, requireRole("ADMIN"), writeLimiter, async (req, res) => {
    if (req.body?.confirm !== true) return res.status(400).json({ error: "Confirm permanent deletion of the retained old store data." });
    const job = await prisma.backupJob.findUnique({ where: { id: String(req.params.id) } });
    const summary = job?.summary as Record<string, any> | null;
    if (!job || summary?.kind !== "phase4-restore" || job.status !== "COMPLETED") {
      return res.status(404).json({ error: "Completed restore job not found" });
    }
    const engine = await loadRestoreEngine();
    const working = JSON.parse(JSON.stringify(summary));
    await engine.cleanupRetainedOldData(working);
    const updated = await prisma.backupJob.update({
      where: { id: job.id }, data: { summary: working as never },
    });
    await recordActivity(req, "RESTORE_CLEANUP_OLD", "Backup", job.id, null, {}).catch(() => {});
    res.json(serializeJob(updated));
  });
}
