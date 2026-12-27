// Temporary: guarded TEST migration before startup. Remove after success.
{
  const { spawnSync } = require("node:child_process");
  const r = spawnSync(process.execPath, ["scripts/guarded-prisma-migrate-deploy.mjs", "--confirm-db=u858169390_test_woocomme"], { stdio: "inherit" });
  if (r.status !== 0) { console.error("Guarded migration failed; server not started."); process.exit(1); }
}
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const rootDir = __dirname;

require("dotenv").config({ path: path.join(rootDir, ".env") });

const dev = process.argv.includes("--dev") || process.env.NODE_ENV === "development";
process.env.NODE_ENV = dev ? "development" : "production";

function configurePersistentDirectory(name) {
  const configured = process.env[name];
  if (!configured || !path.isAbsolute(configured)) {
    throw new Error(`${name} must be set to an absolute persistent path in production`);
  }
  const resolved = path.resolve(configured);
  const segments = resolved.replace(/\\/g, "/").toLowerCase().split("/").filter(Boolean);
  if (segments.includes("hbuilds") || segments.includes("public_html")) {
    throw new Error(`${name} must not be inside a Hostinger deployment-managed directory`);
  }
  const relative = path.relative(rootDir, resolved);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    throw new Error(`${name} must be outside the application directory in production`);
  }
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  fs.accessSync(resolved, fs.constants.W_OK);
  process.env[name] = resolved;
}

if (!dev) {
  configurePersistentDirectory("UPLOADS_DIR");
  configurePersistentDirectory("BACKUP_DIR");
  configurePersistentDirectory("RESTORE_STATE_DIR");
}

const express = require("express");
const next = require("next");

const configuredPort = process.env.PORT;
if (!dev && !configuredPort) throw new Error("PORT must be provided by the hosting platform in production");
const port = Number(configuredPort || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port");
const host = process.env.HOST || (dev ? "0.0.0.0" : undefined);

if (dev) process.env.UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(rootDir, "public", "uploads");

const compiledApi = path.join(rootDir, "dist", "server.js");

function loadApiApp() {
  let apiModule;
  if (dev) apiModule = require("./api/server.ts");
  else {
  if (!fs.existsSync(compiledApi)) {
    throw new Error("dist/server.js is missing. Run `npm run build` before `npm start`.");
  }
    apiModule = require(compiledApi);
  }
  apiModule.startBackgroundJobs?.();
  return apiModule.default;
}

function loadPrisma() {
  try {
    if (dev) return require("./api/lib/prisma.ts").prisma;
    const compiled = path.join(rootDir, "dist", "lib", "prisma.js");
    if (fs.existsSync(compiled)) return require(compiled).prisma;
  } catch (error) {
    console.error("could not load prisma for shutdown:", error.message);
  }
  return null;
}

let server;
let shuttingDown = false;

async function shutdown(reason, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${reason}, shutting down gracefully…`);
  const forceTimer = setTimeout(() => {
    console.error("graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, 10_000);
  forceTimer.unref();
  try {
    if (server) await new Promise((resolve) => server.close(resolve));
    const prisma = loadPrisma();
    if (prisma) await prisma.$disconnect();
  } catch (error) {
    console.error("error during shutdown:", error);
  } finally {
    clearTimeout(forceTimer);
    process.exit(code);
  }
}

async function main() {
  const restoreLocks = require("./scripts/lib/restore-lock.cjs");
  const restoreMaintenance = require("./scripts/lib/restore-maintenance.cjs");
  const startupRestoreRecovery = await restoreLocks.recoverStaleRestoreLock(process.env.DATABASE_URL);
  if (["RECOVERY_REQUIRED", "LOCK_UNREADABLE"].includes(startupRestoreRecovery.status)) {
    console.error(`[restore-recovery] startup recovery required (${startupRestoreRecovery.status}); maintenance remains enabled`);
  }
  const nextApp = next({ dev, dir: rootDir, ...(host ? { hostname: host } : {}), port });
  const handle = nextApp.getRequestHandler();

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(restoreMaintenance.createRestoreMaintenanceMiddleware(restoreLocks));
  const staleRestoreCheck = setInterval(() => {
    void restoreLocks.recoverStaleRestoreLock(process.env.DATABASE_URL).then(result => {
      if (["RECOVERY_REQUIRED", "LOCK_UNREADABLE"].includes(result.status)) console.error(`[restore-recovery] periodic check needs operator recovery (${result.status})`);
    }).catch(() => console.error("[restore-recovery] periodic stale-lock recovery failed"));
  }, 5_000);
  staleRestoreCheck.unref();

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    // Safe, non-restrictive baseline CSP (does not limit scripts/styles so it
    // cannot break the app) that blocks framing and plugin content.
    res.setHeader("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
    if (!dev) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
  });

  const api = loadApiApp();

  app.use(api);
  app.use((req, res) => handle(req, res));

  await nextApp.prepare();

  server = http.createServer(app);
  const listening = () => console.log(`store ready on assigned port ${port} (${dev ? "development" : "production"})`);
  if (host) server.listen(port, host, listening);
  else server.listen(port, listening);
}

function safeStartupError(error) {
  let message = error instanceof Error ? error.stack || error.message : String(error);
  for (const name of ["DATABASE_URL", "APP_ENCRYPTION_KEY", "SETTINGS_ENC_KEY", "INITIAL_ADMIN_SETUP_TOKEN", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "VAPID_PRIVATE_KEY"]) {
    const value = process.env[name];
    if (value && value.length >= 6) message = message.split(value).join("[REDACTED]");
  }
  return message.replace(/(?:mysql|mariadb):\/\/[^\s\"'`]+/gi, "[DATABASE_URL_REDACTED]");
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
// A rejected promise should never take the store down; log it and keep serving.
process.on("unhandledRejection", (reason) => console.error("unhandledRejection:", reason));
// An uncaught exception leaves the process in an unknown state, so log, close
// cleanly, and let the host restart policy bring it back.
process.on("uncaughtException", (error) => {
  console.error("uncaughtException:", error);
  shutdown("uncaughtException", 1);
});

main().catch((error) => {
  console.error("failed to start store server:", safeStartupError(error));
  process.exit(1);
});
