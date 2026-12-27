import "dotenv/config";
import { spawn } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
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
await Promise.all([mkdir(outDir), mkdir(mediaRoot), mkdir(tempWorkspace)]);

let child;
let connection;
let originalStorageConfig;
let originalStorageUpdatedAt;
let childClosed;
let stdout = "";
let stderr = "";
let verifiedInterruption = false;
try {
  connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4" });
  const refs = [
    ["products/fixture/deep/product.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64")],
    ["banners/home/desktop/hero.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxioAAAAASUVORK5CYII=", "base64")],
    ["categories/featured/icons/category.svg", Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"><text>\u09AC\u09BE\u0982\u09B2\u09BE</text></svg>\n")],
  ];
  for (const [relative, bytes] of refs) {
    const path = join(mediaRoot, ...relative.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { mode: 0o600 });
  }
  const [[previousStorage]] = await connection.query("SELECT storageConfig, updatedAt FROM StoreConfig WHERE id='store-config-singleton'");
  if (!previousStorage) throw new Error("Interrupted-backup fixture requires the seeded StoreConfig row");
  originalStorageConfig = previousStorage.storageConfig;
  originalStorageUpdatedAt = previousStorage.updatedAt;
  const keyText = process.env.APP_ENCRYPTION_KEY;
  if (!keyText || keyText.length < 32) throw new Error("APP_ENCRYPTION_KEY is required for the temporary local storage fixture");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyText.slice(0, 32)), iv);
  const payload = Buffer.concat([cipher.update(JSON.stringify({ provider: "local", folderPath: mediaRoot, publicBaseUrl: "https://backup-phase1.invalid/uploads" }), "utf8"), cipher.final()]);
  const storageConfig = JSON.stringify({ encrypted: `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${payload.toString("base64")}` });
  await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=CURRENT_TIMESTAMP(3) WHERE id='store-config-singleton'", [storageConfig]);

  child = spawn(process.execPath, [join(root, "scripts", "create-backup.mjs"), `--confirm-db=${target.database}`, "--out", outDir, `--database=${target.database}`], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: target.url.toString(), UPLOADS_DIR: mediaRoot, TEMP: tempWorkspace, TMP: tempWorkspace, TMPDIR: tempWorkspace },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  childClosed = new Promise((resolveClose, rejectClose) => {
    child.once("error", rejectClose);
    child.once("close", (code, signal) => resolveClose({ code, signal }));
  });
  const deadline = Date.now() + 10 * 60_000;
  let markedPartial;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const outcome = await childClosed;
      throw new Error(`Backup exited before partial archive publication: code=${outcome.code} signal=${outcome.signal}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
    }
    const names = await readdir(outDir);
    markedPartial = names.find((name) => name.endsWith(".partial"));
    if (markedPartial) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  if (!markedPartial) throw new Error("Backup did not reach archive streaming within 10 minutes");
  child.kill("SIGKILL");
  const outcome = await childClosed;
  const names = await readdir(outDir);
  const archives = names.filter((name) => name.endsWith(".zip"));
  const partials = names.filter((name) => name.endsWith(".partial"));
  const failed = names.filter((name) => name.endsWith(".failed.json"));
  if (outcome.code === 0 || archives.length || partials.length !== 1 || failed.length || stdout.includes('"status": "SUCCESS"')) throw new Error(`Unexpected forced interruption result: ${JSON.stringify({ outcome, archives, partials, failed })}`);
  const partialBytes = await (await import("node:fs/promises")).stat(join(outDir, partials[0])).then((info) => info.size);
  await rm(tempRoot, { recursive: true, force: true });
  const leftovers = await readdir(tempRoot).catch((error) => error?.code === "ENOENT" ? [] : Promise.reject(error));
  if (leftovers.length) throw new Error(`Interrupted backup test left temporary files: ${leftovers.length}`);
  verifiedInterruption = true;
  console.log(JSON.stringify({ status: "PASS", database: target.database, host: target.host, signalSent: "SIGKILL", processExitCode: outcome.code, processSignal: outcome.signal, archiveFilesBeforeCleanup: archives.length, clearlyMarkedPartialBeforeCleanup: partials.length === 1 && partials[0].endsWith(".partial"), partialBytes, failedMarkers: failed.length, successReported: false, leftoverFilesAfterCleanup: leftovers.length, capturedLogBytes: Buffer.byteLength(`${stdout}${stderr}`) }, null, 2));
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGKILL");
    await childClosed?.catch(() => {});
  }
  if (connection) {
    if (originalStorageConfig !== undefined) await connection.query("UPDATE StoreConfig SET storageConfig=?, updatedAt=? WHERE id='store-config-singleton'", [originalStorageConfig, originalStorageUpdatedAt]).catch(() => {});
    await connection.end().catch(() => {});
  }
  if (verifiedInterruption) await rm(tempRoot, { recursive: true, force: true });
  else console.error(`[test-recovery-evidence] preserved temporary evidence at ${tempRoot}`);
}
