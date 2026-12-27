"use client";

import { Button, Input } from "@heroui/react";
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";

type BackupArchive = { name: string; size: number; createdAt: string; encrypted: boolean };
type BackupJob = {
  id: string;
  type: string;
  status: string;
  phase: string;
  progress: number;
  archiveName: string | null;
  archiveSize: number | null;
  encrypted: boolean;
  storageType: string | null;
  databaseName: string | null;
  actorEmail: string | null;
  summary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
};

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) { value /= 1024; idx += 1; }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function BackupPanel() {
  const [archives, setArchives] = useState<BackupArchive[]>([]);
  const [jobs, setJobs] = useState<BackupJob[]>([]);
  const [databaseName, setDatabaseName] = useState("");
  const [restoreEnabled, setRestoreEnabled] = useState(false);
  const [largeHint, setLargeHint] = useState("");
  const [maintenance, setMaintenance] = useState<{ active: boolean; mode: string; inactivityTimeoutMinutes: number } | null>(null);
  const [loading, setLoading] = useState(true);
  // In-page confirmation: native window.confirm can be suppressed by the
  // browser ("prevent additional dialogs"), which silently returns true
  // and would delete/unlock/restore without the operator confirming.
  const [confirmState, setConfirmState] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null);
  const askConfirm = useCallback((message: string) => new Promise<boolean>((resolve) => {
    setConfirmState({ message, resolve });
  }), []);
  const [creating, setCreating] = useState(false);

  // Restore form state
  const [selectedArchive, setSelectedArchive] = useState("");
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [storageDest, setStorageDest] = useState<"local" | "s3">("local");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [oldBaseUrl, setOldBaseUrl] = useState("");
  const [oldAppKey, setOldAppKey] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [validationResult, setValidationResult] = useState<{ valid: boolean; report?: Record<string, unknown>; error?: string } | null>(null);
  const [validating, setValidating] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/backups");
      const data = await res.json();
      // Restore cutover deletes the operator session by design; the
      // sign-in screen that follows is the feedback, not an error toast.
      if (res.status === 401) return;
      if (!res.ok) throw new Error(data.error || "Could not load backups");
      setArchives(data.archives || []);
      setJobs(data.jobs || []);
      setDatabaseName(data.databaseName || "");
      setRestoreEnabled(data.restoreEnabled === true);
      setLargeHint(data.largeArchiveHint || "");
      setMaintenance(data.maintenance || null);
      if (data.archives?.length) setSelectedArchive(prev => prev || data.archives[0].name);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load backups");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const activeJob = jobs.find(j => j.status === "RUNNING" || j.status === "QUEUED");
  useEffect(() => {
    if (!activeJob) return;
    const timer = setInterval(() => { void load(); }, 10000);
    return () => clearInterval(timer);
  }, [activeJob, load]);

  const [stepping, setStepping] = useState(false);
  const [downloading, setDownloading] = useState("");

  async function stepJob(jobId: string) {
    setStepping(true);
    try {
      // Drive the backup one bounded step at a time. If this tab closes,
      // the checkpoint stays on the server and Resume continues it.
      for (let i = 0; i < 10000; i += 1) {
        const res = await fetch(`/api/admin/backups/jobs/${jobId}/step`, { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
          // Restore cutover replaced the accounts and deleted this
          // session. The job is checkpointed on the server: signing in
          // again with the archived admin credentials and pressing
          // Resume continues it. This is expected, not a failure.
          toast("Restore reached cutover and this session ended. Sign in again with the archived admin credentials, then press Resume to finish.");
          return null;
        }
        if (!res.ok) throw new Error(data.error || "Backup step failed");
        await load();
        if (data.status === "COMPLETED") {
          toast.success("Completed and verified");
          return data;
        }
        if (["FAILED", "INVALID", "ROLLED_BACK"].includes(data.status)) {
          throw new Error(data.errorMessage || data.summary?.error || `Job ${String(data.status).toLowerCase()}`);
        }
      }
      throw new Error("Backup is taking unusually many steps; it is checkpointed and can be resumed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Backup failed");
      await load();
    } finally {
      setStepping(false);
    }
  }

  async function createBackup() {
    const confirmed = await askConfirm(
      "Create a full backup now?\n\nOrders, checkout and other changes will be BLOCKED while the backup runs. "
      + "Keep this tab open until it finishes. If the tab closes, reopen Backup & Restore and press Resume — "
      + "the backup continues from its checkpoint. If nobody resumes it within the inactivity timeout, "
      + "it is marked invalid and the store unlocks automatically.",
    );
    if (!confirmed) return;
    setCreating(true);
    try {
      const res = await fetch("/api/admin/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Backup could not be started");
      toast.success("Full backup started");
      await load();
      if (data.id) await stepJob(data.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Backup failed to start");
    } finally {
      setCreating(false);
    }
  }

  async function unlockBackup(jobId: string) {
    const confirmed = await askConfirm(
      "Unlock the store now?\n\nThe active backup will be marked INVALID and its incomplete files discarded. "
      + "Completed backups are never deleted by unlocking.",
    );
    if (!confirmed) return;
    try {
      const res = await fetch(`/api/admin/backups/jobs/${jobId}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Unlock failed");
      toast.success("Store unlocked; incomplete backup discarded");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unlock failed");
    }
  }

  async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  // Resumable, verified chunked download. Browsers with the File System
  // Access API (Chrome/Edge) stream chunks into one ZIP file and can resume
  // into the same file. Other browsers cannot write large files directly,
  // so each chunk is saved as a numbered part file to join afterwards, or
  // the plain Download link can be used for small archives.
  async function downloadArchive(name: string) {
    setDownloading(name);
    try {
      const manifestRes = await fetch(`/api/admin/backups/${encodeURIComponent(name)}/download-manifest`);
      const manifest = await manifestRes.json();
      if (!manifestRes.ok) throw new Error(manifest.error || "Could not start download");
      // Small/medium archives: collect verified chunks and save via a
      // normal browser download. The File System Access write path was
      // observed producing 0-byte files in Chrome on Windows, so it is
      // only used for large archives that cannot fit in memory.
      const useBlobDownload = manifest.size <= 256 * 1024 * 1024;
      const picker = useBlobDownload ? undefined : (window as unknown as {
        showSaveFilePicker?: (options: unknown) => Promise<{
          createWritable: (options?: unknown) => Promise<{
            write: (data: ArrayBuffer) => Promise<void>;
            seek: (position: number) => Promise<void>;
            close: () => Promise<void>;
          }>;
        }>;
      }).showSaveFilePicker;
      const resumeKey = `backup-download:${name}:${manifest.size}`;
      let startChunk = useBlobDownload ? 0 : Number(localStorage.getItem(resumeKey) || 0);
      if (!Number.isInteger(startChunk) || startChunk < 0 || startChunk >= manifest.chunkCount) startChunk = 0;
      let writable: Awaited<ReturnType<Awaited<ReturnType<NonNullable<typeof picker>>>["createWritable"]>> | null = null;
      if (picker) {
        const handle = await picker({
          suggestedName: name,
          types: [{ description: "ZIP archive", accept: { "application/zip": [".zip"] } }],
        });
        writable = await handle.createWritable(startChunk > 0 ? { keepExistingData: true } : undefined);
        if (startChunk > 0) await writable.seek(startChunk * manifest.chunkBytes);
      } else if (startChunk > 0) {
        toast("This browser saves numbered part files; resuming from part " + (startChunk + 1) + ".");
      }
      const blobParts: ArrayBuffer[] = [];
      let writtenBytes = startChunk * manifest.chunkBytes;
      for (let chunk = startChunk; chunk < manifest.chunkCount; chunk += 1) {
        const res = await fetch(`/api/admin/backups/${encodeURIComponent(name)}/download?chunk=${chunk}`);
        if (!res.ok) throw new Error(`Download chunk ${chunk + 1} failed; press Download again to resume.`);
        const buffer = await res.arrayBuffer();
        const expected = res.headers.get("x-chunk-sha256");
        if (expected && (await sha256Hex(buffer)) !== expected) {
          throw new Error(`Download chunk ${chunk + 1} failed checksum verification; press Download again to resume.`);
        }
        writtenBytes += buffer.byteLength;
        if (useBlobDownload) {
          blobParts.push(buffer);
        } else if (writable) {
          await writable.write(buffer);
        } else {
          const partName = `${name}.part${String(chunk + 1).padStart(3, "0")}`;
          const url = URL.createObjectURL(new Blob([buffer], { type: "application/octet-stream" }));
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = partName;
          anchor.click();
          URL.revokeObjectURL(url);
        }
        localStorage.setItem(resumeKey, String(chunk + 1));
        toast.success(`Downloaded part ${chunk + 1} of ${manifest.chunkCount}`);
      }
      if (writable) await writable.close();
      if (useBlobDownload) {
        const blob = new Blob(blobParts, { type: "application/zip" });
        if (blob.size !== manifest.size) {
          throw new Error(`Download incomplete: got ${blob.size} of ${manifest.size} bytes; press Download again.`);
        }
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } else if (writtenBytes < manifest.size) {
        throw new Error(`Download incomplete: wrote ${writtenBytes} of ${manifest.size} bytes; press Download again to resume.`);
      }
      localStorage.removeItem(resumeKey);
      toast.success((useBlobDownload || picker)
        ? "Backup downloaded and every chunk verified"
        : "All parts downloaded and verified. Join them in order (for example: copy /b name.zip.part001+name.zip.part002 name.zip) before restoring.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.error(error instanceof Error ? error.message : "Download failed; press Download again to resume.");
    } finally {
      setDownloading("");
    }
  }


  const [uploading, setUploading] = useState(false);
  const [uploadReport, setUploadReport] = useState<{
    valid?: boolean;
    compatible?: boolean | null;
    sourceDatabase?: string;
    createdAt?: string;
    tableCount?: number;
    totalRows?: number;
    fileCount?: number;
  } | null>(null);

  // Chunked resumable upload: hash the file, send 4 MiB chunks with
  // per-chunk SHA-256, resume by asking the server which chunks are
  // missing, then step assembly + validation. No store data changes.
  async function uploadArchive(file: File) {
    setUploading(true);
    setUploadReport(null);
    try {
      const wholeHash = await sha256Hex(await file.arrayBuffer());
      const resumeKey = `backup-upload:${file.name}:${file.size}:${wholeHash}`;
      let uploadId = localStorage.getItem(resumeKey) || "";
      let chunkBytes = 4 * 1024 * 1024;
      let missing: number[] | null = null;
      if (uploadId) {
        const status = await fetch(`/api/admin/backups/upload/${uploadId}`);
        if (status.ok) {
          const data = await status.json();
          if (data.status === "RUNNING" && data.summary?.phase === "RECEIVING") {
            missing = data.missingChunks;
            chunkBytes = data.summary.chunkBytes;
          } else uploadId = "";
        } else uploadId = "";
      }
      if (!uploadId) {
        const res = await fetch("/api/admin/backups/upload/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, size: file.size, sha256: wholeHash }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Upload could not be started");
        uploadId = data.uploadId;
        chunkBytes = data.chunkBytes;
        missing = Array.from({ length: data.chunkCount }, (_, i) => i);
        localStorage.setItem(resumeKey, uploadId);
      }
      for (const index of missing ?? []) {
        const slice = file.slice(index * chunkBytes, Math.min(file.size, (index + 1) * chunkBytes));
        const buffer = await slice.arrayBuffer();
        const res = await fetch(`/api/admin/backups/upload/${uploadId}/chunk/${index}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", "x-chunk-sha256": await sha256Hex(buffer) },
          body: buffer,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Chunk ${index + 1} failed; select the same file again to resume.`);
        toast.success(`Uploaded chunk ${data.received} of ${data.chunkCount}`);
      }
      const done = await stepJob(uploadId);
      localStorage.removeItem(resumeKey);
      setUploadReport(done?.summary?.report ?? null);
      if (done?.summary?.archiveName) setSelectedArchive(done.summary.archiveName);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Upload failed; select the same file again to resume.");
    } finally {
      setUploading(false);
    }
  }

  async function deleteArchive(name: string) {
    if (!await askConfirm(`Delete backup archive "${name}" permanently?`)) return;
    try {
      const res = await fetch(`/api/admin/backups/${encodeURIComponent(name)}?confirm=${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Delete failed");
      toast.success("Backup deleted");
      if (selectedArchive === name) setSelectedArchive("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Delete failed");
    }
  }

  async function validateRestore() {
    if (!selectedArchive) return toast.error("Choose a backup archive first");
    setValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch("/api/admin/backups/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archiveName: selectedArchive }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Validation could not be started");
      const done = await stepJob(data.id);
      const report = done?.summary?.report;
      if (report?.valid) {
        setValidationResult({ valid: true, report });
        toast.success("Archive validated successfully");
      } else {
        setValidationResult({ valid: false, error: report?.error || "Validation failed", report });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Validation failed";
      setValidationResult({ valid: false, error: msg });
      toast.error(msg);
    } finally {
      setValidating(false);
      await load();
    }
  }

  async function runRestore() {
    if (!selectedArchive) return toast.error("Choose a backup archive first");
    if (confirmation !== "RESTORE" && confirmation !== databaseName) {
      return toast.error(`Type RESTORE or ${databaseName} to confirm.`);
    }
    const confirmed = await askConfirm(
      "Restore this backup now?\n\nOrders and changes will be blocked. A verified safety backup is taken first. "
      + "Current products, orders, accounts and settings will be replaced by the archive. "
      + "Old data is retained for rollback until you delete it. You will sign in again with the archived admin credentials.",
    );
    if (!confirmed) return;
    setRestoring(true);
    try {
      const res = await fetch("/api/admin/backups/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          archiveName: selectedArchive,
          confirmation,
          accountPassword,
          oldBaseUrl: oldBaseUrl || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Restore could not be started");
      setConfirmation("");
      setAccountPassword("");
      toast.success("Restore started");
      const done = await stepJob(data.id);
      const secrets = done?.summary?.secretsNeedReentry ?? [];
      if (secrets.length) {
        toast.error(`Restore complete, but these secrets must be re-entered in Settings: ${secrets.join(", ")}`);
      }
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Restore failed");
      await load();
    } finally {
      setRestoring(false);
    }
  }

  async function rollbackRestore(jobId: string) {
    if (!await askConfirm("Roll back this restore? The retained old store data will become live again.")) return;
    try {
      const res = await fetch(`/api/admin/backups/jobs/${jobId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Rollback failed");
      toast.success("Restore rolled back; old store data is live again");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Rollback failed");
    }
  }

  async function cleanupOldData(jobId: string) {
    if (!await askConfirm("Permanently delete the retained old store data from this restore? Rollback will no longer be possible.")) return;
    try {
      const res = await fetch(`/api/admin/backups/jobs/${jobId}/cleanup-old`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Cleanup failed");
      toast.success("Retained old data deleted");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Cleanup failed");
    }
  }

  if (loading) return <div className="p-4 text-sm text-gray-500">Loading backups...</div>;

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold text-gray-900">Backup & Restore</h2>
          <p className="text-sm text-gray-600">
            Database: <span className="font-mono">{databaseName || "configured"}</span>. {largeHint}
          </p>
          {!restoreEnabled && <p className="text-sm text-amber-800">Restore is disabled until the hosting provider confirms database staging privileges and persistent recovery storage.</p>}
        </div>

        <p className="text-sm text-amber-800">
          Warning: orders, checkout and other changes are blocked while a full backup runs.
          The ZIP contains password hashes and customer data — keep your copy somewhere private.
          Checksums prove the file was not corrupted; they do not prove who created it.
        </p>
        {maintenance?.active && (
          <p className="text-sm font-medium text-red-700">
            The store is currently read-only for backup maintenance. It unlocks when the backup finishes,
            when you unlock it manually, or after {maintenance.inactivityTimeoutMinutes} minutes without progress.
          </p>
        )}
        <div className="flex flex-wrap gap-2 pt-2">
          <Button color="primary" isLoading={creating || stepping} isDisabled={Boolean(activeJob)} onPress={() => void createBackup()}>
            Create Full Backup
          </Button>
          {activeJob?.type === "BACKUP" && (
            <>
              <Button variant="bordered" isLoading={stepping} onPress={() => void stepJob(activeJob.id)}>
                Resume Backup
              </Button>
              <Button color="danger" variant="flat" isDisabled={stepping} onPress={() => void unlockBackup(activeJob.id)}>
                Unlock Store (invalidate backup)
              </Button>
            </>
          )}
        </div>

        {activeJob && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 space-y-2">
            <div className="flex justify-between font-medium">
              <span>{activeJob.type} in progress: {activeJob.phase}</span>
              <span>{activeJob.progress}%</span>
            </div>
            <div className="h-2 w-full rounded-full bg-blue-200 overflow-hidden">
              <div className="h-full bg-blue-600 transition-all" style={{ width: `${activeJob.progress}%` }} />
            </div>
            {(() => {
              const counters = (activeJob.summary?.counters ?? {}) as Record<string, number>;
              return (
                <div className="text-xs">
                  Tables {counters.tablesDone ?? 0}/{counters.tablesTotal ?? 0} · Rows {(counters.rowsDone ?? 0).toLocaleString()} ·{" "}
                  Images {counters.filesHashed ?? 0}/{counters.filesTotal ?? 0} ·{" "}
                  Archive {formatBytes(counters.archiveBytes ?? 0)} · Verified {counters.entriesVerified ?? 0}/{counters.entriesTotal ?? 0}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-3">
        <h3 className="text-base font-semibold text-gray-900">Backup History</h3>
        <p className="text-sm text-amber-800">Uploaded archives are validated in steps. Checksums prove the file was not corrupted; they do not prove who created it.</p>
        {archives.length === 0 ? (
          <p className="text-sm text-gray-500">No backup archives found yet.</p>
        ) : (
          <div className="divide-y divide-gray-100">
            {archives.map(item => (
              <div key={item.name} className="py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="font-mono text-xs sm:text-sm text-gray-900 break-all">{item.name}</div>
                  <div className="text-xs text-gray-500 flex flex-wrap gap-2 mt-1">
                    <span>{formatBytes(item.size)}</span>
                    <span>{new Date(item.createdAt).toLocaleString()}</span>
                    <span className={item.encrypted ? "text-amber-700 font-medium" : "text-emerald-700 font-medium"}>
                      {item.encrypted ? "Encrypted (AES-256-GCM)" : "Standard ZIP"}
                    </span>
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <Button size="sm" variant="flat" isLoading={downloading === item.name} onPress={() => void downloadArchive(item.name)}>
                    Download (resumable)
                  </Button>
                  <Button size="sm" color="danger" variant="flat" onPress={() => void deleteArchive(item.name)}>
                    Delete
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>


      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-3">
        <h3 className="text-base font-semibold text-gray-900">Upload Backup ZIP</h3>
        <p className="text-sm text-gray-600">
          Uploads in 4 MiB chunks and can resume if interrupted — select the same file again.
          Validation checks format, schema compatibility, checksums, paths and SQL structure.
          No store data changes during upload or validation.
        </p>
        <input
          type="file"
          accept=".zip,application/zip"
          disabled={uploading || Boolean(activeJob)}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void uploadArchive(file);
            event.target.value = "";
          }}
        />
        {uploading && <p className="text-sm text-blue-800">Uploading and validating… keep this tab open.</p>}
        {uploadReport && (
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm space-y-1">
            <div>Valid: {uploadReport.valid ? "yes" : "no"} · Compatible with this store: {uploadReport.compatible === null ? "unknown (older archive)" : uploadReport.compatible ? "yes" : "no"}</div>
            <div>Source database: {uploadReport.sourceDatabase || "unknown"} · Created: {uploadReport.createdAt || "unknown"}</div>
            <div>Tables: {uploadReport.tableCount ?? "?"} · Rows: {uploadReport.totalRows ?? "?"} · Images: {uploadReport.fileCount ?? "?"}</div>
            <div className="text-amber-800">Checksums prove integrity, not who created the file.</div>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-4">
        <h3 className="text-base font-semibold text-gray-900">Restore from Backup</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-gray-700 flex flex-col gap-1">
            <span>Server-side backup archive</span>
            <select
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white"
              value={selectedArchive}
              onChange={e => { setSelectedArchive(e.target.value); setValidationResult(null); }}
            >
              <option value="">Select an archive...</option>
              {archives.map(a => <option key={a.name} value={a.name}>{a.name} ({formatBytes(a.size)})</option>)}
            </select>
          </label>
          <label className="text-sm text-gray-700 flex flex-col gap-1">
            <span>Destination storage</span>
            <select
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white"
              value={storageDest}
              onChange={e => setStorageDest(e.target.value === "s3" ? "s3" : "local")}
            >
              <option value="local">Local filesystem</option>
              <option value="s3">S3-compatible object storage</option>
            </select>
          </label>
          <Input label="Public base URL (optional)" labelPlacement="outside" placeholder="https://yourstore.com/uploads" value={publicBaseUrl} onValueChange={setPublicBaseUrl} />
          <Input label="Old base URL for rewrite (optional)" labelPlacement="outside" placeholder="https://oldstore.com/uploads" value={oldBaseUrl} onValueChange={setOldBaseUrl} />
          <Input type="password" label="Archive passphrase (if encrypted)" labelPlacement="outside" placeholder="Enter passphrase" value={restorePassphrase} onValueChange={setRestorePassphrase} autoComplete="off" />
          <Input type="password" label="Old APP_ENCRYPTION_KEY (never stored)" labelPlacement="outside" placeholder="Only if key changed" value={oldAppKey} onValueChange={setOldAppKey} autoComplete="off" />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="bordered" isLoading={validating} isDisabled={!restoreEnabled || !selectedArchive || Boolean(activeJob)} onPress={() => void validateRestore()}>
            Validate Archive (Dry Run)
          </Button>
        </div>

        {validationResult && (
          <div className={`rounded-lg border p-3 text-xs sm:text-sm ${validationResult.valid ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-900"}`}>
            {validationResult.valid ? (
              <div>
                <strong>Validated:</strong> {String(validationResult.report?.tableCount ?? "?")} tables, {String(validationResult.report?.totalRows ?? "?")} rows, {String(validationResult.report?.storageObjects ?? "?")} objects.
              </div>
            ) : (
              <div><strong>Validation failed:</strong> {validationResult.error}</div>
            )}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end pt-2 border-t border-gray-100">
          <Input
            label={`Type RESTORE or ${databaseName || "database name"} to confirm`}
            labelPlacement="outside"
            placeholder="RESTORE"
            value={confirmation}
            onValueChange={setConfirmation}
          />
          <Input
            type="password"
            label="Account password (verified for this restore)"
            labelPlacement="outside"
            value={accountPassword}
            onValueChange={setAccountPassword}
            autoComplete="current-password"
          />
          <Button color="warning" isLoading={restoring} isDisabled={!restoreEnabled || !validationResult?.valid || Boolean(activeJob)} onPress={() => void runRestore()}>
            Start Restore
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-3">
        <h3 className="text-base font-semibold text-gray-900">Recent Jobs</h3>
        {jobs.length === 0 ? (
          <p className="text-sm text-gray-500">No backup or restore jobs recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {jobs.slice(0, 10).map(job => (
              <div key={job.id} className="rounded-lg border border-gray-100 p-3 text-xs sm:text-sm flex flex-col gap-1">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium text-gray-900">{job.type} — {job.status} ({job.phase})</span>
                  <span className="text-gray-500">{new Date(job.createdAt).toLocaleString()}</span>
                </div>
                {job.archiveName && <div className="font-mono text-xs text-gray-600 break-all">{job.archiveName}</div>}
                {job.errorMessage && <div className="text-red-700 text-xs">{job.errorMessage}</div>}
                {job.type === "RESTORE" && job.status === "COMPLETED" && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button size="sm" color="warning" variant="flat" onPress={() => void rollbackRestore(job.id)}>
                      Roll Back Restore
                    </Button>
                    <Button size="sm" color="danger" variant="flat" onPress={() => void cleanupOldData(job.id)}>
                      Delete Retained Old Data
                    </Button>
                  </div>
                )}
                {job.type === "RESTORE" && ["RUNNING", "QUEUED"].includes(job.status) && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button size="sm" variant="bordered" isLoading={stepping} onPress={() => void stepJob(job.id)}>
                      Resume Restore
                    </Button>
                    <Button size="sm" color="warning" variant="flat" onPress={() => void rollbackRestore(job.id)}>
                      Roll Back
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {confirmState && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl">
            <p className="whitespace-pre-line text-sm text-gray-800">{confirmState.message}</p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="bordered" onPress={() => { confirmState.resolve(false); setConfirmState(null); }}>
                Cancel
              </Button>
              <Button color="primary" onPress={() => { confirmState.resolve(true); setConfirmState(null); }}>
                Confirm
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
