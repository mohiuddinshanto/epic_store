import "dotenv/config";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const database = args.find((arg) => arg.startsWith("--database="))?.slice("--database=".length);
if (!database) throw new Error("Usage: node scripts/test-backup-interruption.mjs --database=<name ending _bench> --confirm-db=<name>");
const url = new URL(process.env.DATABASE_URL ?? "");
url.pathname = `/${database}`;
const target = requireConfirmedDatabase(url.toString(), args, ["_bench", "_test"]);
assertDisposableTestDatabase(target.url.toString());
const tempRoot = await mkdtemp(join(tmpdir(), "backup-interruption-test-"));
const outDir = join(tempRoot, "out");
const mediaRoot = join(tempRoot, "uploads");
const tempWorkspace = join(tempRoot, "node-temp");
await import("node:fs/promises").then(({ mkdir }) => Promise.all([mkdir(outDir), mkdir(mediaRoot), mkdir(tempWorkspace)]));

let child;
let stdout = "";
let stderr = "";
try {
  child = spawn(process.execPath, [join(root, "scripts", "create-backup.mjs"), `--confirm-db=${target.database}`, "--out", outDir, `--database=${target.database}`], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: mediaRoot, TEMP: tempWorkspace, TMP: tempWorkspace, TMPDIR: tempWorkspace },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  const closePromise = new Promise((resolveClose, rejectClose) => {
    child.once("error", rejectClose);
    child.once("close", (code, signal) => resolveClose({ code, signal }));
  });
  const deadline = Date.now() + 10 * 60_000;
  let markedPartial;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Benchmark backup exited before a partial archive was created");
    const names = await readdir(outDir);
    markedPartial = names.find((name) => name.endsWith(".partial"));
    if (markedPartial) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (!markedPartial) throw new Error("Backup did not reach archive streaming within 10 minutes");
  child.kill("SIGKILL");
  const outcome = await closePromise;
  const names = await readdir(outDir);
  const archives = names.filter((name) => name.endsWith(".zip"));
  const partials = names.filter((name) => name.endsWith(".partial"));
  const failed = names.filter((name) => name.endsWith(".failed.json"));
  if (outcome.code === 0 || archives.length || partials.length !== 1 || failed.length || stdout.includes('"status": "SUCCESS"')) throw new Error(`Unexpected forced interruption result: ${JSON.stringify({ outcome, archives, partials, failed })}`);
  const partialBytes = await (await import("node:fs/promises")).stat(join(outDir, partials[0])).then((info) => info.size);
  await rm(tempRoot, { recursive: true, force: true });
  const leftovers = await readdir(tempRoot).catch((error) => error?.code === "ENOENT" ? [] : Promise.reject(error));
  if (leftovers.length) throw new Error(`Interrupted backup test left temporary files: ${leftovers.length}`);
  console.log(JSON.stringify({ status: "PASS", database: target.database, host: target.host, signalSent: "SIGKILL", processExitCode: outcome.code, processSignal: outcome.signal, archiveFilesBeforeCleanup: archives.length, clearlyMarkedPartialBeforeCleanup: partials.length === 1 && partials[0].endsWith(".partial"), partialBytes, failedMarkers: failed.length, successReported: false, leftoverFilesAfterCleanup: leftovers.length, capturedLogBytes: Buffer.byteLength(`${stdout}${stderr}`) }, null, 2));
} finally {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  await rm(tempRoot, { recursive: true, force: true });
}
