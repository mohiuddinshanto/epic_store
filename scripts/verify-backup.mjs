import { resolve } from "node:path";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";

const archive = process.argv[2];
if (!archive || process.argv.length !== 3) {
  console.error("Usage: node scripts/verify-backup.mjs <archive.zip>");
  process.exit(2);
}

try {
  const result = await verifyBackupArchive(resolve(archive));
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(JSON.stringify({ status: "FAILED", reason: error instanceof Error ? error.message : "unknown verification error" }, null, 2));
  process.exitCode = 1;
}
