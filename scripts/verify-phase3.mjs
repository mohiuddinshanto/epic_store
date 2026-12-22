import "dotenv/config";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import mysql from "mysql2/promise";
import yazl from "yazl";
import { ensureMariaDB } from "./ensure-mariadb.mjs";
import { verifyBackupArchive } from "./lib/backup-archive.mjs";

const ROOT = process.cwd();
const RESULT_PATH = join(ROOT, "backups", "verify-phase3-result.json");
const required = ["M1", "M2", "M3", "M4", "P1", "P2", "P3", "P4", "P5", "P6", "P7", "F1", "F2", "F3", "F4", "D1", "S1", "L1", "A1", "T1", "W1", "G1", "X1", "R1", "Q1"];
const args = process.argv.slice(2);
const onlyIndex = args.indexOf("--only");
const onlyValue = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
if (onlyIndex >= 0 && (!onlyValue || onlyValue.startsWith("--"))) throw new Error("Usage: npm run verify:phase3 -- --only <ID,...> [--confirm-db=<name>] [--skip-slow] [--no-commit]");
const selected = onlyValue ? onlyValue.split(",").map(value => value.trim()).filter(Boolean) : [...required];
for (const id of selected) if (!required.includes(id)) throw new Error(`Unknown Phase 3 check ID: ${id}`);
const skipSlow = args.includes("--skip-slow");
const noCommit = args.includes("--no-commit");
const confirm = args.find(value => value.startsWith("--confirm-db="))?.slice("--confirm-db=".length);
if (!confirm || !/^[A-Za-z0-9_]+_test$/.test(confirm)) throw new Error("Runner requires --confirm-db=<name ending _test>");
const branch = execFileSync("git", ["branch", "--show-current"], { cwd: ROOT, encoding: "utf8" }).trim();
if (branch !== "backup-system") throw new Error(`Phase 3 runner requires branch backup-system (current: ${branch})`);
const baseUrl = new URL(process.env.DATABASE_URL || "");
baseUrl.pathname = `/${confirm}`;
console.log(`[phase3-db] host=${baseUrl.hostname}:${baseUrl.port || 3306} database=${confirm}`);

const redactions = [decodeURIComponent(baseUrl.password), process.env.APP_ENCRYPTION_KEY, process.env.SETTINGS_ENC_KEY, process.env.VAPID_PRIVATE_KEY, process.env.S3_ACCESS_KEY_ID, process.env.S3_SECRET_ACCESS_KEY].filter(value => value && value.length >= 6);
function redact(text) { let output = String(text ?? ""); for (const value of redactions) output = output.replaceAll(value, "[redacted]"); return output; }

async function ensureDbReady(label = "startup") {
  const result = await ensureMariaDB({ databaseUrl: baseUrl.toString() });
  if (result.rebuiltData) {
    const progressPath = join(ROOT, "docs", "phase3-progress.md");
    await appendFile(progressPath, `\n- ${new Date().toISOString()} — MariaDB L6 rebuild completed during ${label}; broken folder saved at \`${result.brokenDataDir}\`.\n`, "utf8").catch(() => {});
  }
  if (result.status !== "OK") {
    const message = redact(result.error || "MariaDB ensure failed");
    const summary = `FAIL ensure-mariadb (${result.level}) during ${label}: ${message}`;
    console.error(`[phase3-probe] ${summary}`);
    await mkdir(join(ROOT, "backups"), { recursive: true });
    await writeFile(RESULT_PATH, JSON.stringify({
      generatedAt: new Date().toISOString(),
      branch,
      target: { host: baseUrl.hostname, database: confirm },
      probe: { status: "FAIL", level: result.level, message, conflict: result.conflict || null, errorExcerpt: result.errorExcerpt || null },
      results: [],
    }, null, 2), "utf8");
    const progressPath = join(ROOT, "docs", "phase3-progress.md");
    await appendFile(progressPath, `\n- ${new Date().toISOString()} — ${summary}\n`, "utf8").catch(() => {});
    process.exit(2);
  }
  return result;
}

await ensureDbReady("runner-start");

const logRoot = await mkdtemp(join(tmpdir(), "phase3-runner-logs-"));
const results = [];
let failures = 0;

async function run(command, childArgs, label, env = {}, timeoutMs = 0) {
  const outPath = join(logRoot, `${label}.log`);
  const proc = spawn(command, childArgs, { cwd: ROOT, env: { ...process.env, DATABASE_URL: baseUrl.toString(), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = ""; let lastOutputAt = Date.now();
  proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", chunk => { const safe = redact(chunk); stdout += safe; void appendFile(outPath, safe); lastOutputAt = Date.now(); });
  proc.stderr.on("data", chunk => { const safe = redact(chunk); stderr += safe; void appendFile(outPath, safe); lastOutputAt = Date.now(); });
  const heartbeat = setInterval(() => { if (Date.now() - lastOutputAt >= 60_000) console.log(`[phase3] ${label} running; no new output for 60s; log=${outPath}`); }, 60_000);
  let timer;
  if (timeoutMs > 0) timer = setTimeout(() => { proc.kill("SIGKILL"); }, timeoutMs);
  const result = await new Promise((resolveRun, reject) => { proc.once("error", reject); proc.once("close", (code, signal) => resolveRun({ code, signal })); });
  clearInterval(heartbeat);
  if (timer) clearTimeout(timer);
  return { ...result, stdout, stderr, log: outPath };
}

function lastJson(text) {
  const match = [...text.matchAll(/\n\{/g)].at(-1);
  if (!match) {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) return JSON.parse(trimmed);
    throw new Error(`No JSON evidence emitted by check command: ${text.slice(-500)}`);
  }
  return JSON.parse(text.slice(match.index + 1));
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolveListen); });
  const port = probe.address().port;
  await new Promise(resolveClose => probe.close(resolveClose));
  return port;
}

async function startApp(port, env = {}) {
  const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const child = spawn(process.execPath, [tsxCli, "server.js", "--dev"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: baseUrl.toString(), PORT: String(port), HOST: "127.0.0.1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", c => { output += redact(c.toString()); });
  child.stderr.on("data", c => { output += redact(c.toString()); });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`App server exited early (${child.exitCode}): ${output.slice(-800)}`);
    // Use the DB-only readiness endpoint. Calling store status here primes its
    // process cache before restored fixture setup can finish and can leave a
    // stale false onboarding result for the browser checks.
    try { const r = await fetch(`http://127.0.0.1:${port}/ready`); if (r.status === 200) return { child, get output() { return output; } }; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill("SIGTERM");
  throw new Error(`App server did not become healthy on port ${port}: ${output.slice(-800)}`);
}

async function stopApp(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise(r => {
    const t = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 5000);
    child.once("close", () => { clearTimeout(t); r(); });
  });
}

async function freshDatabase(source = "store_db_test") {
  const cloned = await run(process.execPath, ["scripts/clone-test-database.mjs", `--source=${source}`, `--confirm-db=${confirm}`], `clone-${source}`);
  if (cloned.code !== 0) throw new Error(`Fresh disposable database clone failed: ${cloned.stderr.slice(-1200)}`);
  return lastJson(cloned.stdout);
}

async function seedArchive(tempDir, label) {
  await freshDatabase();
  const archivePath = join(tempDir, `${label}.zip`);
  const res = await run(process.execPath, ["scripts/test-backup-integration.mjs", `--database=${confirm}`, `--confirm-db=${confirm}`, `--keep-archive=${archivePath}`], `seed-${label}`);
  if (res.code !== 0) throw new Error(`Seed backup failed: ${res.stderr.slice(-1200)}`);
  const ev = lastJson(res.stdout);
  if (ev.verifierStatus !== "VERIFIED") throw new Error("Seeded archive was not VERIFIED");
  return { archivePath, evidence: ev };
}

async function updateProgress(id, status, evidence) {
  if (noCommit) return;
  const file = join(ROOT, "docs", "phase3-progress.md");
  let content = await readFile(file, "utf8");
  const pattern = new RegExp(`^\\| ${id} ([^|]+) \\| (TODO|PASS|FAIL) \\| ([^|]+) \\| ([^|]+) \\| ([^|]+) \\|$`, "m");
  const safeEvidence = redact(String(evidence).replaceAll("|", "/").replaceAll("\r", " ").replaceAll("\n", " ")).slice(0, 500);
  if (!pattern.test(content)) throw new Error(`Progress row for ${id} was not found`);
  content = content.replace(pattern, (_line, name) => `| ${id} ${name} | ${status} | \`node scripts/verify-phase3.mjs --only ${id} --confirm-db=${confirm}\` | ${safeEvidence} | ${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim()} |`);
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
  const requiredText = { P1: "missing credentials", P2: "wrong bucket", P3: "unreachable endpoint", W1: "windowsJournalAcl" }[id];
  if (!evidence || evidence.status !== "PASS" || !JSON.stringify(evidence).includes(requiredText)) throw new Error(`${id} provider evidence was absent`);
  return evidence;
}

async function runPreflightCheck(id) {
  await freshDatabase();
  const result = await run(process.execPath, ["scripts/test-restore-preflight.mjs", `--case=${id}`, `--confirm-db=${confirm}`], `preflight-${id}`);
  if (result.code !== 0) throw new Error(`${result.stderr.slice(-1500)}\n${result.stdout.slice(-800)}`);
  const evidence = lastJson(result.stdout);
  if (evidence.status !== "PASS" || !evidence[id]) throw new Error(`${id} preflight evidence missing`);
  return evidence;
}

async function runFailureCheck(id) {
  await freshDatabase();
  const result = await run(process.execPath, ["scripts/test-restore-failures.mjs", `--case=${id}`, `--confirm-db=${confirm}`], `failure-${id}`);
  if (result.code !== 0) throw new Error(`${result.stderr.slice(-1500)}\n${result.stdout.slice(-800)}`);
  const evidence = lastJson(result.stdout);
  if (evidence.status !== "PASS") throw new Error(`${id} failure check did not pass`);
  return evidence;
}

async function runF4() {
  const work = await mkdtemp(join(tmpdir(), "phase3-f4-"));
  try {
    const { archivePath } = await seedArchive(work, "f4");
    const filesDest = join(work, "uploads");
    await mkdir(filesDest, { recursive: true });
    const port = await freePort();
    const res = await run(process.execPath, ["scripts/test-restore-startup-recovery.mjs", archivePath, `--files-dest=${filesDest}`, `--confirm-db=${confirm}`], "f4-startup-recovery", {
      RECOVERY_TEST_PORT: String(port),
      UPLOADS_DIR: filesDest,
      RESTORE_ALLOWED_ROOTS: work,
    });
    if (res.code !== 0) throw new Error(`${res.stderr.slice(-1500)}\n${res.stdout.slice(-800)}`);
    const ev = lastJson(res.stdout);
    if (ev.status !== "PASS" || ev.results?.length !== 3) throw new Error("F4 did not pass all 3 kill/recovery points");
    return ev;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function runD1() {
  const cases = {};
  for (const m of ["M1", "M2", "M3", "M4"]) {
    const ev = await runMatrix(m);
    cases[m] = { dryRun: ev.dryRun, dryRunNoChanges: ev.dryRunNoChanges };
  }
  return { status: "PASS", dryRunCombinations: cases };
}

async function runA1() {
  const work = await mkdtemp(join(tmpdir(), "phase3-a1-"));
  try {
    const { archivePath } = await seedArchive(work, "a1");
    const res = await run(process.execPath, ["scripts/test-restore-archive-validation.mjs", archivePath], "a1-archive-validation");
    if (res.code !== 0) throw new Error(`${res.stderr.slice(-1500)}\n${res.stdout.slice(-800)}`);
    const ev = lastJson(res.stdout);
    if (ev.status !== "PASS") throw new Error("A1 archive validation failed");

    // Schema-version mismatch: valid formatVersion=1 archive missing required Prisma tables (Order, StoreConfig, etc.)
    const schemaMismatchZip = join(work, "schema-mismatch.zip");
    const sqlBuf = Buffer.from(`-- BACKUP_TABLE_COUNT ${Buffer.from("DummyOnly", "utf8").toString("base64url")} 0\nCREATE TABLE \`DummyOnly\` (id INT PRIMARY KEY);\n`);
    const cfgBuf = Buffer.from(JSON.stringify({ fileCount: 0, totalBytes: 0, localRoots: [], warnings: [], missingCount: 0, unreadableCount: 0 }));
    const manifestObj = {
      formatVersion: 1,
      application: { name: "store-app", version: "test" },
      createdAt: new Date().toISOString(),
      database: { name: "test", host: "127.0.0.1", engineVersion: "10.4.32-MariaDB", defaultCharset: "utf8mb4", defaultCollation: "utf8mb4_unicode_ci", tableCounts: { DummyOnly: { source: 0, exported: 0 } }, totalRows: 0, sqlBytes: sqlBuf.length },
      storage: { provider: "local", fileCount: 0, totalBytes: 0, warningCount: 0, missingCount: 0, unreadableCount: 0, remoteIncluded: false },
    };
    const manifestBuf = Buffer.from(JSON.stringify(manifestObj));
    const sha = buf => createHash("sha256").update(buf).digest("hex");
    const checksumsBuf = Buffer.from(JSON.stringify({
      algorithm: "SHA-256",
      entries: {
        "database/database.sql": { size: sqlBuf.length, sha256: sha(sqlBuf) },
        "configuration/storage-manifest.json": { size: cfgBuf.length, sha256: sha(cfgBuf) },
        "manifest.json": { size: manifestBuf.length, sha256: sha(manifestBuf) },
      },
    }));
    const out = createWriteStream(schemaMismatchZip, { flags: "wx" });
    const done = finished(out);
    const zip = new yazl.ZipFile();
    zip.outputStream.pipe(out);
    zip.addBuffer(sqlBuf, "database/database.sql");
    zip.addBuffer(cfgBuf, "configuration/storage-manifest.json");
    zip.addBuffer(manifestBuf, "manifest.json");
    zip.addBuffer(checksumsBuf, "checksums/sha256.json");
    zip.end({ forceZip64Format: true });
    await done;
    const filesDest = join(work, "uploads");
    await mkdir(filesDest, { recursive: true });
    const mismatchRes = await run(process.execPath, ["scripts/restore-backup.mjs", "--archive", schemaMismatchZip, `--confirm-db=${confirm}`, "--storage-dest=local", "--files-dest", filesDest, "--public-base-url", "http://127.0.0.1:3100/uploads"], "a1-schema-mismatch", { UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: work });
    if (mismatchRes.code === 0 || !/missing tables required/i.test(`${mismatchRes.stdout}\n${mismatchRes.stderr}`)) {
      throw new Error(`A1 schema mismatch was not rejected properly: code=${mismatchRes.code} stderr=${mismatchRes.stderr.slice(-400)}`);
    }
    return { status: "PASS", rejected: [...ev.rejected, "schema-version-mismatch"] };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function runT1() {
  const work = await mkdtemp(join(tmpdir(), "phase3-t1-"));
  let appObj;
  try {
    const { archivePath } = await seedArchive(work, "t1");
    const filesDest = join(work, "uploads");
    await mkdir(filesDest, { recursive: true });
    const port = await freePort();
    const env = { UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: work, BASE_URL: `http://127.0.0.1:${port}` };
    appObj = await startApp(port, env);
    const res = await run(process.execPath, ["scripts/test-restore-maintenance.mjs", archivePath, `--files-dest=${filesDest}`, `--confirm-db=${confirm}`], "t1-maintenance", env);
    if (res.code !== 0) throw new Error(`${res.stderr.slice(-1500)}\n${res.stdout.slice(-800)}`);
    const ev = lastJson(res.stdout);
    if (ev.status !== "PASS") throw new Error("T1 maintenance check failed");
    return ev;
  } finally {
    if (appObj) await stopApp(appObj.child);
    await rm(work, { recursive: true, force: true });
  }
}

async function runG1() {
  const targets = [RESULT_PATH, join(ROOT, "docs", "phase3-progress.md"), join(ROOT, "docs", "BACKUP-SYSTEM-HANDOFF.md")];
  const logEntries = await readdir(logRoot).catch(() => []);
  for (const name of logEntries) targets.push(join(logRoot, name));
  const journalRoot = join(ROOT, "backups", "restore-journals");
  async function walk(dir) {
    const items = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const item of items) {
      const p = join(dir, item.name);
      if (item.isDirectory()) await walk(p);
      else if (item.isFile()) targets.push(p);
    }
  }
  await walk(journalRoot);

  const candidates = new Set();
  for (const s of redactions) candidates.add(s);
  if (process.env.DATABASE_URL) {
    const pw = decodeURIComponent(new URL(process.env.DATABASE_URL).password);
    if (pw && pw.length >= 6) candidates.add(pw);
  }
  const secretList = [...candidates];
  let filesScanned = 0;
  const hits = [];
  for (const file of targets) {
    const content = await readFile(file, "utf8").catch(() => null);
    if (content === null) continue;
    filesScanned += 1;
    for (const secret of secretList) {
      if (content.includes(secret)) hits.push({ file, matchLength: secret.length });
    }
  }
  if (hits.length) throw new Error(`G1 secret scan found ${hits.length} match(es): ${JSON.stringify(hits)}`);
  return { status: "PASS", filesScanned, secretCandidatesChecked: secretList.length, matches: 0 };
}

async function runX1() {
  await ensureDbReady("X1");
  const work = await mkdtemp(join(tmpdir(), "phase3-x1-"));
  const x1Db = "phase3_x1_test";
  const x1Url = new URL(baseUrl.toString());
  x1Url.pathname = `/${x1Db}`;
  const filesDest = join(work, "uploads");
  await mkdir(filesDest, { recursive: true });
  const conn = await mysql.createConnection({
    host: baseUrl.hostname,
    port: Number(baseUrl.port || 3306),
    user: decodeURIComponent(baseUrl.username),
    password: decodeURIComponent(baseUrl.password),
  });
  let schemasBefore = new Set();
  try {
    const [[benchCheck]] = await conn.query("SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='store_db_bench'");
    if (!Number(benchCheck.n)) throw new Error("store_db_bench does not exist; run scripts/seed-bench-db.mjs --confirm-db=store_db_bench first");
    const [[orderCount]] = await conn.query("SELECT COUNT(*) AS n FROM store_db_bench.`Order`");
    if (Number(orderCount.n) < 100_000) throw new Error(`store_db_bench has only ${orderCount.n} orders; expected >= 100000`);

    const benchUrl = new URL(baseUrl.toString()); benchUrl.pathname = "/store_db_bench";
    const benchUploads = join(ROOT, "public", "uploads");
    const backupStart = Date.now();
    const backup = await run(process.execPath, ["--max-old-space-size=64", "--expose-gc", "scripts/create-backup.mjs", "--confirm-db=store_db_bench", "--out", work, "--database=store_db_bench"], "x1-backup", { DATABASE_URL: benchUrl.toString(), UPLOADS_DIR: benchUploads });
    if (backup.code !== 0) throw new Error(`X1 backup failed: ${backup.stderr.slice(-1200)}`);
    const backupEv = lastJson(backup.stdout);
    const backupMs = Date.now() - backupStart;

    const verified = await verifyBackupArchive(backupEv.archive);
    if (verified.status !== "VERIFIED") throw new Error("X1 archive did not verify");

    const [sRows] = await conn.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA");
    schemasBefore = new Set(sRows.map(r => r.name));
    await conn.query(`DROP DATABASE IF EXISTS \`${x1Db}\``);
    await conn.query(`CREATE DATABASE \`${x1Db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`CREATE TABLE \`${x1Db}\`.restore_bootstrap (id INT PRIMARY KEY) ENGINE=InnoDB`);
    await conn.query(`INSERT INTO \`${x1Db}\`.restore_bootstrap VALUES (1)`);

    const restoreStart = Date.now();
    const restore = await run(process.execPath, ["--max-old-space-size=64", "--expose-gc", "scripts/restore-backup.mjs", "--archive", backupEv.archive, `--confirm-db=${x1Db}`, "--storage-dest=local", "--files-dest", filesDest, "--public-base-url", "http://127.0.0.1:3100/uploads", "--on-conflict=skip-identical"], "x1-restore", { DATABASE_URL: x1Url.toString(), UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: work });
    if (restore.code !== 0) throw new Error(`X1 restore failed: ${restore.stderr.slice(-1200)}`);
    const restoreEv = lastJson(restore.stdout);
    const restoreMs = Date.now() - restoreStart;

    const [[restoredOrders]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${x1Db}\`.\`Order\``);
    const [[restoredTokens]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${x1Db}\`.OrderSearchToken`);
    if (Number(restoredOrders.n) !== Number(orderCount.n)) throw new Error(`X1 restored order count mismatch: ${restoredOrders.n} vs ${orderCount.n}`);

    return {
      status: "PASS",
      orders: Number(restoredOrders.n),
      searchTokens: Number(restoredTokens.n),
      archiveBytes: (await stat(backupEv.archive)).size,
      backupMs,
      backupPeakRssMiB: backupEv.peakRssMiB,
      restoreMs,
      restorePeakRssMiB: restoreEv.peakRssMiB,
      restorePhaseMs: restoreEv.phaseMs,
    };
  } finally {
    const [dbs] = await conn.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA").catch(() => [[]]);
    for (const r of dbs) if (!schemasBefore.has(r.name) && /^restore_(?:stage|old)_\d+_\d+$/.test(r.name)) await conn.query(`DROP DATABASE IF EXISTS \`${r.name}\``).catch(() => {});
    await conn.query(`DROP DATABASE IF EXISTS \`${x1Db}\``).catch(() => {});
    await conn.end();
    await rm(work, { recursive: true, force: true });
  }
}

async function runR1() {
  const work = await mkdtemp(join(tmpdir(), "phase3-r1-"));
  let appObj;
  try {
    // 1. Seeded backup + verify + tamper + secret scan
    const { archivePath, evidence: backupEv } = await seedArchive(work, "r1");
    // 2. Path mapping
    const pm = await run(process.execPath, ["scripts/test-backup-path-mapping.mjs", `--database=${confirm}`, `--confirm-db=${confirm}`], "r1-path-mapping");
    if (pm.code !== 0) throw new Error(`R1 path-mapping failed: ${pm.stderr}`);
    // 3. Interruption cleanup
    const intr = await run(process.execPath, ["scripts/test-backup-interruption.mjs", `--database=${confirm}`, `--confirm-db=${confirm}`], "r1-interruption");
    if (intr.code !== 0) throw new Error(`R1 interruption failed: ${intr.stderr}`);
    // 4. Confirmation guard refusal
    const badConfirm = await run(process.execPath, ["scripts/create-backup.mjs", "--confirm-db=wrong_name", "--out", work], "r1-guard-refuse");
    if (badConfirm.code === 0) throw new Error("R1 confirmation guard did not refuse wrong --confirm-db");
    // 5. Restore + fixture verification + live app verification
    const filesDest = join(work, "uploads");
    await mkdir(filesDest, { recursive: true });
    const port = await freePort();
    const env = { UPLOADS_DIR: filesDest, RESTORE_ALLOWED_ROOTS: work, BASE_URL: `http://127.0.0.1:${port}` };
    const restore = await run(process.execPath, ["scripts/restore-backup.mjs", "--archive", archivePath, `--confirm-db=${confirm}`, "--storage-dest=local", "--files-dest", filesDest, "--public-base-url", `http://127.0.0.1:${port}/uploads`, "--on-conflict=skip-identical"], "r1-restore", env);
    if (restore.code !== 0) throw new Error(`R1 restore failed: ${restore.stderr}`);
    const restoreEv = lastJson(restore.stdout);
    if (restoreEv.preRestoreBackup) await rm(restoreEv.preRestoreBackup, { force: true }).catch(() => {});
    const fix = await run(process.execPath, ["scripts/verify-restored-fixture.mjs"], "r1-fixture", { ...env, RESTORE_TEST_DATABASE: confirm, RESTORE_TEST_FILES: filesDest, RESTORE_TEST_ARCHIVE: archivePath });
    if (fix.code !== 0) throw new Error(`R1 fixture verification failed: ${fix.stderr}`);
    appObj = await startApp(port, env);
    const live = await run(process.execPath, ["scripts/verify-live-restored-app.mjs", `--confirm-db=${confirm}`], "r1-live", env);
    if (live.code !== 0) throw new Error(`R1 live app verification failed: ${live.stderr}`);
    return { status: "PASS", backupRows: backupEv.backupRows, backupPeakRssMiB: backupEv.peakRssMiB, restorePeakRssMiB: restoreEv.peakRssMiB, tamperRejected: true, interruptionCleaned: true, guardRefused: true, fixtureVerified: true, liveAppVerified: true };
  } finally {
    if (appObj) await stopApp(appObj.child);
    await rm(work, { recursive: true, force: true });
  }
}

async function runQ1() {
  await freshDatabase();
  const tscClient = await run(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "--noEmit"], "q1-tsc-client");
  if (tscClient.code !== 0) throw new Error(`tsc --noEmit failed:\n${tscClient.stdout.slice(-1500)}\n${tscClient.stderr.slice(-500)}`);
  const tscServer = await run(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.server.json", "--noEmit"], "q1-tsc-server");
  if (tscServer.code !== 0) throw new Error(`tsc server --noEmit failed:\n${tscServer.stdout.slice(-1500)}\n${tscServer.stderr.slice(-500)}`);
  const lint = await run(process.execPath, [join(ROOT, "node_modules", "next", "dist", "bin", "next"), "lint"], "q1-lint");
  if (lint.code !== 0) throw new Error(`next lint failed:\n${lint.stdout.slice(-1500)}\n${lint.stderr.slice(-500)}`);

  const tsxCli = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const port = await freePort();
  const appEnv = { BASE_URL: `http://127.0.0.1:${port}` };
  let appObj;
  try {
    appObj = await startApp(port, appEnv);
    const checkout = await run(process.execPath, [tsxCli, "scripts/verify-checkout-api.ts", `--confirm-db=${confirm}`], "q1-checkout-api", appEnv);
    if (checkout.code !== 0) throw new Error(`checkout API test failed:\n${checkout.stdout.slice(-1000)}\n${checkout.stderr.slice(-1000)}`);
    const orderSource = await run(process.execPath, [tsxCli, "api/test-order-source.ts"], "q1-order-source", appEnv);
    if (orderSource.code !== 0) throw new Error(`order-source test failed:\n${orderSource.stdout.slice(-1000)}\n${orderSource.stderr.slice(-1000)}`);

    const browserSuites = [
      "scripts/verify-orders-browser.mjs",
      "scripts/verify-products-browser.mjs",
      "scripts/verify-overview-browser.mjs",
      "scripts/verify-admin-navigation.mjs",
      "scripts/verify-admin-pwa.mjs",
    ];
    const suiteResults = {};
    for (const suite of browserSuites) {
      for (const pass of [1, 2]) {
        const res = await run(process.execPath, [suite], `q1-${suite.split("/").at(-1)}-run${pass}`, appEnv);
        if (res.code !== 0) throw new Error(`${suite} run ${pass} failed:\n${res.stdout.slice(-1000)}\n${res.stderr.slice(-1000)}`);
      }
      suiteResults[suite.split("/").at(-1)] = "PASS x2";
    }
    return { status: "PASS", tscClient: "PASS", tscServer: "PASS", lint: "PASS (0 errors)", checkoutApi: "PASS", orderSource: "PASS", browserSuites: suiteResults };
  } finally {
    if (appObj) await stopApp(appObj.child);
  }
}

async function execute(id) {
  if (/^M[1-4]$/.test(id)) return runMatrix(id);
  if (["P1", "P2", "P3", "W1"].includes(id)) return runProviderCheck(id);
  if (["P4", "P5", "P6", "P7"].includes(id)) return runPreflightCheck(id);
  if (["F1", "F2", "F3", "S1", "L1"].includes(id)) return runFailureCheck(id);
  if (id === "F4") return runF4();
  if (id === "D1") return runD1();
  if (id === "A1") return runA1();
  if (id === "T1") return runT1();
  if (id === "G1") return runG1();
  if (id === "X1") return runX1();
  if (id === "R1") return runR1();
  if (id === "Q1") return runQ1();
  throw new Error(`${id}: unknown check ID`);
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
