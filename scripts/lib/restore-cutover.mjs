// Pure helpers for same-database restore cutover (Stages 2-4).
//
// Restore stages archive tables inside the configured database under a
// job-scoped prefix, then swaps them into place with one multi-table
// RENAME TABLE. These functions are pure (no DB, no fs) so they can be
// unit-tested anywhere and reused by the restore engine and the proof
// script (scripts/test-restore-method.mjs).
//
// Key facts these helpers encode:
// - Table names are limited to 64 characters.
// - InnoDB foreign-key constraint names must be unique within the schema,
//   so a staging copy cannot reuse the live table's constraint names;
//   they are renamed with a job-scoped prefix. Index names are only
//   unique per table and are left unchanged.
// - Foreign keys from excluded tables (Session, ActivityLog, ...) to a
//   live table follow that table when it is renamed. They must be dropped
//   before cutover and re-added afterwards so they point at the new live
//   table, not the retained old one. planExcludedForeignKeys() builds
//   that drop/re-add plan from information_schema rows.

export const EXCLUDED_TABLES = [
  "BackupJob",
  "ActivityLog",
  "Session",
  "Verification",
  "PushSubscription",
  "PushNotificationEvent",
  "FailedEmail",
  "_prisma_migrations",
];

const EXCLUDED_LOWER = new Set(EXCLUDED_TABLES.map((name) => name.toLowerCase()));

export function isExcludedTable(name) {
  return EXCLUDED_LOWER.has(String(name).toLowerCase()) || String(name).startsWith("__epic_");
}

export const MAX_IDENTIFIER_LENGTH = 64;

export function quoteId(value) {
  return `\`${String(value).replaceAll("`", "``")}\``;
}

function jobShort(jobId) {
  const short = String(jobId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();
  if (!short) throw new Error("A job id is required to build staging table names");
  return short;
}

function prefixedTableName(prefix, jobId, table) {
  const name = `${prefix}${jobShort(jobId)}_${table}`;
  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `Staging table name ${name} is ${name.length} characters (limit ${MAX_IDENTIFIER_LENGTH}); table ${table} cannot be staged with this prefix`,
    );
  }
  return name;
}

export function stagingTableName(jobId, table) {
  return prefixedTableName("__epic_new_", jobId, table);
}

export function oldTableName(jobId, table) {
  return prefixedTableName("__epic_old_", jobId, table);
}

// Deterministic short hash (FNV-1a) for truncating long constraint names.
function shortHash(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function stagingConstraintName(jobId, constraint) {
  const prefix = `__epic_fk_${jobShort(jobId)}_`;
  // Strip prefixes from earlier restores first: otherwise every cycle
  // compounds the name until it truncates and loses the original name.
  const base = String(constraint).replace(/^(?:__epic_fk_[a-z0-9]+_)+/i, "");
  const full = `${prefix}${base}`;
  if (full.length <= MAX_IDENTIFIER_LENGTH) return full;
  const keep = MAX_IDENTIFIER_LENGTH - prefix.length - 9; // "_" + 8 hex chars
  return `${prefix}${base.slice(0, keep)}_${shortHash(base)}`;
}

const QUOTED_ID = "`((?:``|[^`])+)`";
const unquote = (value) => value.replaceAll("``", "`");

// Apply `transform` only to SQL outside single-quoted string literals, so a
// column default containing the word REFERENCES or CONSTRAINT is untouched.
function mapOutsideStrings(sql, transform) {
  const parts = [];
  let current = "";
  let inString = false;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    if (inString) {
      current += char;
      if (char === "\\") {
        if (i + 1 < sql.length) current += sql[++i];
      } else if (char === "'") {
        if (sql[i + 1] === "'") {
          current += sql[++i];
        } else {
          inString = false;
          parts.push({ text: current, isString: true });
          current = "";
        }
      }
    } else if (char === "'") {
      if (current) parts.push({ text: current, isString: false });
      current = char;
      inString = true;
    } else {
      current += char;
    }
  }
  if (current) parts.push({ text: current, isString: inString });
  return parts.map((part) => (part.isString ? part.text : transform(part.text))).join("");
}

// Rewrite a SHOW CREATE TABLE statement so it creates the staging copy:
// - table name -> staging name
// - FK constraint names -> job-prefixed names (schema-unique, no collision
//   with the live tables' constraints)
// - REFERENCES to included tables -> their staging names, so the staging
//   set is self-contained and renames carry the references to the live
//   names at cutover
// - REFERENCES to tables outside the included set (excluded tables) are
//   left pointing at the live table, which is not renamed.
export function rewriteCreateTableForStaging(createSql, jobId, includedTables) {
  if (typeof createSql !== "string" || !createSql.trim()) {
    throw new Error("CREATE TABLE statement is required");
  }
  const included = new Map(
    [...includedTables].map((table) => [String(table).toLowerCase(), String(table)]),
  );
  let rewrittenTable = null;
  const result = mapOutsideStrings(createSql, (segment) => {
    let out = segment;
    if (!rewrittenTable) {
      out = out.replace(
        new RegExp(`^(\\s*CREATE\\s+TABLE\\s+)(?:${QUOTED_ID}\\s*\\.\\s*)?${QUOTED_ID}`, "i"),
        (_match, prefix, _schema, table) => {
          rewrittenTable = unquote(table);
          return `${prefix}${quoteId(stagingTableName(jobId, rewrittenTable))}`;
        },
      );
    }
    out = out.replace(
      new RegExp(`\\bCONSTRAINT\\s+${QUOTED_ID}`, "gi"),
      (_match, constraint) => `CONSTRAINT ${quoteId(stagingConstraintName(jobId, unquote(constraint)))}`,
    );
    out = out.replace(
      new RegExp(`\\bREFERENCES\\s+(?:${QUOTED_ID}\\s*\\.\\s*)?${QUOTED_ID}`, "gi"),
      (match, _schema, referenced) => {
        const name = unquote(referenced);
        const canonical = included.get(name.toLowerCase());
        return canonical ? `REFERENCES ${quoteId(stagingTableName(jobId, canonical))}` : match;
      },
    );
    return out;
  });
  if (!rewrittenTable) {
    throw new Error("Statement is not a CREATE TABLE with a quoted table name; refusing to rewrite");
  }
  return result;
}

const FK_RULES = new Set(["CASCADE", "SET NULL", "SET DEFAULT", "RESTRICT", "NO ACTION"]);

function fkRule(value, fallback = "NO ACTION") {
  const rule = String(value ?? fallback).toUpperCase().replace(/\s+/g, " ").trim();
  if (!FK_RULES.has(rule)) throw new Error(`Unsupported foreign key rule: ${value}`);
  return rule;
}

function field(row, ...names) {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null) return row[name];
  }
  return undefined;
}

// Build the drop/re-add plan for foreign keys owned by excluded tables
// that reference included (live) tables. `rows` are information_schema
// rows (KEY_COLUMN_USAGE joined with REFERENTIAL_CONSTRAINTS); both
// camelCase and UPPER_CASE column names are accepted. One plan entry per
// constraint, columns in ordinal order.
export function planExcludedForeignKeys(rows) {
  const grouped = new Map();
  for (const row of rows ?? []) {
    const table = field(row, "tableName", "TABLE_NAME");
    const constraint = field(row, "constraintName", "CONSTRAINT_NAME");
    const column = field(row, "columnName", "COLUMN_NAME");
    const referencedTable = field(row, "referencedTableName", "REFERENCED_TABLE_NAME");
    const referencedColumn = field(row, "referencedColumnName", "REFERENCED_COLUMN_NAME");
    if (!table || !constraint || !column || !referencedTable || !referencedColumn) continue;
    if (!isExcludedTable(table)) continue;
    const key = `${table}\u0000${constraint}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        table: String(table),
        constraint: String(constraint),
        referencedTable: String(referencedTable),
        columns: [],
        updateRule: fkRule(field(row, "updateRule", "UPDATE_RULE")),
        deleteRule: fkRule(field(row, "deleteRule", "DELETE_RULE")),
      });
    }
    grouped.get(key).columns.push({
      column: String(column),
      referencedColumn: String(referencedColumn),
      ordinal: Number(field(row, "ordinalPosition", "ORDINAL_POSITION") ?? 0),
    });
  }
  return [...grouped.values()]
    .sort((a, b) => a.table.localeCompare(b.table) || a.constraint.localeCompare(b.constraint))
    .map((entry) => {
      const columns = [...entry.columns].sort((a, b) => a.ordinal - b.ordinal);
      const columnList = columns.map((c) => quoteId(c.column)).join(", ");
      const referencedList = columns.map((c) => quoteId(c.referencedColumn)).join(", ");
      return {
        table: entry.table,
        constraint: entry.constraint,
        columns: columns.map((c) => c.column),
        referencedTable: entry.referencedTable,
        referencedColumns: columns.map((c) => c.referencedColumn),
        updateRule: entry.updateRule,
        deleteRule: entry.deleteRule,
        dropSql: `ALTER TABLE ${quoteId(entry.table)} DROP FOREIGN KEY ${quoteId(entry.constraint)}`,
        readdSql:
          `ALTER TABLE ${quoteId(entry.table)} ADD CONSTRAINT ${quoteId(entry.constraint)} ` +
          `FOREIGN KEY (${columnList}) REFERENCES ${quoteId(entry.referencedTable)} (${referencedList}) ` +
          `ON DELETE ${entry.deleteRule} ON UPDATE ${entry.updateRule}`,
      };
    });
}
