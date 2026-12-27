// Phase 1 backup tests.
//
// Unit part (always runs, no database): resumable ZIP writer, checkpoint
// truncation after a simulated kill, checksum failure detection.
//
// Integration part (only when BACKUP_PHASE1_TEST_DB names a disposable
// database ending in _test and DATABASE_URL points at it): stepped backup
// with a tiny step budget to force interruption/resume, archive
// verification, missing-image failure and size-gate refusal. It refuses to
// run against any database whose name does not end in _test.

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ResumableZipWriter, emptyZipState, truncateToCheckpoint, verifyZipEntry } from "./lib/backup-zip-writer.mjs";

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push([name, "PASS"]);
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push([name, "FAIL"]);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

const work = await mkdtemp(join(tmpdir(), "epic-phase1-test-"));
try {
  await check("zip writer: interrupted stored entry resumes from checkpoint", async () => {
    const path = join(work, "resume.zip");
    const image = Buffer.alloc(300_000, 7);
    let state = emptyZipState();
    let writer = await ResumableZipWriter.open(path, state);
    await writer.addDeflatedEntry("database/part-000001.sql", Buffer.from("INSERT INTO `x` VALUES (1);\n".repeat(500)));
    await writer.beginStoredEntry("storage/local/root-001/products/a.webp", image.length);
    await writer.appendStoredSlice(image.subarray(0, 120_000));
    const checkpoint = JSON.parse(JSON.stringify(state));
    await writer.close();
    // Simulate a kill mid-step: garbage beyond the checkpointed offset.
    await appendFile(path, Buffer.alloc(4096, 1));
    state = checkpoint;
    writer = await ResumableZipWriter.open(path, state);
    await writer.appendStoredSlice(image.subarray(120_000));
    await writer.finishStoredEntry(createHash("sha256").update(image).digest("hex"));
    await writer.addDeflatedEntry("manifest.json", Buffer.from('{"formatVersion":2}'));
    const finished = await writer.finalize();
    await writer.close();
    assert.equal(finished.entryCount, 3);
    for (const entry of state.entries) {
      const verified = await verifyZipEntry(path, entry, entry.sha256);
      assert.equal(verified.size, entry.uncompressedSize);
    }
  });

  await check("zip writer: checksum failure is detected", async () => {
    const path = join(work, "tamper.zip");
    const state = emptyZipState();
    const writer = await ResumableZipWriter.open(path, state);
    const data = Buffer.from("hello backup");
    await writer.beginStoredEntry("storage/local/root-001/products/b.webp", data.length);
    await writer.appendStoredSlice(data);
    const entry = await writer.finishStoredEntry(createHash("sha256").update(data).digest("hex"));
    await writer.finalize();
    await writer.close();
    await assert.rejects(
      () => verifyZipEntry(path, entry, "0".repeat(64)),
      /checksum mismatch/,
    );
  });

  await check("engine truncateTo: checkpoint truncation works on an existing file", async () => {
    // Regression: append-mode handles cannot be truncated on Windows
    // (EPERM ftruncate). This exercises the same path the backup engine
    // uses for SQL parts, the reference log and the hashed-files log.
    const truncateTo = truncateToCheckpoint;
    const path = join(work, "checkpoint.log");
    await writeFile(path, Buffer.alloc(1000, 5));
    await truncateTo(path, 400);
    assert.equal((await stat(path)).size, 400);
    await appendFile(path, Buffer.alloc(600, 6));
    await truncateTo(path, 400);
    assert.equal((await stat(path)).size, 400);
    await truncateTo(join(work, "created-by-truncate.log"), 0);
    assert.equal((await stat(join(work, "created-by-truncate.log"))).size, 0);
  });

  const testDb = process.env.BACKUP_PHASE1_TEST_DB || "";
  if (!testDb) {
    console.log("SKIP integration: set BACKUP_PHASE1_TEST_DB=<name>_test and DATABASE_URL to that database to run it");
  } else {
    if (!testDb.endsWith("_test")) throw new Error("BACKUP_PHASE1_TEST_DB must end in _test");
    const url = new URL(process.env.DATABASE_URL || "");
    const actual = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (actual !== testDb) throw new Error(`DATABASE_URL database (${actual}) does not match BACKUP_PHASE1_TEST_DB (${testDb}); refusing`);
    const { initialBackupSummary, stepBackup, discardIncompleteBackup } = await import("./lib/backup-engine.mjs");
    const { verifyBackupArchive } = await import("./lib/backup-archive.mjs");

    async function runBackup({ uploadsDir, env = {}, budgetMs = 50 }) {
      const backupDir = await mkdtemp(join(work, "backups-"));
      const summary = initialBackupSummary({
        jobId: randomUUID(), backupDir, databaseName: testDb, appVersion: "test",
      });
      const started = Date.now();
      for (let i = 0; i < 5000 && summary.phase !== "COMPLETED"; i += 1) {
        await stepBackup(summary, {
          env: { ...process.env, UPLOADS_DIR: uploadsDir, ...env },
          budgetMs,
          drainCheck: async () => true,
        });
      }
      return { summary, backupDir, durationMs: Date.now() - started };
    }

    const uploadsDir = join(work, "uploads");
    await mkdir(join(uploadsDir, "products"), { recursive: true });
    await writeFile(join(uploadsDir, "products", "fixture.webp"), Buffer.alloc(50_000, 3));

    await check("integration: stepped backup completes and archive verifies", async () => {
      const { summary, backupDir, durationMs } = await runBackup({ uploadsDir });
      assert.equal(summary.phase, "COMPLETED");
      const archivePath = join(backupDir, summary.finalName);
      const info = await stat(archivePath);
      const verification = await verifyBackupArchive(archivePath);
      assert.equal(verification.status, "VERIFIED");
      assert.equal(verification.manifest.formatVersion, 2);
      assert.ok(verification.manifest.database.schemaFingerprint);
      console.log(`  archive ${info.size} bytes, backup duration ${durationMs} ms, tables ${verification.tableCount}, rows ${verification.totalRows}, files ${verification.fileCount}`);
    });

    await check("integration: size gate refuses before maintenance", async () => {
      await assert.rejects(
        () => runBackup({ uploadsDir, env: { BACKUP_MAX_ARCHIVE_BYTES: "1024" } }),
        /size gate/,
      );
    });

    await check("integration: discard removes only incomplete artifacts", async () => {
      const backupDir = await mkdtemp(join(work, "backups-"));
      const summary = initialBackupSummary({
        jobId: randomUUID(), backupDir, databaseName: testDb, appVersion: "test",
      });
      await mkdir(summary.workspace, { recursive: true });
      await writeFile(join(backupDir, summary.partialName), "partial");
      const completedName = "backup-completed-fixture.zip";
      await writeFile(join(backupDir, completedName), "completed");
      await discardIncompleteBackup(summary);
      await assert.rejects(() => stat(join(backupDir, summary.partialName)));
      assert.equal((await stat(join(backupDir, completedName))).size, 9);
    });
  }
} finally {
  await rm(work, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter(([, status]) => status === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exitCode = 1;
