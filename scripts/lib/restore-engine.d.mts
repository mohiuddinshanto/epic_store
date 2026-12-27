export function initialRestoreSummary(options: {
  jobId: string; archiveName: string; archivePath: string; backupDir: string;
  databaseName: string; uploadsDir: string; oldBaseUrl?: string | null;
}): Record<string, unknown>;
export function stepRestore(summary: Record<string, unknown>, options?: { drainCheck?: () => Promise<boolean> }): Promise<Record<string, unknown>>;
export function restoreProgress(summary: Record<string, unknown>): number;
export function rollbackRestore(summary: Record<string, unknown>): Promise<Record<string, unknown>>;
export function cleanupRetainedOldData(summary: Record<string, unknown>): Promise<Record<string, unknown>>;
