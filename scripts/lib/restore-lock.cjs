"use strict";
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const mysql = require("mysql2/promise");
const root = path.join(os.tmpdir(), "store-app-restore-locks");
const recoveries = new Map();
function lockPath(database) {
  const safe = String(database).replace(/[^A-Za-z0-9_-]/g, "_");
  return path.join(root, `${safe}.json`);
}
function token() { return crypto.randomBytes(16).toString("hex"); }
function quoteId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]+$/.test(value) || value.length > 64) throw new Error("Unsafe restore recovery identifier");
  return `\`${value}\``;
}
function processAlive(pid) {
  try { process.kill(Number(pid), 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}
async function recoverStaleRestoreLock(rawUrl, { staleAfterMs = 300_000 } = {}) {
  const url = new URL(rawUrl || "");
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database) return { status: "NO_DATABASE" };
  const pathName = lockPath(database);
  const pending = recoveries.get(pathName);
  if (pending) return pending;
  const work = (async () => {
    let saved;
    try { saved = JSON.parse(await fs.readFile(pathName, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return { status: "NO_LOCK" }; return { status: "LOCK_UNREADABLE" }; }
    const age = Date.now() - Date.parse(saved.heartbeatAt || saved.startedAt || 0);
    if (processAlive(saved.pid) && age <= staleAfterMs) return { status: "ACTIVE", phase: saved.phase };
    if (saved.database !== database || !saved.stageDb || !saved.oldDb || !saved.token) return { status: "RECOVERY_REQUIRED" };
    if (saved.phase === "RESTORE_COMPLETE") {
      if (saved.storageJournalPath) {
        const journalRoot = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, "..", "..", "backups"), "restore-journals");
        if (!path.resolve(saved.storageJournalPath).startsWith(`${journalRoot}${path.sep}`)) return { status: "RECOVERY_REQUIRED" };
        await fs.rm(path.dirname(saved.storageJournalPath), { recursive: true, force: true });
      }
      const latest = JSON.parse(await fs.readFile(pathName, "utf8").catch(() => "{}"));
      if (latest.token === saved.token) await fs.rm(pathName, { force: true });
      console.info(`[restore-recovery] finalized completed restore for ${database}`);
      return { status: "COMPLETED", phase: saved.phase };
    }
    if (saved.storageJournalPath) {
      const journalRoot = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, "..", "..", "backups"), "restore-journals");
      if (!path.resolve(saved.storageJournalPath).startsWith(`${journalRoot}${path.sep}`)) return { status: "RECOVERY_REQUIRED" };
      try {
        const moduleUrl = require("node:url").pathToFileURL(path.join(__dirname, "restore-storage.mjs")).href;
        const restoreStorage = await import(moduleUrl);
        await restoreStorage.recoverStorageJournal(saved.storageJournalPath);
        console.info(`[restore-recovery] removed storage objects from stale restore for ${database}`);
      } catch (err) {
        const errInfo = err && typeof err === "object" ? `${err.name || "Error"}:${err.code || ""}` : "Error";
        console.error(`[restore-recovery] storage journal cleanup failed for ${database} (${errInfo}); operator recovery required`);
        return { status: "RECOVERY_REQUIRED", phase: saved.phase };
      }
    }

    const connection = await mysql.createConnection({
      host: decodeURIComponent(url.hostname), port: Number(url.port || 3306),
      user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
      charset: "utf8mb4", timezone: "Z",
    });
    const listTables = async name => {
      const [rows] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE'", [name]);
      return rows.map(row => row.name);
    };
    const rename = async (from, to, names) => {
      if (names.length) await connection.query(`RENAME TABLE ${names.map(name => `${quoteId(from)}.${quoteId(name)} TO ${quoteId(to)}.${quoteId(name)}`).join(", ")}`);
    };
    try {
      const oldTables = await listTables(saved.oldDb).catch(() => []);
      const stageTables = await listTables(saved.stageDb).catch(() => []);
      const targetTables = await listTables(database);
      if (oldTables.length) {
        if (targetTables.length && !stageTables.length) await rename(database, saved.stageDb, targetTables);
        else if (targetTables.length && stageTables.length) return { status: "RECOVERY_REQUIRED", phase: saved.phase };
        await rename(saved.oldDb, database, oldTables);
      }
      await connection.query("SET FOREIGN_KEY_CHECKS=0");
      try {
        await connection.query(`DROP DATABASE IF EXISTS ${quoteId(saved.stageDb)}`);
        await connection.query(`DROP DATABASE IF EXISTS ${quoteId(saved.oldDb)}`);
      } finally {
        await connection.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
      }

      const dest = saved.filesDest;
      const oldFiles = saved.oldFiles;
      const stageFiles = saved.stageFiles;
      if (dest && oldFiles && saved.filesCutoverState) {
        const oldExists = await fs.stat(oldFiles).then(() => true, () => false);
        const stageExists = stageFiles ? await fs.stat(stageFiles).then(() => true, () => false) : false;
        if (oldExists) {
          await fs.rm(dest, { recursive: true, force: true });
          await fs.rename(oldFiles, dest);
        } else if (!stageExists && saved.filesCutoverState !== "NOT_STARTED") {
          await fs.rm(dest, { recursive: true, force: true });
        }
      }
      if (stageFiles) await fs.rm(stageFiles, { recursive: true, force: true });
      const latest = JSON.parse(await fs.readFile(pathName, "utf8").catch(() => "{}"));
      if (latest.token === saved.token) await fs.rm(pathName, { force: true });
      console.info(`[restore-recovery] recovered stale restore for ${database}; database and file state rolled back`);
      return { status: "RECOVERED", phase: saved.phase };
    } finally { await connection.end(); }
  })();
  recoveries.set(pathName, work);
  try { return await work; } finally { recoveries.delete(pathName); }
}
module.exports = { root, lockPath, token, recoverStaleRestoreLock };
