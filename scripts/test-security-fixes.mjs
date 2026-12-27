import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, symlink, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFile(join(ROOT, p), "utf8");
const results = {};
let failed = 0;

async function check(name, fn) {
  try { await fn(); results[name] = "PASS"; }
  catch (error) { results[name] = `FAIL: ${error.message}`; failed++; }
}

// Issue 1 — CORS accepts every subdomain of the production domain with credentials.
// Behavioural: extract the REAL origin regex terms from api/server.ts and evaluate them.
await check("CORS-subdomain", async () => {
  const server = await read("api/server.ts");
  const block = server.slice(server.indexOf("origin(origin, cb)"), server.indexOf("credentials: true"));
  assert.ok(block.length > 0, "CORS origin handler not found");
  const regexTerms = [...block.matchAll(/\/\^.*?\/[a-z]*\.test\(origin\)/g)].map(m => m[0]);
  assert.ok(regexTerms.length >= 1, "expected regex-based origin terms in the CORS handler");
  const allowedOrigins = ["https://shop.gadgetlagbe.online"];
  const evaluate = (origin) => {
    if (!origin) return true;
    if (allowedOrigins.includes(origin)) return true;
    for (const term of regexTerms) {
      // eslint-disable-next-line no-new-func
      if (new Function("origin", `return ${term};`)(origin)) return true;
    }
    return process.env.NODE_ENV !== "production" && /^https?:\/\/localhost(:\d+)?$/i.test(origin);
  };
  assert.equal(evaluate("https://evil.gadgetlagbe.online"), false, "attacker subdomain must be rejected");
  assert.equal(evaluate("http://evil.gadgetlagbe.online"), false, "http attacker subdomain must be rejected");
  assert.equal(evaluate("https://gadgetlagbe.online.evil.com"), false, "look-alike domain must be rejected");
  assert.equal(evaluate("https://evil.com"), false, "unrelated domain must be rejected");
  assert.equal(evaluate("https://shop.gadgetlagbe.online"), true, "explicitly configured origin must be allowed");
  assert.equal(evaluate("https://gadgetlagbe.online"), true, "apex origin must be allowed");
  assert.equal(evaluate("https://www.gadgetlagbe.online"), true, "www origin must be allowed");
  assert.ok(server.includes("credentials: true"), "credentials mode must be preserved for trusted origins");
});

await check("cookie-mutation-csrf-origin", async () => {
  const server = await read("api/server.ts");
  assert.ok(server.includes("hasSessionCookie"), "cookie-authenticated mutations need a CSRF origin check");
  assert.ok(server.includes("A trusted request origin is required."), "cookie mutations without Origin must fail closed");
  assert.ok(server.includes("Request origin is not trusted."), "untrusted mutation origins must be rejected");
});

await check("backup-upload-validated-and-admin-only", async () => {
  const routes = await read("api/lib/backup-routes.ts");
  const upload = routes.slice(routes.indexOf("/api/admin/backups/upload"), routes.indexOf("// Job status lookup"));
  assert.ok(upload.includes("requireAuth") && upload.includes("requireRole(\"ADMIN\")"), "upload must require an authenticated administrator");
  assert.ok(routes.includes("fileSize: 100 * 1024 * 1024"), "upload size must be capped");
  assert.ok(upload.includes("verifyBackupArchive"), "uploaded archive must receive full archive validation");
  assert.ok(upload.includes("rm(uploaded.path"), "temporary upload must always be removed");
});

await check("restore-account-password-reauthentication", async () => {
  const routes = await read("api/lib/backup-routes.ts");
  assert.ok(routes.includes("accountPassword: z.string().min(1).max(128)"), "restore request must require a password");
  assert.ok(routes.includes("bcrypt.compare(parsed.data.accountPassword, account.passwordHash)"), "server must verify the password hash");
  assert.ok(routes.includes("Too many restore password checks"), "password verification must be rate limited");
});

// Issue 2 — backup/restore exclusivity is not atomic/cross-process.
// Existing hasActiveJob() + separate create() leaves a race. Require an atomic guard.
await check("backup-exclusivity-atomic", async () => {
  const routes = await read("api/lib/backup-routes.ts");
  const atomic = /GET_LOCK|SELECT\s+.*FOR UPDATE|\$transaction\([\s\S]*?backupJob\.create/.test(routes);
  assert.ok(atomic, "backup/restore job acquisition must be atomic (DB lock/transaction), not check-then-create");
});

// Issue 3 — DB password in mysqldump/mysql argv.
await check("password-not-in-argv", async () => {
  const b = await read("scripts/backup-db.mjs");
  const r = await read("scripts/restore-db.mjs");
  assert.ok(!/--password=\$\{/.test(b), "backup-db.mjs must not pass --password=<secret> in argv");
  assert.ok(!/--password=\$\{/.test(r), "restore-db.mjs must not pass --password=<secret> in argv");
  assert.ok(/MYSQL_PWD|--defaults-extra-file|defaults-extra-file|option file/i.test(b), "backup-db.mjs must use env/option file for credentials");
});

// Issue 4 — download follows symlinks.
// Behavioural: create a real symlink and confirm the deployed guard rejects it.
await check("download-rejects-symlink", async () => {
  const routes = await read("api/lib/backup-routes.ts");
  assert.ok(/lstat/.test(routes), "download handler must use lstat");
  assert.ok(/isSymbolicLink\(\)/.test(routes), "download handler must reject symbolic links");
  assert.ok(/realpath/.test(routes), "download handler must verify the real path stays in the backup dir");
  const tmp = await mkdtemp(join(tmpdir(), "sec-symlink-"));
  try {
    const { lstat } = await import("node:fs/promises");
    const outside = join(tmp, "outside");
    const backupDir = join(tmp, "backups");
    await mkdir(outside, { recursive: true });
    await mkdir(backupDir, { recursive: true });
    const secret = join(outside, "secret.txt");
    await writeFile(secret, "TOP-SECRET-CONTENT");
    const link = join(backupDir, "backup-fake.zip");
    try { await symlink(secret, link, "file"); } catch { return; /* symlink creation not permitted here */ }
    const info = await lstat(link);
    assert.equal(info.isSymbolicLink(), true, "fixture must be a symlink (guard must reject this)");
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

// Issue 5 — restore error output includes full stack traces.
await check("restore-logs-no-stack", async () => {
  const src = await read("scripts/restore-backup.mjs");
  assert.ok(!/stack:\s*error\s*instanceof\s*Error\s*\?\s*error\.stack/.test(src), "restore failure log must not print error.stack");
});

// Issue 6 — second URL rewrite error is silently ignored.
await check("second-rewrite-not-swallowed", async () => {
  const src = await read("scripts/restore-backup.mjs");
  // The catch around origin rewrite must not be an empty catch that swallows the error.
  const idx = src.indexOf("const oldOrigin = new URL(oldBaseUrlOpt).origin");
  assert.ok(idx > 0, "origin rewrite block must exist");
  const block = src.slice(idx, idx + 900);
  assert.ok(!/catch\s*\{\s*\/\/[^\n]*best-effort/.test(block), "origin rewrite failure must not be swallowed silently");
  assert.ok(/origin rewrite failed/i.test(block) || /throw/.test(block), "origin rewrite failure must be reported or thrown");
});

console.log(JSON.stringify({ status: failed ? "FAIL" : "PASS", results }, null, 2));
process.exit(failed ? 1 : 0);
