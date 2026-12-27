export function initialBackupSummary(options: {
  jobId: string;
  backupDir: string;
  databaseName: string;
  appVersion?: string;
}): Record<string, unknown> & { finalName: string };
export function stepBackup(
  summary: Record<string, unknown>,
  options?: { drainCheck?: () => Promise<boolean> },
): Promise<Record<string, unknown>>;
export function backupProgress(summary: Record<string, unknown>): number;
export function discardIncompleteBackup(summary: Record<string, unknown>): Promise<void>;
export const EXCLUDED_TABLES: string[];
export function isExcludedTable(name: string): boolean;
export function currentSchemaFingerprint(env?: NodeJS.ProcessEnv): Promise<string>;
