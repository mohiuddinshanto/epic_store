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
  const [largeHint, setLargeHint] = useState("");
  const [loading, setLoading] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [creating, setCreating] = useState(false);

  // Restore form state
  const [selectedArchive, setSelectedArchive] = useState("");
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [storageDest, setStorageDest] = useState<"local" | "s3">("local");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [oldBaseUrl, setOldBaseUrl] = useState("");
  const [oldAppKey, setOldAppKey] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [validationResult, setValidationResult] = useState<{ valid: boolean; report?: Record<string, unknown>; error?: string } | null>(null);
  const [validating, setValidating] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/backups");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load backups");
      setArchives(data.archives || []);
      setJobs(data.jobs || []);
      setDatabaseName(data.databaseName || "");
      setLargeHint(data.largeArchiveHint || "");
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
    const timer = setInterval(() => { void load(); }, 2000);
    return () => clearInterval(timer);
  }, [activeJob, load]);

  async function createBackup() {
    setCreating(true);
    try {
      const res = await fetch("/api/admin/backups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(passphrase ? { passphrase } : {}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Backup could not be started");
      setPassphrase("");
      toast.success("Full backup started");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Backup failed to start");
    } finally {
      setCreating(false);
    }
  }

  async function deleteArchive(name: string) {
    if (!window.confirm(`Delete backup archive "${name}" permanently?`)) return;
    try {
      const res = await fetch(`/api/admin/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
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
        body: JSON.stringify({
          archiveName: selectedArchive,
          passphrase: restorePassphrase || undefined,
          storageDest,
          publicBaseUrl: publicBaseUrl || undefined,
          onConflict: "skip-identical",
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.valid) {
        setValidationResult({ valid: false, error: data.error || "Validation failed" });
        toast.error(data.error || "Archive validation failed");
      } else {
        setValidationResult({ valid: true, report: data.report });
        toast.success("Archive validated successfully");
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Validation failed";
      setValidationResult({ valid: false, error: msg });
      toast.error(msg);
    } finally {
      setValidating(false);
    }
  }

  async function runRestore() {
    if (!selectedArchive) return toast.error("Choose a backup archive first");
    if (confirmation !== "RESTORE" && confirmation !== databaseName) {
      return toast.error(`Type RESTORE or ${databaseName} to confirm.`);
    }
    setRestoring(true);
    try {
      const res = await fetch("/api/admin/backups/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          archiveName: selectedArchive,
          confirmation,
          passphrase: restorePassphrase || undefined,
          storageDest,
          publicBaseUrl: publicBaseUrl || undefined,
          oldBaseUrl: oldBaseUrl || undefined,
          oldAppEncryptionKey: oldAppKey || undefined,
          onConflict: "skip-identical",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Restore could not be started");
      setConfirmation("");
      setRestorePassphrase("");
      setOldAppKey("");
      toast.success("Restore job started");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Restore failed to start");
    } finally {
      setRestoring(false);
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
        </div>

        <div className="grid gap-3 pt-2 sm:grid-cols-[1fr_auto] items-end">
          <Input
            type="password"
            label="Optional archive passphrase (min 8 characters)"
            labelPlacement="outside"
            placeholder="Leave empty for unencrypted ZIP"
            value={passphrase}
            onValueChange={setPassphrase}
            autoComplete="new-password"
          />
          <Button color="primary" isLoading={creating} isDisabled={Boolean(activeJob)} onPress={() => void createBackup()}>
            Create Full Backup
          </Button>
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
          </div>
        )}
      </div>

      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-3">
        <h3 className="text-base font-semibold text-gray-900">Backup History</h3>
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
                  <Button size="sm" variant="flat" as="a" href={`/api/admin/backups/${encodeURIComponent(item.name)}/download`}>
                    Download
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
          <Button variant="bordered" isLoading={validating} onPress={() => void validateRestore()}>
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
          <Button color="warning" isLoading={restoring} isDisabled={!validationResult?.valid || Boolean(activeJob)} onPress={() => void runRestore()}>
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
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
