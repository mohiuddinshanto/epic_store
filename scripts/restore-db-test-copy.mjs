import { readFile } from "node:fs/promises";
import { config as loadEnv } from "dotenv";
import mysql from "mysql2/promise";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

loadEnv();
const backupFile = process.argv[2];
if (!backupFile) throw new Error("Usage: node scripts/restore-db-test-copy.mjs <verified-backup.sql>");
const sourceUrl = new URL(process.env.DATABASE_URL ?? "");
if (!sourceUrl.protocol.startsWith("mysql")) throw new Error("DATABASE_URL must use MySQL");
const sourceDb = decodeURIComponent(sourceUrl.pathname.slice(1));
const testDb = `${sourceDb}_test`;
if (!/^[A-Za-z0-9_]+$/.test(testDb) || !testDb.endsWith("_test")) throw new Error("Unsafe test database name");
const targetUrl = new URL(sourceUrl); targetUrl.pathname = `/${testDb}`;
requireConfirmedDatabase(targetUrl.toString(), process.argv, ["_test"]);
const connectionOptions = {
  host: decodeURIComponent(sourceUrl.hostname), port: Number(sourceUrl.port || 3306),
  user: decodeURIComponent(sourceUrl.username), password: decodeURIComponent(sourceUrl.password),
  multipleStatements: true, charset: "utf8mb4",
};
const connection = await mysql.createConnection(connectionOptions);
try {
  const [found] = await connection.query("SHOW DATABASES LIKE ?", [testDb]);
  if (found.length) throw new Error(`${testDb} already exists; refusing to overwrite it`);
  await connection.query(`CREATE DATABASE \`${testDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  const dump = await readFile(backupFile, "utf8");
  const escaped = sourceDb.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const testDump = dump.replace(new RegExp(escaped, "g"), testDb);
  await connection.query(testDump);
  await connection.changeUser({ database: testDb });
  const [tables] = await connection.query("SHOW TABLES");
  const [orders] = await connection.query("SELECT COUNT(*) AS count FROM `Order`");
  const [migrations] = await connection.query("SELECT COUNT(*) AS count FROM `_prisma_migrations` WHERE finished_at IS NOT NULL");
  console.log(JSON.stringify({ database: testDb, tables: tables.length, orders: Number(orders[0].count), appliedMigrations: Number(migrations[0].count) }));
} finally {
  await connection.end();
}
