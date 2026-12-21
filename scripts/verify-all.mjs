import "dotenv/config";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureMariaDB } from "./ensure-mariadb.mjs";

const ROOT = process.cwd();
const RESULT_PATH = join(ROOT, "backups", "verify-all-result.json");
const args = process.argv.slice(2);
const confirm = args.find(a => a.startsWith("--confirm-db="))?.slice("--confirm-db=".length) || "verify_all_test";
if (!/^[A-Za-z0-9_]+_test$/.test(confirm)) throw new Error("--confirm-db must end with _test");
const branch = execFileSync("git", ["branch", "--show-current"], { cwd: ROOT, encoding: "utf8" }).trim();
if (branch !== "backup-system") throw new Error(`verify:all requires branch backup-system (current: ${branch})`);

const baseUrl = new URL(process.env.DATABASE_URL || "");
baseUrl.pathname = `/${confirm}`;
const ensure = await ensureMariaDB({ databaseUrl: baseUrl.toString() });
if (ensure.status !== "OK") {
  console.error(`[verify-all] MariaDB unavailable (${ensure.level}): ${ensure.error}`);
  process.exit(2);
}

const suites = [
  { id: "Phase1-3", cmd: ["scripts/verify-phase3.mjs", `--confirm-db=${confirm}`, "--no-commit"] },
  { id: "Phase4", cmd: ["scripts/verify-phase4.mjs", `--confirm-db=${confirm}`, "--no-commit"] },
  { id: "Phase5", cmd: ["scripts/verify-phase5.mjs", `--confirm-db=${confirm}`, "--no-commit"] },
];

const results = [];
let failures = 0;

for (const suite of suites) {
  const started = Date.now();
  const code = await new Promise((resolveRun, rejectRun) => {
    const proc = spawn(process.execPath, suite.cmd, { cwd: ROOT, env: { ...process.env, DATABASE_URL: baseUrl.toString() }, stdio: "inherit" });
    proc.once("error", rejectRun);
    proc.once("close", c => resolveRun(c ?? 1));
  });
  const ms = Date.now() - started;
  if (code !== 0) failures += 1;
  results.push({ suite: suite.id, status: code === 0 ? "PASS" : "FAIL", durationMs: ms, exitCode: code });
}

await mkdir(join(ROOT, "backups"), { recursive: true });
await writeFile(RESULT_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), branch, database: confirm, results }, null, 2), "utf8");
console.log("\n=== VERIFY ALL SUMMARY ===");
console.log("Suite | Status | Duration (s)");
console.log("---|---|---");
for (const r of results) console.log(`${r.suite} | ${r.status} | ${(r.durationMs / 1000).toFixed(1)}`);
console.log(`[verify-all] result=${RESULT_PATH}`);
if (failures) process.exitCode = 1;
