import "dotenv/config";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import lockModule from "./lib/restore-lock.cjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const args = process.argv.slice(2);
const archive = resolve(args.find(arg => !arg.startsWith("--")) || "");
const filesDest = resolve(args.find(arg => arg.startsWith("--files-dest="))?.slice("--files-dest=".length) || "");
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
if (!args.some(arg => !arg.startsWith("--")) || !args.some(arg => arg.startsWith("--files-dest="))) throw new Error("Usage: node scripts/test-restore-startup-recovery.mjs <archive.zip> --files-dest=<path> --confirm-db=<name>");
const port = Number(process.env.RECOVERY_TEST_PORT || 3127);
const base = `http://127.0.0.1:${port}`;
const restoreScript = fileURLToPath(new URL("./restore-backup.mjs", import.meta.url));
const tsxCli = resolve("node_modules/tsx/dist/cli.mjs");
const results = [];
async function waitForPhase(child, expectedPhase, expectedState) {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`Restore exited before ${expectedPhase}/${expectedState || "*"}: ${child.restoreOutput}`);
    try { const record = JSON.parse(await readFile(lockModule.lockPath(target.database), "utf8")); if (record.phase === expectedPhase && (!expectedState || record.databaseCutoverState === expectedState)) return record; } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 30));
  }
  throw new Error(`Timed out waiting for ${expectedPhase}/${expectedState || "*"}`);
}
async function startApp() {
  const child = spawn(process.execPath, [tsxCli, "server.js", "--dev"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  child.stderr.on("data", chunk => { output += chunk.toString(); });
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error(`App exited before listen: ${output.slice(-1000)}`);
    try { const response = await fetch(`${base}/api/store/status`); if (response.status === 200) return { child, output }; } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  }
  child.kill("SIGTERM"); throw new Error(`App did not become healthy: ${output.slice(-1000)}`);
}
async function stopApp(child) { if (child.exitCode === null) child.kill("SIGTERM"); await new Promise(resolvePromise => child.once("close", resolvePromise)); }
async function orderCount() {
  const url = new URL(process.env.DATABASE_URL);
  const connection = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: target.database });
  try { const [[row]] = await connection.query("SELECT COUNT(*) AS n FROM `Order`"); return Number(row.n); }
  finally { await connection.end(); }
}
const cases = [
  { name: "during-import", flags: ["--hold-during-import-ms=15000"], phase: "IMPORT_DATABASE", state: "NOT_STARTED" },
  { name: "old-database-preserved", flags: ["--hold-after-old-rename-ms=15000"], phase: "DATABASE_CUTOVER", state: "OLD_DATABASE_PRESERVED" },
  { name: "after-database-swap", flags: ["--hold-after-swap-ms=15000"], phase: "DATABASE_CUTOVER", state: "DATABASE_SWAPPED" },
];
for (const scenario of cases) {
  const before = await orderCount();
  const restore = spawn(process.execPath, [restoreScript, archive, `--confirm-db=${target.database}`, "--files-dest", filesDest, "--on-conflict=skip-identical", ...scenario.flags], { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  restore.restoreOutput = "";
  restore.stdout.setEncoding("utf8"); restore.stderr.setEncoding("utf8");
  restore.stdout.on("data", data => { restore.restoreOutput += data; }); restore.stderr.on("data", data => { restore.restoreOutput += data; });
  const saved = await waitForPhase(restore, scenario.phase, scenario.state);
  const restoreClosed = new Promise(resolvePromise => restore.once("close", resolvePromise));
  restore.kill("SIGKILL");
  await restoreClosed;
  const app = await startApp();
  try {
    const after = await orderCount();
    if (after !== before) throw new Error(`${scenario.name}: expected ${before} orders after recovery, found ${after}`);
    if (!app.output.includes("[restore-recovery] recovered stale restore")) throw new Error(`${scenario.name}: startup did not report stale recovery`);
    results.push({ point: scenario.name, databaseCutoverState: saved.databaseCutoverState, ordersBefore: before, ordersAfter: after, apiStatus: 200, startupRecoveryLogged: true });
  } finally { await stopApp(app.child); }
}
console.log(JSON.stringify({ status: "PASS", database: target.database, results }, null, 2));
