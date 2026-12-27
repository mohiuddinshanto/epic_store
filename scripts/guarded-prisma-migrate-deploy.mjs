// Guarded one-time migration deploy for the Hostinger TEST database only.
// Allowlist is exact: only u858169390_test_woocomme may ever run.
// store_db (production) is always rejected, even if passed as --confirm-db.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

const ALLOWED_DATABASE = "u858169390_test_woocomme";
const FORBIDDEN_DATABASES = new Set(["store_db"]);
const EXPECTED_ARGUMENT = `--confirm-db=${ALLOWED_DATABASE}`;

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = resolve(appRoot, "prisma", "schema.prisma");
const migrationsDir = resolve(appRoot, "prisma", "migrations");
const prismaCli = resolve(appRoot, "node_modules", "prisma", "build", "index.js");

function validateCliArguments(args) {
  // Exactly one argument is accepted; duplicates and anything
  // unexpected are refused before any other work happens.
  const userArgs = args.slice(2);
  if (userArgs.length !== 1 || userArgs[0] !== EXPECTED_ARGUMENT) {
    throw new Error(`Refusing migration: pass exactly one argument: ${EXPECTED_ARGUMENT}`);
  }
}

function databaseNameFromUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl ?? ""); }
  catch { throw new Error("DATABASE_URL is missing or malformed; refusing migration"); }
  const rawPath = url.pathname;
  if (!rawPath.startsWith("/") || rawPath.length < 2) {
    throw new Error("DATABASE_URL must include a database name; refusing migration");
  }
  const rawName = rawPath.slice(1);
  if (rawName.includes("/") || rawName.includes("\\")) {
    throw new Error("DATABASE_URL database name contains extra path segments; refusing migration");
  }
  if (/%2f|%5c/i.test(rawName)) {
    throw new Error("DATABASE_URL database name contains an encoded slash/backslash; refusing migration");
  }
  let database;
  try { database = decodeURIComponent(rawName); }
  catch { throw new Error("DATABASE_URL database name has malformed percent-encoding; refusing migration"); }
  if (!database || database.includes("/") || database.includes("\\")) {
    throw new Error("DATABASE_URL database name is empty or invalid; refusing migration");
  }
  return { url, database };
}

function validateDatabaseIdentity(rawUrl, args) {
  validateCliArguments(args);
  const { url, database } = databaseNameFromUrl(rawUrl);
  if (FORBIDDEN_DATABASES.has(database)) {
    throw new Error(`Refusing migration: ${database} is production and is always forbidden`);
  }
  if (database !== ALLOWED_DATABASE) {
    throw new Error(`Refusing migration: only ${ALLOWED_DATABASE} is allowed, got ${database}`);
  }
  // Log only the validated database name. Never hostname,
  // username, password, or the full DATABASE_URL.
  console.log(`[db-target] database=${database}`);
  return { url, database };
}

config({ path: resolve(appRoot, ".env") });
validateDatabaseIdentity(process.env.DATABASE_URL, process.argv);

if (!existsSync(schemaPath)) throw new Error(`Prisma schema not found at ${schemaPath}; refusing migration`);
if (!existsSync(migrationsDir)) throw new Error(`Migrations directory not found at ${migrationsDir}; refusing migration`);
if (!existsSync(prismaCli)) throw new Error(`Prisma CLI not found at ${prismaCli}; refusing migration`);

// Re-check identity immediately before invoking Prisma, in case the
// environment changed between validation and execution.
const { url } = validateDatabaseIdentity(process.env.DATABASE_URL, process.argv);

// Hostinger build can lose executable bits on Prisma engines (EACCES).
for (const dir of ["node_modules/@prisma/engines", "node_modules/prisma/node_modules/@prisma/engines"]) {
  const full = resolve(appRoot, dir);
  if (!existsSync(full)) continue;
  for (const name of readdirSync(full)) {
    if (name.includes("engine")) { try { chmodSync(resolve(full, name), 0o755); } catch {} }
  }
}
const result = spawnSync(
  process.execPath,
  [prismaCli, "migrate", "deploy", "--schema", schemaPath],
  { cwd: appRoot, env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
