import "dotenv/config";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = process.cwd();
const RESULT_PATH = join(ROOT, "backups", "verify-phase3-result.json");
const required = ["M1", "M2", "M3", "M4", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "F1", "F2", "F3", "F4", "D1", "S1", "L1", "A1", "T1", "W1", "G1", "X1", "R1", "Q1"];
const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const onlyValue = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
if (onlyIndex >= 0 && (!onlyValue || onlyValue.startsWith("--"))) throw new Error("Usage: npm run verify:phase3 -- --only <ID,...> [--confirm-db=<name>] [--skip-slow]");
const selected = onlyValue ? onlyValue.split(",").map(value => value.trim()).filter(Boolean) : [...required];
for (const id of selected) if (!required.includes(id)) throw new Error(`Unknown Phase 3 check ID: ${id}`);
const skipSlow = args.includes("--skip-slow");
const confirm = args.find(value => value.startsWith("--confirm-db="))?.slice("--confirm-db=".length);
if (!confirm || !/^[A-Za-z0-9_]+_test$/.test(confirm)) throw new Error("Runner requires --confirm-db=<name ending _test>");
const branch = execFileSync("git", ["branch", "--show-current"], { cwd: ROOT, encoding: "utf8" }).trim();
if (branch !== "backup-system") throw new Error(`Phase 3 runner requires branch backup-system (current: ${branch})`);
const baseUrl = new URL(process.env.DATABASE_URL || "");
baseUrl.pathname = `/${confirm}`;
console.log(`[phase3-db] host=${baseUrl.hostname}:${baseUrl.port || 3306} database=${confirm}`);

const redactions = [decodeURIComponent(baseUrl.password), process.env.APP_ENCRYPTION_KEY, process.env.S3_ACCESS_KEY_ID, process.env.S3_SECRET_ACCESS_KEY].filter(value => value && value.length >= 4);
function redact(text) { let output = text; for (const value of redactions) output = output.replaceAll(value, "[redacted]"); return output; }

async function probeDatabaseReadOnly() {
  let conn;
  try {
    conn = await mysql.createConnection({
      host: baseUrl.hostname,
      port: Number(baseUrl.port || 3306),
      user: decodeURIComponent(baseUrl.username),
      password: decodeURIComponent(baseUrl.password),
      connectTimeout: 3000,
    });
    const [[row]] = await conn.query("SELECT 1 AS ok");
    if (Number(row?.ok) !== 1) throw new Error("Read-only SELECT 1 probe returned unexpected result");
    console.log(`[phase3-probe] PASS SELECT 1=1 on ${baseUrl.hostname}:${baseUrl.port || 3306}`);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "UNKNOWN";
    const message = redact(error instanceof Error ? error.message : String(error));
    const summary = `FAIL read-only SELECT 1 probe on ${baseUrl.hostname}:${baseUrl.port || 3306} (${code}): ${message}`;
    console.error(`[phase3-probe] ${summary}`);
    await mkdir(join(ROOT, "backups"), { recursive: true });
    await writeFile(RESULT_PATH, JSON.stringify({
      generatedAt: new Date().toISOString(),
      branch,
      target: { host: baseUrl.hostname, database: confirm },
      probe: { status: "FAIL", code, message },
      results: [],
    }, null, 2), "utf8");
    const progressPath = join(ROOT, "docs", "phase3-progress.md");
    const line = `\n- ${new Date().toISOString()} — ${summary} (aborted before any clone or check).\n`;
    await appendFile(progressPath, line, "utf8").catch(() => {});
    process.exit(2);
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
}

await probeDatabaseReadOnly();

const logRoot = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(join(tmpdir(), "phase3-runner-logs-")));
const results = [];
let failures = 0;
async function run(command, childArgs, label, env = {}) {
  const outPath = join(logRoot, `${label}.log`);
  const proc = spawn(command, childArgs, { cwd: ROOT, env: { ...process.env, DATABASE_URL: baseUrl.toString(), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = ""; let lastOutputAt = Date.now();
  proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", chunk => { const safe = redact(chunk); stdout += safe; void appendFile(outPath, safe); lastOutputAt = Date.now(); });
  proc.stderr.on("data", chunk => { const safe = redact(chunk); stderr += safe; void appendFile(outPath, safe); lastOutputAt = Date.now(); });
  const heartbeat = setInterval(() => { if (Date.now() - lastOutputAt >= 60_000) console.log(`[phase3] ${label} running; no new output for 60s; log=${outPath}`); }, 60_000);
  const result = await new Promise((resolveRun, reject) => { proc.once("error", reject); proc.once("close", (code, signal) => resolveRun({ code, signal })); });
  clearInterval(heartbeat);
  return { ...result, stdout, stderr, log: outPath };
}
function lastJson(text) {
  const match = [...text.matchAll(/\n\{/g)].at(-1);
  if (!match) throw new Error("No JSON evidence emitted by check command");
  return JSON.parse(text.slice(match.index + 1));
}
async function freshDatabase(source = "store_db_test") {
  const cloned = await run(process.execPath, ["scripts/clone-test-database.mjs", `--source=${source}`, `--confirm-db=${confirm}`], `clone-${source}`);
  if (cloned.code !== 0) throw new Error(`Fresh disposable database clone failed: ${cloned.stderr.slice(-1200)}`);
  return lastJson(cloned.stdout);
}
async function updateProgress(id, status, evidence) {
  const file = join(ROOT, "docs", "phase3-progress.md");
  let content = await readFile(file, "utf8");
  const pattern = new RegExp(`^\\| ${id} ([^|]+) \\| (TODO|PASS|FAIL) \\| ([^|]+) \\| ([^|]+) \\| ([^|]+) \\|$`, "m");
  const safeEvidence = redact(String(evidence).replaceAll("|", "/").replaceAll("\n", " "));
  if (!pattern.test(content)) throw new Error(`Progress row for ${id} was not found`);
  content = content.replace(pattern, (_line, name, _oldStatus, command, _oldEvidence, _commit) => `| ${id} ${name} | ${status} | \`${process.env.npm_lifecycle_event ? "npm run verify:phase3" : "node scripts/verify-phase3.mjs"} -- --only ${id} --confirm-db=${confirm}\` | ${safeEvidence} | ${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim()} |`);
  await writeFile(file, content, "utf8");
  execFileSync("git", ["add", "docs/phase3-progress.md"], { cwd: ROOT, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `Record Phase 3 check ${id} ${status.toLowerCase()}`], { cwd: ROOT, stdio: "ignore" });
}
async function runMatrix(id) {
  await freshDatabase();
  const result = await run(process.execPath, ["scripts/test-restore-cli-matrix.mjs", `--case=${id}`, `--confirm-db=${confirm}`], `matrix-${id}`);
  if (result.code !== 0) throw new Error(`${result.stderr.slice(-1500)}\n${result.stdout.slice(-1000)}`);
  const evidence = lastJson(result.stdout);
  if (evidence.status !== "PASS" || evidence.check !== id || evidence.dryRun !== "DRY_RUN_VALID" || evidence.dryRunNoChanges !== true) throw new Error("Matrix result did not prove restore and no-change dry-run");
  return evidence;
}
async function runProviderCheck(id) {
  await freshDatabase();
  const result = await run(process.execPath, ["scripts/test-storage-provider.mjs", "--provider-only", `--confirm-db=${confirm}`], `provider-${id}`);
  if (result.code !== 0) throw new Error(result.stderr.slice(-1500));
  const evidence = lastJson(result.stdout);
  const requiredText = { P1: "missing credentials", P2: "wrong bucket", P3: "unreachable endpoint", P6: "collisions passed", P7: "journalRollback", W1: "windowsJournalAcl" }[id];
  if (!evidence || evidence.status !== "PASS" || !JSON.stringify(evidence).includes(requiredText)) throw new Error(`${id} provider evidence was absent`);
  return evidence;
}
async function execute(id) {
  if (/^M[1-4]$/.test(id)) return runMatrix(id);
  if (["P1", "P2", "P3", "P6", "P7", "W1"].includes(id)) return runProviderCheck(id);
  throw new Error(`${id}: a dedicated executable check has not yet been implemented`);
}
await mkdir(join(ROOT, "backups"), { recursive: true });
for (const id of selected) {
  if (skipSlow && id === "X1") { results.push({ id, name: "100k backup and restore memory", status: "SKIP", evidence: "--skip-slow" }); continue; }
  if (skipSlow && id === "Q1") { results.push({ id, name: "Regression suites including browsers", status: "SKIP", evidence: "--skip-slow skips browser suites" }); continue; }
  const name = id;
  try {
    const evidence = await execute(id);
    const printable = JSON.stringify(evidence);
    await updateProgress(id, "PASS", printable);
    results.push({ id, name, status: "PASS", evidence });
  } catch (error) {
    failures += 1;
    const message = redact(error instanceof Error ? error.message : String(error));
    await updateProgress(id, "FAIL", message).catch(progressError => console.error(`[phase3] progress update failed for ${id}: ${progressError.message}`));
    results.push({ id, name, status: "FAIL", evidence: message });
  }
  await writeFile(RESULT_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), branch, target: { host: baseUrl.hostname, database: confirm }, results }, null, 2), "utf8");
}
console.log("ID | Name | Status | Evidence");
console.log("---|---|---|---");
for (const result of results) console.log(`${result.id} | ${result.name} | ${result.status} | ${JSON.stringify(result.evidence)}`);
console.log(`[phase3] result=${RESULT_PATH}`);
if (failures) process.exitCode = 1;
