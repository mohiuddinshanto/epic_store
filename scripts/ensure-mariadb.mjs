import "dotenv/config";
import mysql from "mysql2/promise";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { openSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_PORT = 3306;
const DEFAULT_HOST = "127.0.0.1";
const CONNECT_TIMEOUT_MS = 3000;
const WAIT_TIMEOUT_MS = 60_000;

function nowStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function redact(text, secrets) {
  let out = String(text ?? "");
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.replaceAll(s, "[redacted]");
  }
  return out;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function ps(command) {
  try {
    return execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
    ).trim();
  } catch {
    return "";
  }
}

function parseConnection(options = {}) {
  const raw = options.databaseUrl || process.env.DATABASE_URL || "";
  let host = options.host || DEFAULT_HOST;
  let port = Number(options.port || DEFAULT_PORT);
  let user = "root";
  let password = "";
  let db = undefined;
  if (raw) {
    try {
      const u = new URL(raw);
      host = options.host || u.hostname || DEFAULT_HOST;
      port = Number(options.port || u.port || DEFAULT_PORT);
      user = decodeURIComponent(u.username || "root");
      password = decodeURIComponent(u.password || "");
      const pathname = u.pathname.replace(/^\//, "");
      if (pathname && /(?:_test|_bench)$/.test(pathname)) db = pathname;
    } catch {
      // keep defaults
    }
  }
  return { host, port, user, password, db };
}

function tcpProbe(host, port, timeoutMs = CONNECT_TIMEOUT_MS) {
  return new Promise(resolveProbe => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      socket.destroy();
      resolveProbe(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function sqlProbe(connInfo, secrets) {
  const reachable = await tcpProbe(connInfo.host, connInfo.port, CONNECT_TIMEOUT_MS);
  if (!reachable) return { ok: false, code: "ECONNREFUSED", message: `TCP ${connInfo.host}:${connInfo.port} unreachable` };
  let conn;
  try {
    conn = await mysql.createConnection({
      host: connInfo.host,
      port: connInfo.port,
      user: connInfo.user,
      password: connInfo.password,
      connectTimeout: CONNECT_TIMEOUT_MS,
      ...(connInfo.db ? {} : {}),
    });
    const [[row]] = await conn.query("SELECT 1 AS ok");
    if (Number(row?.ok) === 1) return { ok: true };
    return { ok: false, code: "BAD_PROBE", message: "SELECT 1 returned unexpected result" };
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "UNKNOWN";
    return { ok: false, code, message: redact(err instanceof Error ? err.message : String(err), secrets) };
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
}

function listProcessesByName(name) {
  const raw = ps(
    `Get-CimInstance Win32_Process -Filter "Name='${name}'" | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress`
  );
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function getPortOwner(port) {
  const raw = ps(
    `$c = Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue; @{ pid=$c.OwningProcess; name=($p.Name); path=($p.ExecutablePath) } | ConvertTo-Json -Compress }`
  );
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isXamppMysqldPath(exePath) {
  if (!exePath) return false;
  return exePath.toLowerCase().replaceAll("/", "\\").includes("\\xampp\\mysql\\bin\\mysqld.exe");
}

function discoverXamppRoot(mysqldProcs) {
  for (const proc of mysqldProcs) {
    if (isXamppMysqldPath(proc.ExecutablePath)) {
      return resolve(dirname(proc.ExecutablePath), "..", "..");
    }
  }
  for (const drive of ["C:", "D:", "E:"]) {
    const candidate = `${drive}\\xampp`;
    if (existsSync(join(candidate, "mysql", "bin", "mysqld.exe"))) {
      return candidate;
    }
  }
  for (const ctrl of listProcessesByName("xampp-control.exe")) {
    if (ctrl.ExecutablePath) {
      const root = dirname(ctrl.ExecutablePath);
      if (existsSync(join(root, "mysql", "bin", "mysqld.exe"))) return root;
    }
  }
  return null;
}

function stopPid(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  ps(`Stop-Process -Id ${num} -Force -ErrorAction SilentlyContinue`);
  return true;
}

async function waitForPidExit(pid, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = listProcessesByName("mysqld.exe").some(p => Number(p.ProcessId) === Number(pid));
    if (!alive) return true;
    await sleep(500);
  }
  return false;
}

function isLocalHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

export async function ensureLocalUserGrants(connInfo = parseConnection(), { quiet = false } = {}) {
  if (!isLocalHost(connInfo.host)) throw new Error("Refusing grant recreation on a non-local database host");
  if (!connInfo.user || connInfo.user === "root") return { status: "SKIPPED", reason: "root-or-empty-user" };
  const log = quiet ? () => {} : msg => console.log(`[ensure-mariadb] ${msg}`);
  const root = await mysql.createConnection({
    host: "127.0.0.1",
    port: connInfo.port,
    user: "root",
    password: "",
    connectTimeout: CONNECT_TIMEOUT_MS,
  });
  try {
    const patterns = [
      "store\\_db",
      "store\\_db\\_test",
      "store\\_db\\_bench",
      "store\\_db\\_bench\\_20k",
      "store\\_db\\_phase1\\_test",
      "phase3\\_verify\\_test",
      "%\\_test",
      "%\\_bench",
      "restore\\_stage\\_%",
      "restore\\_old\\_%",
    ];
    for (const host of ["localhost", "127.0.0.1"]) {
      await root.query("CREATE USER IF NOT EXISTS ?@? IDENTIFIED BY ?", [connInfo.user, host, connInfo.password]);
      await root.query("ALTER USER ?@? IDENTIFIED BY ?", [connInfo.user, host, connInfo.password]);
      for (const pat of patterns) {
        await root.query(`GRANT ALL PRIVILEGES ON \`${pat}\`.* TO ?@?`, [connInfo.user, host]);
      }
    }
    await root.query("FLUSH PRIVILEGES");
    log("L6 grants: recreated local .env database user and project/test grants (credentials not logged)");
    return { status: "OK", hosts: ["localhost", "127.0.0.1"], grantPatterns: patterns.length };
  } finally {
    await root.end();
  }
}

async function startMysqld(xamppRoot, extraArgs = []) {
  const mysqld = join(xamppRoot, "mysql", "bin", "mysqld.exe");
  const myIni = join(xamppRoot, "mysql", "bin", "my.ini");
  if (!existsSync(mysqld)) throw new Error(`mysqld.exe not found at ${mysqld}`);
  if (!existsSync(myIni)) throw new Error(`my.ini not found at ${myIni}`);
  const logDir = join(tmpdir(), "store-app-mariadb");
  await mkdir(logDir, { recursive: true });
  const stamp = nowStamp();
  const outLog = join(logDir, `mysqld-${stamp}.out.log`);
  const errLog = join(logDir, `mysqld-${stamp}.err.log`);
  const outFd = openSync(outLog, "a");
  const errFd = openSync(errLog, "a");
  const argList = [`--defaults-file=${myIni}`, "--standalone", "--console", ...extraArgs];
  const child = spawn(mysqld, argList, {
    detached: true,
    stdio: ["ignore", outFd, errFd],
    windowsHide: true,
  });
  const pid = child.pid || null;
  child.unref();
  return { pid, outLog, errLog };
}

async function readTail(filePath, lines = 60, secrets = []) {
  try {
    const content = await readFile(filePath, "utf8");
    const tail = content.split(/\r?\n/).slice(-lines).join("\n").trim();
    return redact(tail, secrets);
  } catch {
    return "";
  }
}

async function readXamppErrorExcerpt(xamppRoot, tempErrLog, secrets) {
  const dataDir = join(xamppRoot, "mysql", "data");
  const candidates = [];
  const mainLog = join(dataDir, "mysql_error.log");
  if (existsSync(mainLog)) candidates.push(mainLog);
  try {
    const entries = await readdir(dataDir);
    for (const name of entries) {
      if (name.toLowerCase().endsWith(".err")) candidates.push(join(dataDir, name));
    }
  } catch {
    // ignore
  }
  const withTime = [];
  for (const p of candidates) {
    try {
      const s = await stat(p);
      withTime.push({ p, mtime: s.mtimeMs });
    } catch {
      // ignore
    }
  }
  withTime.sort((a, b) => b.mtime - a.mtime);
  const logExcerpt = withTime.length ? await readTail(withTime[0].p, 60, secrets) : "";
  const errExcerpt = tempErrLog ? await readTail(tempErrLog, 60, secrets) : "";
  return {
    logPath: withTime[0]?.p || null,
    logExcerpt,
    errExcerpt,
    combined: [logExcerpt, errExcerpt].filter(Boolean).join("\n"),
  };
}

function isInnoDbCorruption(text) {
  return /innodb.*(crash|corrupt|recovery|page|log sequence|mismatch|assertion)|doesn't exist in engine|table .* doesn't exist in engine|aria recovery|plugin 'innodb' init function returned error/i.test(text);
}

async function waitForProbe(connInfo, secrets, timeoutMs = WAIT_TIMEOUT_MS, watchPid = null) {
  const deadline = Date.now() + timeoutMs;
  let last = { ok: false, code: "TIMEOUT", message: "timed out" };
  while (Date.now() < deadline) {
    last = await sqlProbe(connInfo, secrets);
    if (last.ok) return last;
    if (watchPid) {
      const alive = listProcessesByName("mysqld.exe").some(p => Number(p.ProcessId) === Number(watchPid));
      if (!alive) {
        return { ok: false, code: "EXITED", message: `mysqld PID ${watchPid} exited before port ${connInfo.port} became ready` };
      }
    }
    await sleep(1000);
  }
  return last;
}

async function rebuildDataFolder(xamppRoot) {
  const mysqlDir = join(xamppRoot, "mysql");
  const dataDir = join(mysqlDir, "data");
  const backupDir = join(mysqlDir, "backup");
  if (!existsSync(backupDir)) throw new Error(`XAMPP backup folder not found: ${backupDir}`);

  // Ensure no XAMPP mysqld.exe is running
  for (const proc of listProcessesByName("mysqld.exe")) {
    if (isXamppMysqldPath(proc.ExecutablePath)) {
      stopPid(proc.ProcessId);
      await waitForPidExit(proc.ProcessId, 15_000);
    }
  }
  await sleep(1000);

  const brokenDir = join(mysqlDir, `data_broken_${nowStamp()}`);
  if (existsSync(dataDir)) {
    await rename(dataDir, brokenDir);
  }
  await cp(backupDir, dataDir, { recursive: true, preserveTimestamps: true });
  return { brokenDir, dataDir };
}

export async function ensureMariaDB(options = {}) {
  const connInfo = parseConnection(options);
  const secrets = [connInfo.password, process.env.APP_ENCRYPTION_KEY, process.env.SETTINGS_ENC_KEY].filter(s => s && s.length >= 4);
  const log = options.quiet ? () => {} : msg => console.log(`[ensure-mariadb] ${msg}`);
  const hostPort = `${connInfo.host}:${connInfo.port}`;

  // L0: Discover and probe
  const initialProbe = await sqlProbe(connInfo, secrets);
  if (initialProbe.ok) {
    log(`L0 PASS: MariaDB already healthy on ${hostPort}`);
    return { status: "OK", level: "L0", host: connInfo.host, port: connInfo.port, action: "already-running", rebuiltData: false };
  }
  if (initialProbe.code === "ER_ACCESS_DENIED_ERROR" && options.restoreGrants && isLocalHost(connInfo.host)) {
    const grantResult = await ensureLocalUserGrants(connInfo, { quiet: options.quiet });
    const recheck = await sqlProbe(connInfo, secrets);
    if (recheck.ok) {
      log(`L0 PASS: recreated local .env user grants and connected on ${hostPort}`);
      return { status: "OK", level: "L0", host: connInfo.host, port: connInfo.port, action: "restored-grants", rebuiltData: false, grants: grantResult };
    }
  }

  const mysqldProcs = listProcessesByName("mysqld.exe");
  const xamppRoot = discoverXamppRoot(mysqldProcs);
  if (!xamppRoot) {
    return {
      status: "FAIL",
      level: "L0",
      host: connInfo.host,
      port: connInfo.port,
      error: "XAMPP mysqld.exe not found on C:, D:, or E:",
    };
  }
  log(`L0: MariaDB unreachable on ${hostPort} (${initialProbe.code}); XAMPP root=${xamppRoot}`);

  // L4: Port conflict check (non-XAMPP process holding the port)
  const owner = getPortOwner(connInfo.port);
  if (owner && !isXamppMysqldPath(owner.path)) {
    log(`L4 BLOCKED: port ${connInfo.port} held by ${owner.name} (PID ${owner.pid})`);
    return {
      status: "FAIL",
      level: "L4",
      host: connInfo.host,
      port: connInfo.port,
      conflict: owner,
      error: `Port ${connInfo.port} is held by non-XAMPP process ${owner.name} (PID ${owner.pid})`,
    };
  }

  // L1: Hung XAMPP mysqld.exe
  const xamppMysqld = mysqldProcs.filter(p => isXamppMysqldPath(p.ExecutablePath));
  if (xamppMysqld.length > 0) {
    log(`L1: found XAMPP mysqld.exe PID(s) ${xamppMysqld.map(p => p.ProcessId).join(", ")} not answering; waiting up to 60s`);
    const waited = await waitForProbe(connInfo, secrets, WAIT_TIMEOUT_MS);
    if (waited.ok) {
      log(`L1 PASS: existing MariaDB recovered and answered on ${hostPort}`);
      return { status: "OK", level: "L1", host: connInfo.host, port: connInfo.port, action: "recovered-existing", rebuiltData: false };
    }
    for (const p of xamppMysqld) {
      log(`L1: stopping hung XAMPP mysqld.exe PID ${p.ProcessId}`);
      stopPid(p.ProcessId);
      await waitForPidExit(p.ProcessId, 15_000);
    }
  }

  // L2 & L3: Start detached and verify
  log(`L2: starting ${join(xamppRoot, "mysql", "bin", "mysqld.exe")} detached`);
  const started = await startMysqld(xamppRoot);
  log(`L3: waiting up to 60s for SELECT 1 on ${hostPort} (pid=${started.pid ?? "unknown"})`);
  const l3Probe = await waitForProbe(connInfo, secrets, WAIT_TIMEOUT_MS, started.pid);
  if (l3Probe.ok) {
    log(`L3 PASS: MariaDB started and answered on ${hostPort} (pid=${started.pid ?? "unknown"})`);
    return {
      status: "OK",
      level: "L3",
      host: connInfo.host,
      port: connInfo.port,
      pid: started.pid,
      action: "started",
      xamppRoot,
      rebuiltData: false,
      logs: { outLog: started.outLog, errLog: started.errLog },
    };
  }

  // L5: Diagnose failure and attempt innodb-force-recovery 1..3
  log(`L5: normal start failed (${l3Probe.code}: ${l3Probe.message}); inspecting XAMPP error log`);
  const excerpt = await readXamppErrorExcerpt(xamppRoot, started.errLog, secrets);
  let forceRecoveryHit = false;
  if (isInnoDbCorruption(excerpt.combined)) {
    for (const level of [1, 2, 3]) {
      log(`L5: retrying with --innodb-force-recovery=${level}`);
      const retry = await startMysqld(xamppRoot, [`--innodb-force-recovery=${level}`]);
      const probe = await waitForProbe(connInfo, secrets, 30_000, retry.pid);
      if (probe.ok) {
        log(`L5: started with --innodb-force-recovery=${level}; proceeding to L6 clean rebuild`);
        forceRecoveryHit = true;
        if (retry.pid) {
          stopPid(retry.pid);
          await waitForPidExit(retry.pid, 15_000);
        }
        break;
      }
      if (retry.pid) {
        stopPid(retry.pid);
        await waitForPidExit(retry.pid, 15_000);
      }
    }
  }

  // L6: Rebuild data folder only on InnoDB/Aria corruption or explicit --force-rebuild
  if (forceRecoveryHit || isInnoDbCorruption(excerpt.combined) || options.forceRebuild === true) {
    log("L6: rebuilding XAMPP mysql\\data from mysql\\backup (renaming broken folder)");
    try {
      const rebuilt = await rebuildDataFolder(xamppRoot);
      const restarted = await startMysqld(xamppRoot);
      const l6Probe = await waitForProbe(connInfo, secrets, WAIT_TIMEOUT_MS, restarted.pid);
      let grantResult = null;
      if (!l6Probe.ok && l6Probe.code === "ER_ACCESS_DENIED_ERROR" && isLocalHost(connInfo.host)) {
        grantResult = await ensureLocalUserGrants(connInfo, { quiet: options.quiet });
      }
      const finalProbe = l6Probe.ok ? l6Probe : await sqlProbe(connInfo, secrets);
      if (finalProbe.ok) {
        log(`L6 PASS: rebuilt data folder (broken saved at ${rebuilt.brokenDir}); MariaDB healthy on ${hostPort}`);
        return {
          status: "OK",
          level: "L6",
          host: connInfo.host,
          port: connInfo.port,
          pid: restarted.pid,
          action: "rebuilt-data-folder",
          xamppRoot,
          rebuiltData: true,
          grants: grantResult,
          brokenDataDir: rebuilt.brokenDir,
          errorExcerpt: excerpt.logExcerpt.slice(-1500),
          logs: { outLog: restarted.outLog, errLog: restarted.errLog },
        };
      }
      const postExcerpt = await readXamppErrorExcerpt(xamppRoot, restarted.errLog, secrets);
      return {
        status: "FAIL",
        level: "L6",
        host: connInfo.host,
        port: connInfo.port,
        brokenDataDir: rebuilt.brokenDir,
        error: `MariaDB failed after L6 rebuild: ${l6Probe.code}: ${l6Probe.message}`,
        errorExcerpt: postExcerpt.combined.slice(-2000),
      };
    } catch (err) {
      return {
        status: "FAIL",
        level: "L6",
        host: connInfo.host,
        port: connInfo.port,
        error: redact(err instanceof Error ? err.message : String(err), secrets),
        errorExcerpt: excerpt.combined.slice(-2000),
      };
    }
  }

  return {
    status: "FAIL",
    level: "L5",
    host: connInfo.host,
    port: connInfo.port,
    error: `MariaDB start failed: ${l3Probe.code}: ${l3Probe.message}`,
    errorExcerpt: excerpt.combined.slice(-2000),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const hostArg = args.find(a => a.startsWith("--host="))?.slice("--host=".length);
  const portArg = args.find(a => a.startsWith("--port="))?.slice("--port=".length);
  const allowRebuild = !args.includes("--no-rebuild");
  const forceRebuild = args.includes("--force-rebuild");
  const restoreGrants = args.includes("--restore-grants");
  const result = await ensureMariaDB({ host: hostArg, port: portArg ? Number(portArg) : undefined, allowRebuild, forceRebuild, restoreGrants });
  console.log(JSON.stringify(result));
  if (result.status !== "OK") process.exit(1);
}
