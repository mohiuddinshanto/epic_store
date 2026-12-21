"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const rootDir = __dirname;

require("dotenv").config({ path: path.join(rootDir, ".env") });

const dev = process.argv.includes("--dev") || process.env.NODE_ENV === "development";
process.env.NODE_ENV = dev ? "development" : "production";

const express = require("express");
const next = require("next");

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "0.0.0.0";

process.env.UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(rootDir, "public", "uploads");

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
  const startupRestoreRecovery = await restoreLocks.recoverStaleRestoreLock(process.env.DATABASE_URL);
  if (["RECOVERY_REQUIRED", "LOCK_UNREADABLE"].includes(startupRestoreRecovery.status)) {
    console.error(`[restore-recovery] startup recovery required (${startupRestoreRecovery.status}); maintenance remains enabled`);
  }
  const nextApp = next({ dev, dir: rootDir, hostname: host, port });
  const handle = nextApp.getRequestHandler();

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(async (req, res, next) => {
    let databaseName = "";
    try { databaseName = decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1)); } catch {}
    if (!databaseName || !fs.existsSync(restoreLocks.lockPath(databaseName))) return next();
    const recovery = await restoreLocks.recoverStaleRestoreLock(process.env.DATABASE_URL);
    if (recovery.status === "NO_LOCK" || recovery.status === "RECOVERED" || recovery.status === "COMPLETED") return next();
    res.status(503).setHeader("Retry-After", "60");
    if (req.path.startsWith("/api/")) return res.json({ error: "The store is temporarily unavailable while data is being restored." });
    return res.type("html").send("<!doctype html><html><head><title>Maintenance</title></head><body><h1>Store maintenance in progress</h1><p>Please try again shortly.</p></body></html>");
  });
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
  server.listen(port, host, () =>
    console.log(`store ready on http://${host}:${port} (${dev ? "development" : "production"})`),
  );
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
  console.error("failed to start store server:", error);
  process.exit(1);
});
