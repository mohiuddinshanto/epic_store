"use strict";
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const mysql = require("mysql2/promise");
const root = process.env.RESTORE_STATE_DIR
  ? path.resolve(process.env.RESTORE_STATE_DIR)
  : path.join(os.tmpdir(), "store-app-restore-locks");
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
    if (saved.database !== database
      || typeof saved.stageDb !== "string" || !/^restore_stage_[0-9]+_[0-9]+$/.test(saved.stageDb)
      || typeof saved.oldDb !== "string" || !/^restore_old_[0-9]+_[0-9]+$/.test(saved.oldDb)
      || typeof saved.token !== "string" || !/^[a-f0-9]{32}$/.test(saved.token)
      || !Number.isInteger(Number(saved.pid)) || Number(saved.pid) <= 0
      || !["LOCKED", "PRE_BACKUP", "IMPORT_DATABASE", "EXTRACT_FILES", "RESTORE_OBJECTS", "DATABASE_CUTOVER", "FILE_CUTOVER", "VERIFYING", "RESTORE_COMPLETE"].includes(saved.phase)
      || !["NOT_STARTED", "PREPARED", "OLD_DATABASE_PRESERVED", "DATABASE_SWAPPED", "RESTORE_COMPLETE"].includes(saved.databaseCutoverState)
      || !["NOT_STARTED", "PROMOTION_STARTED", "OLD_FILES_PRESERVED", "NO_OLD_FILES", "FILES_PROMOTED"].includes(saved.filesCutoverState)) return { status: "RECOVERY_REQUIRED" };
    // Once database cutover starts, recovery must know the exact original and
    // staged table identities. Do not treat omitted or malformed arrays as an
    // empty schema: that could make recovery drop the only remaining copy.
    if (saved.databaseCutoverState !== "NOT_STARTED" && saved.databaseCutoverState !== "RESTORE_COMPLETE") {
      const validTableList = value => Array.isArray(value)
        && value.length > 0
        && value.every(name => typeof name === "string" && /^[A-Za-z0-9_]{1,64}$/.test(name))
        && new Set(value.map(name => name.toLowerCase())).size === value.length;
      if (!validTableList(saved.targetTables) || !validTableList(saved.stageTables)) return { status: "RECOVERY_REQUIRED" };
    }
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
      // Wait briefly if a server-side RENAME TABLE from the killed process is still in flight
      let oldTables = [];
      let stageTables = [];
      let targetTables = [];
      const expectedTargetCount = Array.isArray(saved.targetTables) ? saved.targetTables.length : 0;
      const expectedStageCount = Array.isArray(saved.stageTables) ? saved.stageTables.length : 0;
      const deadline = Date.now() + 5_000;
      while (true) {
        oldTables = await listTables(saved.oldDb);
        stageTables = await listTables(saved.stageDb);
        targetTables = await listTables(database);
        const partialOld = expectedTargetCount > 0 && oldTables.length > 0 && oldTables.length < expectedTargetCount;
        const partialStage = expectedStageCount > 0 && stageTables.length > 0 && stageTables.length < expectedStageCount && oldTables.length === expectedTargetCount;
        if ((!partialOld && !partialStage) || Date.now() >= deadline) break;
        await new Promise(resolveWait => setTimeout(resolveWait, 150));
      }

      // Before dropping either temporary schema, prove that every original
      // table is still present in the target or preserved old schema. A valid
      // stage schema is not evidence that an original table survived cutover.
      if (expectedTargetCount > 0) {
        const originalNamesStillPresent = new Set([...oldTables, ...targetTables].map(name => name.toLowerCase()));
        const missingOriginals = saved.targetTables.filter(name => !originalNamesStillPresent.has(String(name).toLowerCase()));
        if (missingOriginals.length) {
          console.error(`[restore-recovery] refusing to drop temp DBs for ${database}; ${missingOriginals.length} original table(s) are missing from target and old schemas`);
          return { status: "RECOVERY_REQUIRED", phase: saved.phase };
        }
      }

      if (oldTables.length) {
        const oldSet = new Set(oldTables.map(name => name.toLowerCase()));
        const stageSet = new Set(stageTables.map(name => name.toLowerCase()));
        const targetSet = new Set(targetTables.map(name => name.toLowerCase()));
        // If target still holds tables from the interrupted swap, move them to stageDb (when safe)
        if (targetTables.length) {
          const conflicting = targetTables.filter(name => stageSet.has(name.toLowerCase()) && !oldSet.has(name.toLowerCase()));
          if (conflicting.length) return { status: "RECOVERY_REQUIRED", phase: saved.phase };
          const toMove = targetTables.filter(name => !stageSet.has(name.toLowerCase()));
          if (toMove.length) {
            await connection.query(`CREATE DATABASE IF NOT EXISTS ${quoteId(saved.stageDb)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
            await rename(database, saved.stageDb, toMove);
          }
          // Refresh after moving target tables out
          targetTables = await listTables(database);
        }
        // Only restore oldTables that aren't already in targetDb
        const targetAfterSet = new Set(targetTables.map(name => name.toLowerCase()));
        const restoreOld = oldTables.filter(name => !targetAfterSet.has(name.toLowerCase()));
        if (restoreOld.length) await rename(saved.oldDb, database, restoreOld);
        // Never drop oldDb or stageDb if expected original tables are missing from targetDb
        if (expectedTargetCount > 0) {
          const restoredSet = new Set((await listTables(database)).map(name => name.toLowerCase()));
          const missing = saved.targetTables.filter(name => !restoredSet.has(String(name).toLowerCase()));
          if (missing.length) {
            console.error(`[restore-recovery] refusing to drop temp DBs for ${database}; missing ${missing.length} original table(s)`);
            return { status: "RECOVERY_REQUIRED", phase: saved.phase };
          }
        }
        const remainingOld = await listTables(saved.oldDb);
        if (remainingOld.length) return { status: "RECOVERY_REQUIRED", phase: saved.phase };
        void targetSet;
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
