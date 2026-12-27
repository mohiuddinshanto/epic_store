"use strict";
const fs = require("node:fs");

function createRestoreMaintenanceMiddleware(restoreLocks, getDatabaseUrl = () => process.env.DATABASE_URL) {
  return async (req, res, next) => {
    const rawUrl = getDatabaseUrl();
    let databaseName = "";
    try { databaseName = decodeURIComponent(new URL(rawUrl).pathname.slice(1)); } catch {}
    if (!databaseName || !fs.existsSync(restoreLocks.lockPath(databaseName))) return next();
    const recovery = await restoreLocks.recoverStaleRestoreLock(rawUrl);
    if (recovery.status === "NO_LOCK" || recovery.status === "RECOVERED" || recovery.status === "COMPLETED") return next();
    res.status(503).setHeader("Retry-After", "60");
    if (req.path.startsWith("/api/")) return res.json({ error: "The store is temporarily unavailable while data is being restored." });
    return res.type("html").send("<!doctype html><html><head><title>Maintenance</title></head><body><h1>Store maintenance in progress</h1><p>Please try again shortly.</p></body></html>");
  };
}

module.exports = { createRestoreMaintenanceMiddleware };
