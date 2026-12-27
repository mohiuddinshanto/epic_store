// Proof script for the same-database restore cutover method (Stages 2-4).
//
// Run on a disposable database whose name ends in _test:
//   node scripts/test-restore-method.mjs
//
// Credentials: EPIC_TEST_DATABASE_URL, else DATABASE_URL/.env with the
// database name replaced by EPIC_TEST_DB (default epic_test), else
// mysql://root@127.0.0.1:3306/epic_test. Secrets are never printed.
// Refuses any database not ending in _test.
//
// Proves, with its own __epic_proof_ fixture tables (cleaned up after)
// plus inspection of the real store schema:
//  1. staging/old table names fit 64 chars and do not collide
//  2. FK constraint-name collisions are real and are avoided by renaming
//  3. FKs from excluded tables follow renames; drop-before + re-add-after works
//  4. one multi-table RENAME TABLE performs the cutover; a failing
//     multi-table rename changes nothing
//  5. kill-recovery of the image-folder cutover from a journal, idempotently

import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isExcludedTable,
  oldTableName,
  planExcludedForeignKeys,
  quoteId,
  rewriteCreateTableForStaging,
  stagingConstraintName,
  stagingTableName,
} from "./lib/restore-cutover.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const JOB = "proof123";
const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push([name, "PASS"]);
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (error) {
    results.push([name, "FAIL"]);
    console.error(`FAIL ${name}: ${error.message}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// ---- Database resolution (never prints secrets) --------------------------
function resolveDatabaseUrl() {
  if (process.env.EPIC_TEST_DATABASE_URL) return process.env.EPIC_TEST_DATABASE_URL;
  let base = process.env.DATABASE_URL;
  if (!base && existsSync(join(ROOT, ".env"))) {
    const match = readFileSync(join(ROOT, ".env"), "utf8").match(/^DATABASE_URL\s*=\s*"?([^"\r\n]+)"?/m);
    base = match?.[1];
  }
  if (base) {
    const url = new URL(base);
    url.pathname = `/${process.env.EPIC_TEST_DB || "epic_test"}`;
    return url.toString();
  }
  return "mysql://root@127.0.0.1:3306/epic_test";
}

const databaseUrl = resolveDatabaseUrl();
const parsed = new URL(databaseUrl);
const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
if (!databaseName.endsWith("_test")) {
  console.error(`REFUSING: database "${databaseName}" does not end in _test. This proof only runs on a disposable _test database.`);
  process.exit(2);
}
console.log(`Restore-method proof against database "${databaseName}"`);

const mysql = (await import("mysql2/promise")).default;
const connection = await mysql.createConnection({
  host: decodeURIComponent(parsed.hostname),
  port: Number(parsed.port || 3306),
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  database: databaseName,
  charset: "utf8mb4",
});

const PARENT = "__epic_proof_parent";
const CHILD = "__epic_proof_child";
const SESSION = "__epic_proof_session"; // stands in for an excluded table
const COLLISION = "__epic_proof_collision";
const CHILD_FK = "__epic_proof_child_parent_fk";
const SESSION_FK = "__epic_proof_session_parent_fk";
const FIXTURES = [PARENT, CHILD, SESSION, COLLISION];
const stagingParent = stagingTableName(JOB, PARENT);
const stagingChild = stagingTableName(JOB, CHILD);
const oldParent = oldTableName(JOB, PARENT);
const oldChild = oldTableName(JOB, CHILD);
const ALL_FIXTURE_TABLES = [...FIXTURES, stagingParent, stagingChild, oldParent, oldChild];

async function dropFixtures() {
  await connection.query("SET FOREIGN_KEY_CHECKS=0");
  for (const table of ALL_FIXTURE_TABLES) {
    await connection.query(`DROP TABLE IF EXISTS ${quoteId(table)}`).catch(() => {});
  }
  await connection.query("SET FOREIGN_KEY_CHECKS=1");
}

async function tableExists(name) {
  const [rows] = await connection.query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [name],
  );
  return Number(rows[0].n) > 0;
}

async function fkReference(table, constraint) {
  const [rows] = await connection.query(
    `SELECT REFERENCED_TABLE_NAME AS ref FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`,
    [table, constraint],
  );
  return rows[0]?.ref ?? null;
}

const workDir = await mkdtemp(join(tmpdir(), "epic-restore-proof-"));

try {
  await dropFixtures();

  // ---- 1. Real schema: staging names fit and do not collide -------------
  let realTables = [];
  let includedTables = [];
  await check("real schema: staging/old names fit 64 chars, no collisions", async () => {
    const [rows] = await connection.query(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'",
    );
    realTables = rows.map((row) => row.name).filter((name) => !name.startsWith("__epic_proof_"));
    includedTables = realTables.filter((name) => !isExcludedTable(name));
    assert(includedTables.length > 0, "no included store tables found; is this the store schema?");
    const existing = new Set(realTables.map((name) => name.toLowerCase()));
    const generated = new Set();
    let longest = 0;
    for (const table of includedTables) {
      for (const name of [stagingTableName(JOB, table), oldTableName(JOB, table)]) {
        assert(name.length <= 64, `${name} exceeds 64 chars`);
        assert(!existing.has(name.toLowerCase()), `${name} collides with an existing table`);
        assert(!generated.has(name.toLowerCase()), `${name} generated twice`);
        generated.add(name.toLowerCase());
        longest = Math.max(longest, name.length);
      }
    }
    return `${includedTables.length} included tables, longest staging name ${longest}/64 chars`;
  });

  await check("real schema: excluded-table FKs inspected and planned", async () => {
    const [rows] = await connection.query(
      `SELECT k.TABLE_NAME AS tableName, k.CONSTRAINT_NAME AS constraintName,
              k.COLUMN_NAME AS columnName, k.REFERENCED_TABLE_NAME AS referencedTableName,
              k.REFERENCED_COLUMN_NAME AS referencedColumnName, k.ORDINAL_POSITION AS ordinalPosition,
              r.UPDATE_RULE AS updateRule, r.DELETE_RULE AS deleteRule
       FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME IS NOT NULL`,
    );
    const includedFk = rows.filter((row) => !isExcludedTable(row.tableName));
    const plan = planExcludedForeignKeys(rows);
    for (const entry of plan) {
      assert(entry.dropSql.includes("DROP FOREIGN KEY"), "plan entry missing drop SQL");
      assert(entry.readdSql.includes("ADD CONSTRAINT"), "plan entry missing re-add SQL");
    }
    const summary = plan.map((e) => `${e.table}.${e.constraint} -> ${e.referencedTable}`).join("; ") || "none";
    return `${includedFk.length} FK column(s) from included tables; ${plan.length} excluded-table FK(s) to drop/re-add: ${summary}`;
  });

  // ---- Fixtures: live v1, staging v2, excluded session ------------------
  await connection.query(
    `CREATE TABLE ${quoteId(PARENT)} (id VARCHAR(64) NOT NULL PRIMARY KEY, label VARCHAR(100) NOT NULL) ENGINE=InnoDB`,
  );
  await connection.query(
    `CREATE TABLE ${quoteId(CHILD)} (
       id VARCHAR(64) NOT NULL PRIMARY KEY, parentId VARCHAR(64) NOT NULL,
       CONSTRAINT ${quoteId(CHILD_FK)} FOREIGN KEY (parentId) REFERENCES ${quoteId(PARENT)} (id) ON DELETE CASCADE
     ) ENGINE=InnoDB`,
  );
  await connection.query(
    `CREATE TABLE ${quoteId(SESSION)} (
       id VARCHAR(64) NOT NULL PRIMARY KEY, parentId VARCHAR(64) NOT NULL,
       CONSTRAINT ${quoteId(SESSION_FK)} FOREIGN KEY (parentId) REFERENCES ${quoteId(PARENT)} (id) ON DELETE CASCADE
     ) ENGINE=InnoDB`,
  );
  await connection.query(`INSERT INTO ${quoteId(PARENT)} VALUES ('v1-parent', 'live v1')`);
  await connection.query(`INSERT INTO ${quoteId(CHILD)} VALUES ('v1-child', 'v1-parent')`);
  await connection.query(`INSERT INTO ${quoteId(SESSION)} VALUES ('s1', 'v1-parent')`);

  // ---- 2. Constraint-name collision is real; renaming avoids it ---------
  await check("FK constraint names collide schema-wide; staging rename avoids it", async () => {
    let collisionError = null;
    try {
      await connection.query(
        `CREATE TABLE ${quoteId(COLLISION)} (
           id VARCHAR(64) NOT NULL PRIMARY KEY, parentId VARCHAR(64) NOT NULL,
           CONSTRAINT ${quoteId(CHILD_FK)} FOREIGN KEY (parentId) REFERENCES ${quoteId(PARENT)} (id)
         ) ENGINE=InnoDB`,
      );
    } catch (error) {
      collisionError = error;
    }
    assert(collisionError, "creating a second table with the same FK constraint name unexpectedly succeeded");
    await connection.query(`DROP TABLE IF EXISTS ${quoteId(COLLISION)}`);

    for (const table of [PARENT, CHILD]) {
      const [[row]] = await connection.query(`SHOW CREATE TABLE ${quoteId(table)}`);
      const rewritten = rewriteCreateTableForStaging(row["Create Table"], JOB, [PARENT, CHILD]);
      await connection.query(rewritten);
    }
    assert(await tableExists(stagingParent), "staging parent was not created");
    assert(await tableExists(stagingChild), "staging child was not created");
    const stagingRef = await fkReference(stagingChild, stagingConstraintName(JOB, CHILD_FK));
    assert(stagingRef === stagingParent, `staging child FK references ${stagingRef}, expected ${stagingParent}`);
    await connection.query(`INSERT INTO ${quoteId(stagingParent)} VALUES ('v2-parent', 'restored v2')`);
    await connection.query(`INSERT INTO ${quoteId(stagingChild)} VALUES ('v2-child', 'v2-parent')`);
    return `duplicate constraint rejected (${collisionError.code || collisionError.errno}); staging FK ${stagingConstraintName(JOB, CHILD_FK)} -> ${stagingParent}`;
  });

  // ---- 3. Excluded FK follows rename; drop + re-add fixes it ------------
  await check("excluded-table FK follows a renamed table (the hazard)", async () => {
    const moved = "__epic_proof_parent_moved";
    await connection.query(`RENAME TABLE ${quoteId(PARENT)} TO ${quoteId(moved)}`);
    try {
      const ref = await fkReference(SESSION, SESSION_FK);
      assert(ref === moved, `excluded FK references ${ref} after rename, expected it to follow to ${moved}`);
      return `session FK followed ${PARENT} -> ${moved}; without drop/re-add it would point at the old table after cutover`;
    } finally {
      await connection.query(`RENAME TABLE ${quoteId(moved)} TO ${quoteId(PARENT)}`);
    }
  });

  // ---- 4. Single multi-table RENAME cutover -----------------------------
  await check("failing multi-table RENAME changes nothing", async () => {
    let failed = false;
    try {
      await connection.query(
        `RENAME TABLE ${quoteId(PARENT)} TO ${quoteId(oldParent)}, ${quoteId("__epic_proof_missing")} TO ${quoteId("__epic_proof_missing_old")}`,
      );
    } catch {
      failed = true;
    }
    assert(failed, "rename including a missing table unexpectedly succeeded");
    assert(await tableExists(PARENT), "live parent disappeared after failed multi-rename");
    assert(!(await tableExists(oldParent)), "old parent appeared after failed multi-rename");
    return "all-or-nothing rename confirmed on this server";
  });

  await check("cutover: drop excluded FK, one RENAME, re-add, references correct", async () => {
    const [rows] = await connection.query(
      `SELECT k.TABLE_NAME AS tableName, k.CONSTRAINT_NAME AS constraintName,
              k.COLUMN_NAME AS columnName, k.REFERENCED_TABLE_NAME AS referencedTableName,
              k.REFERENCED_COLUMN_NAME AS referencedColumnName, k.ORDINAL_POSITION AS ordinalPosition,
              r.UPDATE_RULE AS updateRule, r.DELETE_RULE AS deleteRule
       FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_SCHEMA = DATABASE() AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL`,
      [SESSION],
    );
    // SESSION stands in for an excluded table; plan with the real planner
    // by presenting it under an excluded name.
    const plan = planExcludedForeignKeys(rows.map((row) => ({ ...row, tableName: "Session" })));
    assert(plan.length === 1, `expected one excluded FK in plan, got ${plan.length}`);
    await connection.query(`ALTER TABLE ${quoteId(SESSION)} DROP FOREIGN KEY ${quoteId(SESSION_FK)}`);

    await connection.query(
      `RENAME TABLE ${quoteId(PARENT)} TO ${quoteId(oldParent)},
                    ${quoteId(CHILD)} TO ${quoteId(oldChild)},
                    ${quoteId(stagingParent)} TO ${quoteId(PARENT)},
                    ${quoteId(stagingChild)} TO ${quoteId(CHILD)}`,
    );

    const [[live]] = await connection.query(`SELECT id, label FROM ${quoteId(PARENT)}`);
    assert(live.id === "v2-parent", `live parent is ${live.id}, expected restored v2-parent`);
    const [[old]] = await connection.query(`SELECT id FROM ${quoteId(oldParent)}`);
    assert(old.id === "v1-parent", `retained old parent is ${old.id}, expected v1-parent`);
    const childRef = await fkReference(CHILD, stagingConstraintName(JOB, CHILD_FK));
    assert(childRef === PARENT, `live child FK references ${childRef}, expected ${PARENT}`);

    // Re-add the excluded FK: it must now bind to the NEW live parent.
    await connection.query("DELETE FROM " + quoteId(SESSION));
    await connection.query(
      `ALTER TABLE ${quoteId(SESSION)} ADD CONSTRAINT ${quoteId(SESSION_FK)}
       FOREIGN KEY (parentId) REFERENCES ${quoteId(PARENT)} (id) ON DELETE CASCADE`,
    );
    await connection.query(`INSERT INTO ${quoteId(SESSION)} VALUES ('s2', 'v2-parent')`);
    let rejected = false;
    try {
      await connection.query(`INSERT INTO ${quoteId(SESSION)} VALUES ('s3', 'v1-parent')`);
    } catch {
      rejected = true;
    }
    assert(rejected, "excluded FK accepted a row referencing only the old table's data");
    return "live=v2, old retained=v1, child FK -> live parent, excluded FK re-bound to new parent";
  });

  await check("constraint names can be restored after old FKs are dropped", async () => {
    // After cutover the live child carries the staging constraint name.
    // Restoring the original name (so schema fingerprints match) requires
    // dropping the retained old table's FK first, then swapping names.
    await connection.query(`ALTER TABLE ${quoteId(oldChild)} DROP FOREIGN KEY ${quoteId(CHILD_FK)}`);
    await connection.query(
      `ALTER TABLE ${quoteId(CHILD)} DROP FOREIGN KEY ${quoteId(stagingConstraintName(JOB, CHILD_FK))}`,
    );
    await connection.query(
      `ALTER TABLE ${quoteId(CHILD)} ADD CONSTRAINT ${quoteId(CHILD_FK)}
       FOREIGN KEY (parentId) REFERENCES ${quoteId(PARENT)} (id) ON DELETE CASCADE`,
    );
    const ref = await fkReference(CHILD, CHILD_FK);
    assert(ref === PARENT, `restored constraint references ${ref}`);
    return `live child constraint restored to ${CHILD_FK}`;
  });

  // ---- 5. Image-folder kill recovery from a journal ---------------------
  // Journal decision is written before any rename. Recovery inspects the
  // journal plus which folders exist and completes or reverses the swap;
  // running it twice is a no-op.
  async function recoverImageCutover(dir) {
    const journal = JSON.parse(await readFile(join(dir, "journal.json"), "utf8"));
    const live = join(dir, "products");
    const staged = join(dir, "products.restore-stage");
    const old = join(dir, "products.restore-old");
    const has = async (path) => existsSync(path);
    if (journal.decision === "complete") {
      if (await has(live) && await has(staged) && !(await has(old))) await rename(live, old);
      if (!(await has(live)) && await has(staged)) await rename(staged, live);
    } else if (journal.decision === "rollback") {
      if (await has(live) && await has(old) && !(await has(staged))) await rename(live, staged);
      if (!(await has(live)) && await has(old)) await rename(old, live);
    }
    journal.phase = "recovered";
    await writeFile(join(dir, "journal.json"), JSON.stringify(journal));
  }
  async function folderWith(dir, name, marker) {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, "marker.txt"), marker);
  }
  const markerOf = async (dir, name) => readFile(join(dir, name, "marker.txt"), "utf8").catch(() => null);

  await check("image cutover recovery: kill before, during, and rollback", async () => {
    // Kill before any rename (decision=complete).
    let dir = join(workDir, "case-before");
    await mkdir(dir, { recursive: true });
    await folderWith(dir, "products", "old-images");
    await folderWith(dir, "products.restore-stage", "new-images");
    await writeFile(join(dir, "journal.json"), JSON.stringify({ decision: "complete", phase: "prepared" }));
    await recoverImageCutover(dir);
    assert(await markerOf(dir, "products") === "new-images", "before: live is not new images");
    assert(await markerOf(dir, "products.restore-old") === "old-images", "before: old images not retained");
    await recoverImageCutover(dir); // idempotent
    assert(await markerOf(dir, "products") === "new-images", "before: second recovery changed state");

    // Kill after live -> old, before staged -> live.
    dir = join(workDir, "case-during");
    await mkdir(dir, { recursive: true });
    await folderWith(dir, "products.restore-old", "old-images");
    await folderWith(dir, "products.restore-stage", "new-images");
    await writeFile(join(dir, "journal.json"), JSON.stringify({ decision: "complete", phase: "cutover" }));
    await recoverImageCutover(dir);
    assert(await markerOf(dir, "products") === "new-images", "during: live is not new images");
    await recoverImageCutover(dir);
    assert(await markerOf(dir, "products") === "new-images", "during: second recovery changed state");

    // Rollback decision after cutover completed.
    dir = join(workDir, "case-rollback");
    await mkdir(dir, { recursive: true });
    await folderWith(dir, "products", "new-images");
    await folderWith(dir, "products.restore-old", "old-images");
    await writeFile(join(dir, "journal.json"), JSON.stringify({ decision: "rollback", phase: "cutover" }));
    await recoverImageCutover(dir);
    assert(await markerOf(dir, "products") === "old-images", "rollback: live is not old images");
    await recoverImageCutover(dir);
    assert(await markerOf(dir, "products") === "old-images", "rollback: second recovery changed state");
    return "before/during/rollback all recover; second run is a no-op";
  });
} finally {
  await dropFixtures().catch(() => {});
  await connection.end().catch(() => {});
  await rm(workDir, { recursive: true, force: true }).catch(() => {});
}

const failed = results.filter(([, status]) => status === "FAIL");
console.log(`\n${results.length - failed.length}/${results.length} restore-method checks passed`);
if (failed.length) process.exitCode = 1;
