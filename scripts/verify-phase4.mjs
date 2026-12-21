import "dotenv/config";
import { spawn, execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureMariaDB } from "./ensure-mariadb.mjs";

const ROOT = process.cwd();
const RESULT_PATH = join(ROOT, "backups", "verify-phase4-result.json");
const required = ["U1", "U2", "U3", "U4", "U5", "U6", "G1", "R1", "Q1"];
const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const onlyValue = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
if (onlyIndex >= 0 && (!onlyValue || onlyValue.startsWith("--"))) throw new Error("Usage: node scripts/verify-phase4.mjs --only <ID,...> --confirm-db=<name> [--skip-slow] [--no-commit]");
const selected = onlyValue ? onlyValue.split(",").map(v => v.trim()).filter(Boolean) : [...required];
for (const id of selected) if (!required.includes(id)) throw new Error(`Unknown Phase 4 check ID: ${id}`);
const skipSlow = args.includes("--skip-slow");
const noCommit = args.includes("--no-commit");
const confirm = args.find(v => v.startsWith("--confirm-db="))?.slice("--confirm-db=".length);
if (!confirm || !/^[A-Za-z0-9_]+_test$/.test(confirm)) throw new Error("Runner requires --confirm-db=<name ending _test>");
const branch = execFileSync("git", ["branch", "--show-current"], { cwd: ROOT, encoding: "utf8" }).trim();
if (branch !== "backup-system") throw new Error(`Phase 4 runner requires branch backup-system (current: ${branch})`);
const baseUrl = new URL(process.env.DATABASE_URL || "");
baseUrl.pathname = `/${confirm}`;
console.log(`[phase4-db] host=${baseUrl.hostname}:${baseUrl.port || 3306} database=${confirm}`);

const redactions = [decodeURIComponent(baseUrl.password), process.env.APP_ENCRYPTION_KEY, process.env.SETTINGS_ENC_KEY, process.env.VAPID_PRIVATE_KEY, process.env.OLD_APP_ENCRYPTION_KEY, process.env.OLD_SETTINGS_ENC_KEY].filter(v => v && v.length >= 6);
function redact(text) { let out = String(text ?? ""); for (const s of redactions) out = out.replaceAll(s, "[redacted]"); return out; }

const ensure = await ensureMariaDB({ databaseUrl: baseUrl.toString() });
if (ensure.status !== "OK") {
  console.error(`[phase4-probe] FAIL ensure-mariadb (${ensure.level}): ${redact(ensure.error)}`);
  process.exit(2);
}

const logRoot = await mkdtemp(join(tmpdir(), "phase4-runner-logs-"));
const results = [];
let failures = 0;

function run(command, childArgs, label, env = {}) {
  const outPath = join(logRoot, `${label}.log`);
  return new Promise((resolveRun, reject) => {
    const proc = spawn(command, childArgs, { cwd: ROOT, env: { ...process.env, DATABASE_URL: baseUrl.toString(), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", c => { const s = redact(c); stdout += s; void appendFile(outPath, s); });
    proc.stderr.on("data", c => { const s = redact(c); stderr += s; void appendFile(outPath, s); });
    proc.once("error", reject);
    proc.once("close", (code, signal) => resolveRun({ code, signal, stdout, stderr, log: outPath }));
  });
}

function lastJson(text) {
  const match = [...text.matchAll(/\n\{/g)].at(-1);
  if (!match) {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) return JSON.parse(trimmed);
    throw new Error(`No JSON evidence emitted: ${text.slice(-500)}`);
  }
  return JSON.parse(text.slice(match.index + 1));
}

async function freshDatabase(source = "store_db_test") {
  const cloned = await run(process.execPath, ["scripts/clone-test-database.mjs", `--source=${source}`, `--confirm-db=${confirm}`], `clone-${source}`);
  if (cloned.code !== 0) throw new Error(`Fresh DB clone failed: ${cloned.stderr.slice(-800)}`);
  return lastJson(cloned.stdout);
}

async function updateProgress(id, status, evidence) {
  if (noCommit) return;
  const file = join(ROOT, "docs", "phase4-progress.md");
  let content = await readFile(file, "utf8");
  const pattern = new RegExp(`^\\| ${id} ([^|]+) \\| (TODO|PASS|FAIL) \\| ([^|]+) \\| ([^|]+) \\| ([^|]+) \\|$`, "m");
  const safeEvidence = redact(String(evidence).replaceAll("|", "/").replaceAll("\r", " ").replaceAll("\n", " ")).slice(0, 500);
  if (!pattern.test(content)) throw new Error(`Progress row for ${id} not found`);
  content = content.replace(pattern, (_line, name) => `| ${id} ${name} | ${status} | \`node scripts/verify-phase4.mjs --only ${id} --confirm-db=${confirm}\` | ${safeEvidence} | ${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim()} |`);
  await writeFile(file, content, "utf8");
  execFileSync("git", ["add", "docs/phase4-progress.md"], { cwd: ROOT, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `Record Phase 4 check ${id} ${status.toLowerCase()}`], { cwd: ROOT, stdio: "ignore" });
}

async function execute(id) {
  if (["U1", "U2", "U3", "U4", "U5", "U6"].includes(id)) {
    await freshDatabase();
    const res = await run(process.execPath, ["scripts/test-phase4-migration.mjs", `--case=${id}`, `--confirm-db=${confirm}`], `p4-${id}`);
    if (res.code !== 0) throw new Error(`${res.stderr.slice(-1500)}\n${res.stdout.slice(-600)}`);
    const ev = lastJson(res.stdout);
    if (ev.status !== "PASS") throw new Error(`${id} did not pass`);
    return ev;
  }
  if (id === "G1") {
    const files = [RESULT_PATH, join(ROOT, "docs", "phase4-progress.md")];
    for (const name of await readdir(logRoot).catch(() => [])) files.push(join(logRoot, name));
    const hits = [];
    let scanned = 0;
    for (const file of files) {
      const text = await readFile(file, "utf8").catch(() => null);
      if (text === null) continue;
      scanned += 1;
      for (const s of redactions) if (text.includes(s)) hits.push(file);
    }
    if (hits.length) throw new Error(`G1 secret scan found hits: ${JSON.stringify(hits)}`);
    return { status: "PASS", filesScanned: scanned, secretCandidatesChecked: redactions.length, matches: 0 };
  }
  if (id === "R1") {
    const res = await run(process.execPath, ["scripts/verify-phase3.mjs", "--only", "M1,M2,M3,M4,F1,F2,F3,A1,R1", `--confirm-db=${confirm}`, "--no-commit"], "p4-r1");
    if (res.code !== 0) throw new Error(`Phase 4 R1 (Phases 1-3 regression) failed: ${res.stdout.slice(-1200)}\n${res.stderr.slice(-800)}`);
    return { status: "PASS", regressedChecks: ["M1", "M2", "M3", "M4", "F1", "F2", "F3", "A1", "R1"] };
  }
  if (id === "Q1") {
    const res = await run(process.execPath, ["scripts/verify-phase3.mjs", "--only", "Q1", `--confirm-db=${confirm}`, "--no-commit"], "p4-q1");
    if (res.code !== 0) throw new Error(`Phase 4 Q1 failed: ${res.stdout.slice(-1200)}\n${res.stderr.slice(-800)}`);
    return { status: "PASS", q1: "typecheck+lint+api+browser-x2" };
  }
  throw new Error(`Unknown check ${id}`);
}

await mkdir(join(ROOT, "backups"), { recursive: true });
for (const id of selected) {
  if (skipSlow && (id === "Q1" || id === "R1")) {
    results.push({ id, name: id, status: "SKIP", evidence: "--skip-slow" });
    continue;
  }
  try {
    const evidence = await execute(id);
    await updateProgress(id, "PASS", JSON.stringify(evidence));
    results.push({ id, name: id, status: "PASS", evidence });
  } catch (error) {
    failures += 1;
    const msg = redact(error instanceof Error ? error.message : String(error));
    await updateProgress(id, "FAIL", msg).catch(() => {});
    results.push({ id, name: id, status: "FAIL", evidence: msg });
  }
  await writeFile(RESULT_PATH, JSON.stringify({ generatedAt: new Date().toISOString(), branch, target: { host: baseUrl.hostname, database: confirm }, results }, null, 2), "utf8");
}

console.log("ID | Name | Status | Evidence");
console.log("---|---|---|---");
for (const r of results) console.log(`${r.id} | ${r.name} | ${r.status} | ${JSON.stringify(r.evidence)}`);
console.log(`[phase4] result=${RESULT_PATH}`);
if (failures) process.exitCode = 1;
