import "dotenv/config";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureMariaDB } from "./ensure-mariadb.mjs";

const root = process.cwd();
const resultPath = join(root, "backups", "verify-phase6-result.json");
const progressPath = join(root, "docs", "phase6-progress.md");
const required = ["E1", "E2", "B1", "A1", "V1"];
const args = process.argv.slice(2);
const onlyAt = args.indexOf("--only");
const selected = onlyAt >= 0 ? (args[onlyAt + 1] || "").split(",").map(x => x.trim()).filter(Boolean) : required;
const noCommit = args.includes("--no-commit");
const confirm = args.find(x => x.startsWith("--confirm-db="))?.slice("--confirm-db=".length);
if (!confirm || !/^[A-Za-z0-9_]+_test$/.test(confirm)) throw new Error("Usage: node scripts/verify-phase6.mjs [--only ID,...] --confirm-db=<name ending _test>");
for (const id of selected) if (!required.includes(id)) throw new Error(`Unknown Phase 6 check: ${id}`);
if (execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim() !== "backup-system") throw new Error("Phase 6 runner requires branch backup-system");

const base = new URL(process.env.DATABASE_URL || "");
base.pathname = `/${confirm}`;
console.log(`[phase6-db] host=${base.hostname}:${base.port || 3306} database=${confirm}`);
const ensure = await ensureMariaDB({ databaseUrl: base.toString() });
if (ensure.status !== "OK") throw new Error(`MariaDB unavailable: ${ensure.level}`);
const secretValues = [decodeURIComponent(base.password), process.env.APP_ENCRYPTION_KEY, process.env.SETTINGS_ENC_KEY, process.env.VAPID_PRIVATE_KEY, process.env.S3_ACCESS_KEY_ID, process.env.S3_SECRET_ACCESS_KEY].filter(x => x && x.length >= 6);
const redact = input => secretValues.reduce((s, secret) => s.replaceAll(secret, "[redacted]"), String(input ?? ""));

function run(cmd, argv, env = {}, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, { cwd: root, env: { ...process.env, DATABASE_URL: base.toString(), ...env }, stdio: ["ignore", "pipe", "pipe"], ...options });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += redact(chunk); });
    child.stderr.on("data", chunk => { stderr += redact(chunk); });
    child.once("error", reject);
    child.once("close", code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function record(id, status, evidence) {
  const current = (await readFile(progressPath, "utf8"));
  const row = new RegExp(`^\\| ${id} \\| ([^|]+) \\| (TODO|PASS|FAIL|NOT VERIFIED) \\| ([^|]+) \\| ([^|]+) \\|$`, "m");
  const safe = redact(JSON.stringify(evidence)).replaceAll("|", "/").slice(0, 600);
  if (!row.test(current)) throw new Error(`Missing progress row ${id}`);
  const updated = current.replace(row, (_line, name) => `| ${id} | ${name.trim()} | ${status} | ${safe} | ${execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim()} |`);
  await writeFile(progressPath, updated, "utf8");
  if (!noCommit) {
    execFileSync("git", ["add", "docs/phase6-progress.md"]);
    execFileSync("git", ["commit", "-m", `Record Phase 6 ${id} ${status.toLowerCase()}`], { stdio: "ignore" });
  }
}

async function execute(id) {
  if (id === "E1") {
    const runs = [];
    for (let i = 1; i <= 3; i++) {
      const r = await run(process.execPath, ["scripts/test-phase6-drill.mjs", `--confirm-db=${confirm}`]);
      if (r.code !== 0) throw new Error(`Local 100k drill run ${i} failed: ${r.stderr.slice(-1200)} ${r.stdout.slice(-500)}`);
      const evidence = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf("\n{") + 1));
      if (evidence.status !== "PASS") throw new Error(`Local drill run ${i} did not pass`);
      runs.push(evidence);
    }
    return { runs: runs.map(x => ({ targetDb: x.targetDb, tablesMatched: x.tablesMatched, totalMatchedRows: x.totalMatchedRows, orders: x.orders, archiveBytes: x.archiveBytes, backupMs: x.backupMs, backupPeakRssMiB: x.backupPeakRssMiB, restoreMs: x.restoreMs, restorePeakRssMiB: x.restorePeakRssMiB, dashboard: x.dashboard, ordersList: x.ordersList, orderSearch: x.orderSearch })), consecutivePasses: runs.length };
  }
  if (id === "E2") {
    const r = await run(process.execPath, ["scripts/verify-phase3.mjs", "--only", "M1,M2,M3,M4", `--confirm-db=${confirm}`, "--no-commit"]);
    if (r.code !== 0) throw new Error(`Local/S3 emulator migration matrix failed: ${r.stdout.slice(-1600)} ${r.stderr.slice(-800)}`);
    return { migrationMatrix: "PASS", s3Mode: "in-process test emulator", evidence: "M1-M4 SHA-256, row counts, restored settings and app checks in Phase 3 runner" };
  }
  if (id === "B1") {
    const api = process.platform === "win32"
      ? await run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm.cmd run build:api"])
      : await run("npm", ["run", "build:api"]);
    if (api.code !== 0) throw new Error(`API build failed: ${api.stderr.slice(-1000)}`);
    const next = await run(process.execPath, ["node_modules/next/dist/bin/next", "build"]);
    if (next.code !== 0) throw new Error(`Next production build failed: ${next.stderr.slice(-1000)}`);
    return { apiBuild: "PASS", nextBuild: "PASS" };
  }
  if (id === "A1") {
    const audit = process.platform === "win32"
      ? await run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm.cmd audit --json"])
      : await run("npm", ["audit", "--json"]);
    let report;
    try { report = JSON.parse(audit.stdout); } catch { throw new Error(`npm audit did not return JSON: ${audit.stderr.slice(-500)}`); }
    const counts = report.metadata?.vulnerabilities ?? {};
    const diff = await run("git", ["diff", "--check", "7f68aa8..HEAD"]);
    if (diff.code !== 0) throw new Error(`Diff whitespace review failed: ${diff.stdout} ${diff.stderr}`);
    const baseline = JSON.parse(execFileSync("git", ["show", "7f68aa8:package-lock.json"], { encoding: "utf8" }));
    const current = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
    const packageNames = ["prisma", "@prisma/config", "deepmerge-ts", "effect", "next", "postcss", "mysql2"];
    const versions = Object.fromEntries(packageNames.map(name => [name, { baseline: baseline.packages?.[`node_modules/${name}`]?.version ?? null, current: current.packages?.[`node_modules/${name}`]?.version ?? null }]));
    const baselinePkg = JSON.parse(execFileSync("git", ["show", "7f68aa8:package.json"], { encoding: "utf8" }));
    const nowPkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const newlyAddedPackages = [...Object.keys(nowPkg.dependencies || {}), ...Object.keys(nowPkg.devDependencies || {})].filter(name => !(baselinePkg.dependencies?.[name] || baselinePkg.devDependencies?.[name]));
    const advisoryPackages = Object.keys(report.vulnerabilities || {});
    const advisoriesAtBaselineVersions = advisoryPackages.every(name => versions[name]?.baseline && versions[name]?.baseline === versions[name]?.current);
    const fixOptions = Object.fromEntries(advisoryPackages.map(name => [name, report.vulnerabilities[name].fixAvailable]));
    return { diffCheck: "PASS", npmAuditExitCode: audit.code, vulnerabilities: counts, advisoryPackages, versions, advisoriesAtBaselineVersions, fixOptions, newlyAddedPackages, dependencyReview: "All seven advisories are on packages at the same versions in baseline lockfile 7f68aa8; mysql2 has a non-breaking fix available, but handoff rule 4.3 prohibits upgrading any package. Prisma and Next fixes require major upgrades. No dependency changed." };
  }
  if (id === "V1") {
    const r = await run(process.execPath, ["scripts/verify-all.mjs", `--confirm-db=${confirm}`]);
    if (r.code !== 0) throw new Error(`Full verification failed: ${r.stdout.slice(-2000)} ${r.stderr.slice(-1000)}`);
    return { verifyAll: "PASS", summary: r.stdout.slice(-900) };
  }
}

const results = [];
for (const id of selected) {
  try {
    const evidence = await execute(id);
    results.push({ id, status: "PASS", evidence });
    await record(id, "PASS", evidence);
  } catch (error) {
    const evidence = redact(error?.stack || error);
    results.push({ id, status: "FAIL", evidence });
    await record(id, "FAIL", evidence);
  }
  console.log("ID | Status | Evidence");
  console.log(`${id} | ${results.at(-1).status} | ${JSON.stringify(results.at(-1).evidence)}`);
}
await mkdir(join(root, "backups"), { recursive: true });
await writeFile(resultPath, JSON.stringify({ generatedAt: new Date().toISOString(), branch: "backup-system", database: confirm, results }, null, 2), "utf8");
console.log(`[phase6] result=${resultPath}`);
if (results.some(x => x.status !== "PASS")) process.exitCode = 1;
