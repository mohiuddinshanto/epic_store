import "dotenv/config";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";
import lockModule from "./lib/restore-lock.cjs";

const args = process.argv.slice(2);
const target = requireConfirmedDatabase(process.env.DATABASE_URL, args, ["_test"]);
assertDisposableTestDatabase(target.url.toString());
const runId = `${Date.now()}_${process.pid}`;
const stageDb = `restore_stage_${runId}`;
const oldDb = `restore_old_${runId}`;
const table = "RecoveryGuardOriginal";
const lockPath = lockModule.lockPath(target.database);
const connection = await mysql.createConnection({
  host: target.url.hostname,
  port: Number(target.url.port || 3306),
  user: decodeURIComponent(target.url.username),
  password: decodeURIComponent(target.url.password),
  charset: "utf8mb4",
});
let passed = false;
let stageCreated = false;
try {
  const [[existingLock]] = await connection.query("SELECT 1 AS present");
  assert.equal(existingLock.present, 1, "test connection must be established before recovery fixture changes");
  try { await readFile(lockPath, "utf8"); throw new Error("A pre-existing recovery lock must be preserved; refusing the test"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const [existingSchemas] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (?, ?)", [stageDb, oldDb]);
  assert.equal(existingSchemas.length, 0, "generated recovery schemas must not already exist");

  await connection.query(`CREATE DATABASE \`${stageDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  stageCreated = true;
  await connection.query(`CREATE TABLE \`${stageDb}\`.\`${table}\` (id VARCHAR(64) PRIMARY KEY)`);
  await connection.query(`INSERT INTO \`${stageDb}\`.\`${table}\` VALUES ('preserve-this-stage-data')`);
  await mkdir(lockModule.root, { recursive: true, mode: 0o700 });
  const journal = {
    token: "a".repeat(32),
    database: target.database,
    stageDb,
    oldDb,
    pid: process.pid,
    phase: "DATABASE_CUTOVER",
    databaseCutoverState: "DATABASE_SWAPPED",
    filesCutoverState: "NOT_STARTED",
    heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    targetTables: [table],
    stageTables: [table],
  };
  await writeFile(lockPath, JSON.stringify(journal), { encoding: "utf8", flag: "wx", mode: 0o600 });

  const first = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 });
  assert.equal(first.status, "RECOVERY_REQUIRED", "missing old and target originals must retain the recovery lock");
  const [[stageRow]] = await connection.query(`SELECT id FROM \`${stageDb}\`.\`${table}\` WHERE id='preserve-this-stage-data'`);
  assert.ok(stageRow, "staging evidence must survive a failed identity check");
  const [targetRows] = await connection.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?", [target.database, table]);
  assert.equal(targetRows.length, 0, "the guard fixture must remain isolated from application tables");
  const [oldSchemaRows] = await connection.query("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?", [oldDb]);
  assert.equal(oldSchemaRows.length, 0, "the synthetic old database must remain absent");

  const repeated = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 });
  assert.equal(repeated.status, "RECOVERY_REQUIRED", "repeated recovery must continue to fail closed");
  await readFile(lockPath, "utf8");

  const missingTableIdentity = {
    token: "b".repeat(32),
    database: target.database,
    stageDb,
    oldDb,
    pid: process.pid,
    phase: "DATABASE_CUTOVER",
    databaseCutoverState: "DATABASE_SWAPPED",
    filesCutoverState: "NOT_STARTED",
    heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
  };
  await writeFile(lockPath, JSON.stringify(missingTableIdentity), { encoding: "utf8" });
  const missingMetadata = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 });
  assert.equal(missingMetadata.status, "RECOVERY_REQUIRED", "cutover journals without table identities must be rejected");
  await readFile(lockPath, "utf8");
  const [[preservedStageRow]] = await connection.query(`SELECT id FROM \`${stageDb}\`.\`${table}\` WHERE id='preserve-this-stage-data'`);
  assert.ok(preservedStageRow, "malformed cutover metadata must not drop staging evidence");

  await writeFile(lockPath, "{invalid-json", { encoding: "utf8" });
  const malformed = await lockModule.recoverStaleRestoreLock(target.url.toString(), { staleAfterMs: 0 });
  assert.equal(malformed.status, "LOCK_UNREADABLE", "malformed journals must be reported as unreadable");
  await readFile(lockPath, "utf8");
  passed = true;
  console.log(JSON.stringify({ status: "PASS", database: target.database, missingOriginal: first.status, repeatedRecovery: repeated.status, missingTableIdentity: missingMetadata.status, malformedJournal: malformed.status, stagePreserved: true, lockPreserved: true }, null, 2));
} finally {
  await connection.end();
  if (passed) {
    await rm(lockPath, { force: true });
    if (stageCreated) await mysql.createConnection({
      host: target.url.hostname,
      port: Number(target.url.port || 3306),
      user: decodeURIComponent(target.url.username),
      password: decodeURIComponent(target.url.password),
      charset: "utf8mb4",
    }).then(async cleanup => {
      try { await cleanup.query(`DROP DATABASE \`${stageDb}\``); }
      finally { await cleanup.end(); }
    });
  } else {
    console.error(`[test-recovery-guards] preserved synthetic recovery state for ${target.database}: ${stageDb}`);
  }
}
