import "dotenv/config";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import lockModule from "./lib/restore-lock.cjs";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const args = process.argv.slice(2);
const archiveArg = args.find(arg => !arg.startsWith("--"));
const filesDest = args.find(arg => arg.startsWith("--files-dest="))?.slice("--files-dest=".length);
if (!archiveArg || !filesDest) throw new Error("Usage: node scripts/test-restore-maintenance.mjs <archive.zip> --files-dest=<path> --confirm-db=<name>");
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const baseUrl = process.env.BASE_URL || "http://localhost:3100";
const archive = resolve(archiveArg);
const restoreScript = fileURLToPath(new URL("./restore-backup.mjs", import.meta.url));
const lock = lockModule.lockPath(target.database);
async function response(path) { const result = await fetch(`${baseUrl}${path}`); return { status: result.status, retryAfter: result.headers.get("retry-after") }; }
async function waitForPhase(phase, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const record = JSON.parse(await readFile(lock, "utf8")); if (!phase || record.phase === phase) return record; }
    catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 50));
  }
  throw new Error(`Restore lock phase ${phase || "active"} was not reached`);
}
function launch(extra = []) {
  return spawn(process.execPath, [restoreScript, archive, `--confirm-db=${target.database}`, "--files-dest", filesDest, "--on-conflict=skip-identical", ...extra], { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] });
}
function close(child) { return new Promise(resolvePromise => child.once("close", (code, signal) => resolvePromise({ code, signal }))); }
function assertMaintenance(value, name) { if (value.status !== 503 || value.retryAfter !== "60") throw new Error(`${name} maintenance response was ${value.status}/${value.retryAfter}`); }
const evidence = {};

const successChild = launch(["--hold-lock-ms=6000"]);
const successClose = close(successChild);
await waitForPhase("PRE_BACKUP");
const duringSuccessFront = await response("/"); const duringSuccessApi = await response("/api/store/status");
assertMaintenance(duringSuccessFront, "storefront during success"); assertMaintenance(duringSuccessApi, "API during success");
const successExit = await successClose;
if (successExit.code !== 0) throw new Error("Controlled successful restore failed");
const afterSuccess = await response("/api/store/status");
if (afterSuccess.status !== 200) throw new Error(`API remained in maintenance after success (${afterSuccess.status})`);
evidence.success = { during: [duringSuccessFront, duringSuccessApi], after: afterSuccess.status };

const failChild = launch(["--hold-lock-ms=6000", "--fail-at=during-db-import"]);
const failClose = close(failChild);
await waitForPhase("PRE_BACKUP");
const duringFail = await response("/"); assertMaintenance(duringFail, "storefront during failure");
const failExit = await failClose;
if (failExit.code === 0) throw new Error("Injected restore failure unexpectedly succeeded");
const afterFail = await response("/");
if (afterFail.status !== 200) throw new Error(`Storefront remained in maintenance after failure (${afterFail.status})`);
evidence.failure = { during: duringFail, expectedNonzeroExit: failExit.code, after: afterFail.status };

const killed = launch(["--hold-after-swap-ms=15000"]);
const killedClose = close(killed);
const saved = await waitForPhase("DATABASE_CUTOVER");
const duringKill = await response("/"); assertMaintenance(duringKill, "storefront before kill");
killed.kill("SIGKILL"); const killedExit = await killedClose;
const stale = await response("/");
let staleBehavior;
if (stale.status === 503 && stale.retryAfter === "60") {
  const recoveryChild = launch();
  const recoveryExit = await close(recoveryChild);
  if (recoveryExit.code !== 0) throw new Error("Restore did not recover after a killed process");
  staleBehavior = "maintained-503-then-cli-recovered";
} else if (stale.status === 200) {
  const lockStillPresent = await readFile(lock, "utf8").then(() => true, () => false);
  if (lockStillPresent) throw new Error("Storefront returned 200 after kill while stale lock file still existed");
  staleBehavior = "server-auto-recovered-and-cleared-maintenance";
} else {
  throw new Error(`storefront after kill returned unexpected ${stale.status}/${stale.retryAfter}`);
}
const afterRecovery = await response("/api/store/status");
if (afterRecovery.status !== 200) throw new Error(`Maintenance flag remained after stale-lock recovery (${afterRecovery.status})`);
evidence.killRecovery = { pid: saved.pid, killedSignal: killedExit.signal, whileLocked: duringKill, staleBehavior, afterRecovery: afterRecovery.status };
console.log(JSON.stringify({ status: "PASS", database: target.database, evidence }, null, 2));
