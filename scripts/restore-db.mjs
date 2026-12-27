import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { config } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

config();
const backupFile = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
if (!backupFile) throw new Error("Usage: node scripts/restore-db.mjs <verified-backup.sql> --confirm-db=<database>");
const { url, database } = requireConfirmedDatabase(process.env.DATABASE_URL, process.argv);
const sql = await readFile(backupFile, "utf8");
const candidates = [process.env.MYSQL_PATH, "mysql", "C:\\xampp\\mysql\\bin\\mysql.exe"].filter(Boolean);
// Credentials are passed via MYSQL_PWD, never on the command line (avoids exposing
// the password in the process argument list).
const password = decodeURIComponent(url.password || "");
const env = { ...process.env };
if (password) env.MYSQL_PWD = password;
else delete env.MYSQL_PWD;
const args = ["--host", decodeURIComponent(url.hostname), "--port", url.port || "3306", "--user", decodeURIComponent(url.username), database];
let invoked = false;
for (const bin of candidates) {
  const result = spawnSync(bin, args, { input: sql, encoding: "utf8", env, stdio: ["pipe", "inherit", "inherit"] });
  if (result.error?.code === "ENOENT") continue;
  invoked = true;
  if (result.status !== 0) process.exit(result.status ?? 1);
  break;
}
if (!invoked) throw new Error("mysql client not found; set MYSQL_PATH to the client executable");
console.log(`[restore] completed database=${database}`);
