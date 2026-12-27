// Failure-coverage integration tests for backup/restore (epic_test only).
//
// Uses the real stepped engines against the disposable _test database.
// A "process kill" is simulated the way the panel/host actually recovers:
// the job summary is JSON round-tripped between every step and a fresh
// object continues, so only persisted checkpoint state may be relied on.
//
// Covered: backup interruption/resume + discard of incomplete artifacts,
// corrupted/truncated archive validation with the database unchanged,
// restore resume across every phase boundary, failure during file
// staging, failure during staging verification, failure during cutover
// (inconsistent retained-old state), post-verify failure after cutover,
// rollback after partial failure and after a completed restore,
// maintenance-flag transitions, retained-old cleanup.
//
// Restore replaces ALL included tables in epic_test (same as the other
// suites). Fixtures use failure-* slug/email patterns so the suite
// runner's preflight cleanup can remove leftovers after a crash.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveTestDatabaseUrl } from "./lib/test-db-url.mjs";
import { initialBackupSummary, stepBackup, discardIncompleteBackup } from "./lib/backup-engine.mjs";
import {
  initialRestoreSummary, stepRestore, rollbackRestore, cleanupRetainedOldData,
} from "./lib/restore-engine.mjs";
import { validateArchive, parseCentralDirectory } from "./lib/backup-validate.mjs";
import { stagingTableName, oldTableName } from "./lib/restore-cutover.mjs";

const runId = randomUUID().slice(0, 8);
const { url: databaseUrl, databaseName } = resolveTestDatabaseUrl("epic_test");
assert.ok(databaseName.endsWith("_test"), `refusing non-_test database ${databaseName}`);
console.log(`Failure-coverage proof against "${databaseName}" (run ${runId})`);

const mysql = (await import("mysql2/promise")).default;
const parsed = new URL(databaseUrl);
const connection = await mysql.createConnection({
  host: decodeURIComponent(parsed.hostname),
  port: Number(parsed.port || 3306),
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password || ""),
  database: databaseName,
  charset: "utf8mb4",
});

// Verify database identity before any operation.
{
  const [[row]] = await connection.query("SELECT DATABASE() AS db");
  assert.equal(row.db, databaseName, "connected database does not match resolved _test database");
  assert.ok(String(row.db).endsWith("_test"));
}

const quoteId = (v) => `\`${String(v).replaceAll("`", "``")}\``;
const [tableRows] = await connection.query(
  "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'",
);
const actualTable = (name) =>
  tableRows.map((r) => r.name).find((n) => n.toLowerCase() === name.toLowerCase()) ?? name;
const T = {
  user: actualTable("User"), category: actualTable("Category"),
  product: actualTable("Product"), productImage: actualTable("ProductImage"),
  storeConfig: actualTable("StoreConfig"), session: actualTable("Session"),
};

async function tableExists(name) {
  const [rows] = await connection.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) = LOWER(?)",
    [name],
  );
  return rows.length > 0;
}

// Insert with only columns that exist; fill NOT NULL columns without a
// database default (Prisma client-side defaults) with type-appropriate
// values so raw SQL fixtures work on Windows and Linux table casing.
async function insertRow(table, values) {
  const [columns] = await connection.query(
    `SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def,
            DATA_TYPE AS type, EXTRA AS extra
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table],
  );
  const data = {};
  for (const column of columns) {
    if (values[column.name] !== undefined) { data[column.name] = values[column.name]; continue; }
    if (column.nullable === "YES" || column.def !== null || /auto_increment/i.test(column.extra || "")) continue;
    const type = String(column.type).toLowerCase();
    if (["datetime", "timestamp", "date"].includes(type)) data[column.name] = new Date();
    else if (["tinyint", "smallint", "mediumint", "int", "bigint"].includes(type)) data[column.name] = 0;
    else if (["decimal", "float", "double"].includes(type)) data[column.name] = 0;
    else if (type === "json") data[column.name] = "[]";
    else data[column.name] = "";
  }
  const names = Object.keys(data);
  await connection.query(
    `INSERT INTO ${quoteId(table)} (${names.map(quoteId).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    names.map((n) => data[n]),
  );
}

async function cleanupFixtures() {
  await connection.query(
    `DELETE pi FROM ${quoteId(T.productImage)} pi JOIN ${quoteId(T.product)} p ON p.id = pi.productId WHERE p.slug LIKE 'failure-product-%'`,
  ).catch(() => {});
  await connection.query(`DELETE FROM ${quoteId(T.product)} WHERE slug LIKE 'failure-product-%'`).catch(() => {});
  await connection.query(`DELETE FROM ${quoteId(T.category)} WHERE slug LIKE 'failure-category-%'`).catch(() => {});
  await connection.query(
    `DELETE s FROM ${quoteId(T.session)} s JOIN ${quoteId(T.user)} u ON u.id = s.userId WHERE u.email LIKE 'failure-%@example.test'`,
  ).catch(() => {});
  await connection.query(`DELETE FROM ${quoteId(T.user)} WHERE email LIKE 'failure-%@example.test'`).catch(() => {});
}

const workDir = await mkdtemp(join(tmpdir(), `epic-failure-${runId}-`));
const uploadsDir = join(workDir, "uploads");
const backupDir = join(workDir, "backups");
await mkdir(join(uploadsDir, "products"), { recursive: true });
await mkdir(backupDir, { recursive: true });
const imageName = `failure-${runId}.webp`;
const imagePath = join(uploadsDir, "products", imageName);
await writeFile(imagePath, Buffer.alloc(90_000, 11));

process.env.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY || "phase1-test-app-encryption-key-0123456789";
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  UPLOADS_DIR: uploadsDir,
  FRONTEND_URL: "http://127.0.0.1",
};
const drainCheck = async () => true;
const roundTrip = (summary) => JSON.parse(JSON.stringify(summary));

const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push([name, "PASS"]);
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
    return detail;
  } catch (error) {
    results.push([name, "FAIL"]);
    console.error(`FAIL ${name}: ${error.message}`);
    throw error;
  }
}

const adminId = randomUUID();
const categoryId = randomUUID();
const productId = randomUUID();
const originalName = `Failure Product ${runId}`;
const mutatedName = `Failure Mutated ${runId}`;
let priorStorageConfig;
let storeConfigCreated = false;
let archivePath;
let archiveName;

async function productName() {
  const [[row]] = await connection.query(
    `SELECT name FROM ${quoteId(T.product)} WHERE slug = ?`, [`failure-product-${runId}`],
  );
  return row?.name ?? null;
}
async function mutate() {
  await connection.query(
    `UPDATE ${quoteId(T.product)} SET name = ? WHERE slug = ?`,
    [mutatedName, `failure-product-${runId}`],
  );
  await rm(imagePath, { force: true });
}
async function assertMutatedIntact(label) {
  assert.equal(await productName(), mutatedName, `${label}: live mutated data must stay intact`);
  await assert.rejects(() => stat(imagePath), `${label}: live image state must stay mutated (absent)`);
}

async function runBackupStepped() {
  let summary = initialBackupSummary({
    jobId: randomUUID(), backupDir, databaseName, appVersion: "failure-coverage",
  });
  const phases = [];
  let sawMaintenance = false;
  for (let i = 0; i < 5000 && summary.phase !== "COMPLETED"; i += 1) {
    summary = roundTrip(summary); // simulated kill/restart between steps
    await stepBackup(summary, { env, budgetMs: 50, drainCheck });
    if (!phases.includes(summary.phase)) phases.push(summary.phase);
    if (summary.maintenanceHeld) sawMaintenance = true;
  }
  assert.equal(summary.phase, "COMPLETED", "backup did not complete");
  assert.equal(summary.maintenanceHeld, false, "maintenance must be released after backup");
  assert.ok(sawMaintenance, "maintenance must be held during export/scan");
  return { summary, phases };
}

function newRestoreJob(path = archivePath, name = archiveName) {
  return initialRestoreSummary({
    jobId: randomUUID(), archiveName: name, archivePath: path,
    backupDir, databaseName, uploadsDir,
  });
}

// Step a restore with a JSON round-trip (simulated kill) between steps,
// optionally stopping when a phase is reached.
async function stepRestoreUntil(summary, stopPhase = null) {
  const phases = [];
  let sawMaintenance = false;
  for (let i = 0; i < 500 && summary.phase !== "COMPLETED"; i += 1) {
    if (stopPhase && summary.phase === stopPhase) break;
    if (!phases.includes(summary.phase)) phases.push(summary.phase);
    summary = roundTrip(summary);
    await stepRestore(summary, { env, budgetMs: 5000, drainCheck });
    if (!phases.includes(summary.phase)) phases.push(summary.phase);
    if (summary.maintenanceHeld) sawMaintenance = true;
  }
  return { summary, phases, sawMaintenance };
}

function tamperProductCount(summary) {
  const counts = summary.checkpoint.manifest.tableCounts;
  const key = Object.keys(counts).find((k) => k.toLowerCase() === "product");
  assert.ok(key, "manifest tableCounts must include the product table");
  counts[key] = { ...counts[key], exported: Number(counts[key].exported ?? counts[key].source) + 999 };
}

try {
  await cleanupFixtures();
  const [[configRow]] = await connection.query(
    `SELECT storageConfig FROM ${quoteId(T.storeConfig)} WHERE id = 'store-config-singleton'`,
  ).catch(() => [[]]);
  if (configRow) {
    priorStorageConfig = configRow.storageConfig;
    await connection.query(
      `UPDATE ${quoteId(T.storeConfig)} SET storageConfig = NULL WHERE id = 'store-config-singleton'`,
    );
  } else {
    await insertRow(T.storeConfig, {
      id: "store-config-singleton", storeName: "Failure Coverage Store",
      isOnboarded: 1, storageConfig: null,
    });
    storeConfigCreated = true;
  }
  await insertRow(T.user, {
    id: adminId, name: "Failure Admin", email: `failure-admin-${runId}@example.test`,
    emailVerified: 1, passwordHash: "$2a$10$failurecoveragefixturehashvalue0000000000000000000",
    role: "ADMIN",
  });
  await insertRow(T.category, {
    id: categoryId, name: `Failure Category ${runId}`, slug: `failure-category-${runId}`,
  });
  await insertRow(T.product, {
    id: productId, categoryId, name: originalName, slug: `failure-product-${runId}`,
    description: "failure coverage proof", price: "300.00", stock: 2,
    images: JSON.stringify([`/uploads/products/${imageName}`]),
  });
  await insertRow(T.productImage, {
    id: randomUUID(), productId, url: `/uploads/products/${imageName}`, isFeatured: 1,
  });

  await check("backup interruption/resume from serialized checkpoint at every step", async () => {
    const { summary, phases } = await runBackupStepped();
    archiveName = summary.finalName;
    archivePath = join(backupDir, archiveName);
    const report = await validateArchive(archivePath);
    assert.equal(report.valid, true);
    return `phases ${phases.join(">")}, archive ${archiveName}`;
  });

  await check("discard incomplete backup removes only its own artifacts", async () => {
    let summary = initialBackupSummary({
      jobId: randomUUID(), backupDir, databaseName, appVersion: "failure-coverage",
    });
    for (let i = 0; i < 3 && summary.phase !== "COMPLETED"; i += 1) {
      summary = roundTrip(summary);
      await stepBackup(summary, { env, budgetMs: 50, drainCheck });
    }
    await discardIncompleteBackup(summary);
    await assert.rejects(() => stat(join(backupDir, summary.partialName)));
    await assert.rejects(() => stat(summary.workspace));
    assert.ok((await stat(archivePath)).size > 0, "completed archive must survive discard");
    return "partial + workspace removed, completed archive retained";
  });

  await check("corrupted and truncated archives rejected by validation, DB unchanged", async () => {
    const bytes = await readFile(archivePath);
    const { entries } = await parseCentralDirectory(archivePath);
    const imageEntry = entries.find((e) => e.name.endsWith(imageName));
    assert.ok(imageEntry, "archive must contain the fixture image");
    const corrupted = Buffer.from(bytes);
    const flipAt = Math.min(corrupted.length - 1, imageEntry.localHeaderOffset + 200);
    corrupted[flipAt] ^= 0xff;
    const corruptedPath = join(workDir, "corrupted.zip");
    await writeFile(corruptedPath, corrupted);
    await assert.rejects(() => validateArchive(corruptedPath), undefined, "corrupted archive must be rejected");
    const truncatedPath = join(workDir, "truncated.zip");
    await writeFile(truncatedPath, bytes.subarray(0, Math.floor(bytes.length / 2)));
    await assert.rejects(() => validateArchive(truncatedPath), undefined, "truncated archive must be rejected");
    assert.equal(await productName(), originalName, "validation must not change the database");
    return "CRC/SHA + truncation rejected, live data untouched";
  });

  await mutate();

  let completedRestore;
  await check("restore resume across every phase boundary (kill between steps)", async () => {
    const { summary, phases, sawMaintenance } = await stepRestoreUntil(newRestoreJob());
    completedRestore = summary;
    assert.equal(summary.phase, "COMPLETED");
    assert.equal(summary.maintenanceHeld, false, "maintenance released on completion");
    assert.ok(sawMaintenance, "maintenance held during restore");
    for (const phase of ["SAFETY_BACKUP", "DRAINING", "STAGE_FILES", "IMPORT_DB", "TRANSFORM", "VERIFY", "CUTOVER"]) {
      assert.ok(phases.includes(phase), `phase ${phase} should be traversed (saw ${phases.join(">")})`);
    }
    assert.equal(await productName(), originalName, "archived product name restored");
    assert.equal((await stat(imagePath)).size, 90_000, "archived image restored");
    assert.ok(summary.safetyBackupName, "safety backup recorded");
    assert.ok(await tableExists(oldTableName(summary.jobId, T.product)), "retained old product table exists");
    return `phases ${phases.join(">")}`;
  });

  await check("rollback after completed restore returns mutated data", async () => {
    const summary = await rollbackRestore(roundTrip(completedRestore), env);
    assert.equal(summary.phase, "ROLLED_BACK");
    assert.equal(summary.maintenanceHeld, false);
    await assertMutatedIntact("rollback after completed restore");
    assert.equal(await tableExists(stagingTableName(summary.jobId, T.product)), false, "staging cleaned");
    assert.equal(await tableExists(oldTableName(summary.jobId, T.product)), false, "retained old consumed");
    return "mutated store live again, staging/old tables gone";
  });

  await check("failure during file staging, then rollback leaves live data intact", async () => {
    const copyPath = join(workDir, "staging-failure.zip");
    await copyFile(archivePath, copyPath);
    let { summary } = await stepRestoreUntil(newRestoreJob(copyPath, "staging-failure.zip"), "STAGE_FILES");
    assert.equal(summary.phase, "STAGE_FILES");
    await rm(copyPath, { force: true }); // archive disappears mid-restore
    summary = roundTrip(summary);
    await assert.rejects(
      () => stepRestore(summary, { env, budgetMs: 5000, drainCheck }),
      undefined, "staging without the archive must fail",
    );
    const rolled = await rollbackRestore(roundTrip(summary), env);
    assert.equal(rolled.phase, "ROLLED_BACK");
    assert.equal(rolled.maintenanceHeld, false);
    await assertMutatedIntact("staging failure rollback");
    const stageDir = join(dirname(uploadsDir), `.epic-restore-stage-${String(summary.jobId).slice(0, 8)}`);
    await assert.rejects(() => stat(stageDir), "stage folder cleaned by rollback");
    return "live data intact, stage folder removed";
  });

  await check("failure during staging verification, then rollback leaves live data intact", async () => {
    let { summary } = await stepRestoreUntil(newRestoreJob(), "VERIFY");
    assert.equal(summary.phase, "VERIFY");
    assert.ok(await tableExists(stagingTableName(summary.jobId, T.product)), "staging tables exist before verify");
    tamperProductCount(summary);
    summary = roundTrip(summary);
    await assert.rejects(
      () => stepRestore(summary, { env, budgetMs: 5000, drainCheck }),
      /verification failed/i,
    );
    const rolled = await rollbackRestore(roundTrip(summary), env);
    assert.equal(rolled.phase, "ROLLED_BACK");
    assert.equal(rolled.maintenanceHeld, false);
    await assertMutatedIntact("verify failure rollback");
    assert.equal(await tableExists(stagingTableName(summary.jobId, T.product)), false, "staging dropped");
    return "verify failure contained, staging dropped";
  });

  await check("failure during cutover (inconsistent retained-old state), rollback restores FKs", async () => {
    let { summary } = await stepRestoreUntil(newRestoreJob(), "CUTOVER");
    assert.equal(summary.phase, "CUTOVER");
    const fakeOld = oldTableName(summary.jobId, T.category);
    await connection.query(`CREATE TABLE ${quoteId(fakeOld)} (id INT) ENGINE=InnoDB`);
    summary = roundTrip(summary);
    try {
      await assert.rejects(
        () => stepRestore(summary, { env, budgetMs: 5000, drainCheck }),
        /inconsistent/i,
      );
    } finally {
      await connection.query(`DROP TABLE IF EXISTS ${quoteId(fakeOld)}`);
    }
    const rolled = await rollbackRestore(roundTrip(summary), env);
    assert.equal(rolled.phase, "ROLLED_BACK");
    assert.equal(rolled.maintenanceHeld, false);
    await assertMutatedIntact("cutover failure rollback");
    assert.equal(await tableExists(stagingTableName(summary.jobId, T.product)), false, "staging dropped");
    const [fks] = await connection.query(
      `SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) = 'session'
         AND REFERENCED_TABLE_NAME IS NOT NULL`,
    );
    assert.ok(fks.length > 0, "excluded-table FKs dropped during failed cutover must be re-added by rollback");
    return "cutover refused inconsistent state, FKs restored";
  });

  await check("post-verify failure after cutover, then rollback returns mutated data", async () => {
    let { summary } = await stepRestoreUntil(newRestoreJob(), "CUTOVER");
    tamperProductCount(summary);
    summary = roundTrip(summary);
    await assert.rejects(
      () => stepRestore(summary, { env, budgetMs: 5000, drainCheck }),
      /Post-restore verification failed/i,
    );
    assert.equal(await productName(), originalName, "cutover already happened before post-verify");
    const rolled = await rollbackRestore(roundTrip(summary), env);
    assert.equal(rolled.phase, "ROLLED_BACK");
    assert.equal(rolled.maintenanceHeld, false);
    await assertMutatedIntact("post-verify failure rollback");
    return "rollback after cutover works";
  });

  await check("final restore completes and retained-old cleanup is explicit", async () => {
    let { summary } = await stepRestoreUntil(newRestoreJob());
    assert.equal(summary.phase, "COMPLETED");
    assert.equal(await productName(), originalName);
    assert.equal((await stat(imagePath)).size, 90_000);
    assert.ok(await tableExists(oldTableName(summary.jobId, T.product)), "old data retained until cleanup");
    await cleanupRetainedOldData(roundTrip(summary), env);
    assert.equal(await tableExists(oldTableName(summary.jobId, T.product)), false, "old tables deleted by cleanup");
    assert.equal(await productName(), originalName, "live data unaffected by cleanup");
    return "restore + explicit cleanup verified";
  });
} finally {
  await cleanupFixtures().catch(() => {});
  if (storeConfigCreated) {
    await connection.query(
      `DELETE FROM ${quoteId(T.storeConfig)} WHERE id = 'store-config-singleton'`,
    ).catch(() => {});
  } else if (priorStorageConfig !== undefined) {
    await connection.query(
      `UPDATE ${quoteId(T.storeConfig)} SET storageConfig = ? WHERE id = 'store-config-singleton'`,
      [priorStorageConfig === null || typeof priorStorageConfig === "string"
        ? priorStorageConfig : JSON.stringify(priorStorageConfig)],
    ).catch(() => {});
  }
  await connection.end().catch(() => {});
  await rm(workDir, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter(([, status]) => status === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} failure-coverage checks passed`);
if (failed.length) process.exitCode = 1;
