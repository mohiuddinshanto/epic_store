import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import mysql from "mysql2/promise";

export const quoteId = (value) => `\`${String(value).replaceAll("`", "``")}\``;
const sqlString = (value) => mysql.escape(value, false, "Z");
export const BINARY_TYPES = new Set(["binary", "varbinary", "tinyblob", "blob", "mediumblob", "longblob"]);

export function sqlValue(value, binary = false) {
  if (value === null || value === undefined) return "NULL";
  if (binary) {
    const hex = Buffer.isBuffer(value) ? value.toString("hex") : String(value);
    if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) throw new Error("Invalid binary value received from database");
    return `X'${hex}'`;
  }
  if (Buffer.isBuffer(value)) return `X'${value.toString("hex")}'`;
  if (value instanceof Date) return sqlString(value.toISOString().slice(0, 23).replace("T", " "));
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite numeric value in database row");
    return String(value);
  }
  if (typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  return sqlString(String(value));
}

function tupleCount(statement) {
  const valuesIndex = statement.toUpperCase().indexOf(" VALUES ");
  if (valuesIndex < 0) throw new Error("Generated INSERT statement has no VALUES clause");
  let inString = false;
  let escaped = false;
  let depth = 0;
  let tuples = 0;
  for (let i = valuesIndex + 8; i < statement.length; i += 1) {
    const character = statement[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "'") {
        if (statement[i + 1] === "'") i += 1;
        else inString = false;
      }
      continue;
    }
    if (character === "'") inString = true;
    else if (character === "(") {
      depth += 1;
      if (depth === 1) tuples += 1;
    } else if (character === ")") depth -= 1;
  }
  if (inString || depth !== 0) throw new Error("Generated INSERT statement is malformed");
  return tuples;
}

async function writeWithBackpressure(stream, text) {
  if (!stream.write(text)) await once(stream, "drain");
}

function createSqlHasher() {
  const hash = createHash("sha256");
  return {
    update(text) { hash.update(text, "utf8"); },
    digest() { return hash.digest("hex"); },
  };
}

export async function exportDatabaseSql(connection, database, outputPath, { batchSize = 500, onRow = () => {} } = {}) {
  const output = createWriteStream(outputPath, { flags: "wx" });
  const hash = createSqlHasher();
  const emit = async (text) => { hash.update(text); await writeWithBackpressure(output, text); };
  const tableCounts = {};
  let totalRows = 0;
  let schema = {};

  try {
    const [[versionRow]] = await connection.query("SELECT VERSION() AS version");
    const [[schemaRow]] = await connection.query("SELECT DEFAULT_CHARACTER_SET_NAME AS charsetName, DEFAULT_COLLATION_NAME AS collationName FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()");
    schema = { engineVersion: String(versionRow.version), defaultCharset: schemaRow?.charsetName ?? null, defaultCollation: schemaRow?.collationName ?? null };
    await connection.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT");

    const [tables] = await connection.query("SELECT TABLE_NAME AS tableName FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME");
    if (!tables.length) throw new Error("Target database contains no base tables; refusing an empty backup");

    await emit("-- Streamed logical database backup; UTF-8 is preserved as utf8mb4.\n");
    await emit(`CREATE DATABASE IF NOT EXISTS ${quoteId(database)} CHARACTER SET ${quoteId(schema.defaultCharset || "utf8mb4")} COLLATE ${quoteId(schema.defaultCollation || "utf8mb4_unicode_ci")};\n`);
    await emit(`USE ${quoteId(database)};\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n\n`);

    const tableMeta = new Map();
    for (const { tableName } of tables) {
      const [[createRow]] = await connection.query(`SHOW CREATE TABLE ${quoteId(database)}.${quoteId(tableName)}`);
      const createSql = createRow?.["Create Table"];
      if (typeof createSql !== "string") throw new Error(`Unable to read table definition for ${tableName}`);
      const [columns] = await connection.query("SELECT COLUMN_NAME AS columnName, DATA_TYPE AS dataType FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION", [tableName]);
      const [primaryKeys] = await connection.query("SELECT COLUMN_NAME AS columnName FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'PRIMARY' ORDER BY SEQ_IN_INDEX", [tableName]);
      if (!primaryKeys.length) throw new Error(`Table ${tableName} has no primary key; refusing a non-resumable full-table read`);
      tableMeta.set(tableName, { columns: columns.map((column) => ({ name: column.columnName, binary: BINARY_TYPES.has(String(column.dataType).toLowerCase()) })), keys: primaryKeys.map((key) => key.columnName) });
      await emit(`${createSql};\n\n`);
    }

    for (const { tableName } of tables) {
      const metadata = tableMeta.get(tableName);
      const [[countRow]] = await connection.query(`SELECT COUNT(*) AS rowCount FROM ${quoteId(tableName)}`);
      const expected = Number(countRow.rowCount);
      if (!Number.isSafeInteger(expected) || expected < 0) throw new Error(`Invalid row count for ${tableName}`);
      await emit(`-- BACKUP_TABLE_COUNT ${Buffer.from(tableName, "utf8").toString("base64url")} ${expected}\n`);
      const columnsSql = metadata.columns.map((column) => quoteId(column.name)).join(", ");
      let cursor = null;
      let exported = 0;
      let batchCounter = 0;
      while (true) {
        const where = cursor === null ? "" : ` WHERE ${metadata.keys.map((key, index) => {
          const equal = metadata.keys.slice(0, index).map((prior) => `${quoteId(prior)} = ?`);
          return `(${[...equal, `${quoteId(key)} > ?`].join(" AND ")})`;
        }).join(" OR ")}`;
        const cursorValues = cursor === null ? [] : metadata.keys.flatMap((_key, index) => [...metadata.keys.slice(0, index).map((_prior, priorIndex) => cursor[priorIndex]), cursor[index]]);
        const order = metadata.keys.map(quoteId).join(", ");
        const projections = metadata.columns.map((column) => column.binary ? `HEX(${quoteId(column.name)}) AS ${quoteId(column.name)}` : quoteId(column.name)).join(", ");
        const [rows] = await connection.query(`SELECT ${projections} FROM ${quoteId(tableName)}${where} ORDER BY ${order} LIMIT ?`, [...cursorValues, batchSize]);
        if (!rows.length) break;

        let insertRows = [];
        let statementBytes = 0;
        const flushInsert = async () => {
          if (!insertRows.length) return;
          const statement = `INSERT INTO ${quoteId(tableName)} (${columnsSql}) VALUES ${insertRows.join(",")};\n`;
          const parsedRows = tupleCount(statement);
          await emit(statement);
          exported += parsedRows;
          totalRows += parsedRows;
          insertRows = [];
          statementBytes = 0;
        };

        for (const row of rows) {
          const values = metadata.columns.map((column) => sqlValue(row[column.name], column.binary)).join(",");
          const tuple = `(${values})`;
          const bytes = Buffer.byteLength(tuple, "utf8");
          if (insertRows.length && (insertRows.length >= 200 || statementBytes + bytes > 1024 * 1024)) await flushInsert();
          insertRows.push(tuple);
          statementBytes += bytes;
          onRow(tableName, row);
          cursor = metadata.keys.map((key) => row[key]);
        }
        await flushInsert();
        batchCounter += 1;
        if (batchCounter % 20 === 0 && typeof global.gc === "function") global.gc();
      }
      if (exported !== expected) throw new Error(`Snapshot row count mismatch for ${tableName}: selected ${expected}, exported ${exported}`);
      tableCounts[tableName] = { source: expected, exported };
    }

    await emit("SET FOREIGN_KEY_CHECKS=1;\n");
    await connection.commit();
    output.end();
    await finished(output);
    return { schema, tableCounts, totalRows, sha256: hash.digest() };
  } catch (error) {
    try { await connection.rollback(); } catch {}
    output.destroy();
    throw error;
  }
}

export function countInsertRowsFromSqlLine(line) {
  const marker = /^-- BACKUP_TABLE_COUNT ([A-Za-z0-9_-]+) (\d+)$/.exec(line);
  if (marker) return { table: Buffer.from(marker[1], "base64url").toString("utf8"), count: 0, declared: true, expected: Number(marker[2]) };
  if (!/^INSERT INTO `/.test(line)) return null;
  const match = /^INSERT INTO `((?:``|[^`])+)`/.exec(line);
  if (!match) throw new Error("Malformed INSERT table name in SQL dump");
  return { table: match[1].replaceAll("``", "`"), count: tupleCount(line), declared: false };
}
