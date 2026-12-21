import "dotenv/config";
import mysql from "mysql2/promise";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
import { assertDisposableTestDatabase } from "./lib/test-db-guard.mjs";

const args = process.argv.slice(2);
const source = args.find(value => value.startsWith("--source="))?.slice("--source=".length);
const rawUrl = process.env.DATABASE_URL;
if (!rawUrl || !source || !/^[A-Za-z0-9_]+$/.test(source)) throw new Error("Usage: node scripts/clone-test-database.mjs --source=<disposable database> --confirm-db=<target database>");
const url = new URL(rawUrl);
url.pathname = `/${args.find(value => value.startsWith("--confirm-db="))?.slice("--confirm-db=".length) || ""}`;
const target = requireConfirmedDatabase(url.toString(), args, ["_test", "_bench"]);
assertDisposableTestDatabase(target.url.toString());
if (!/(?:_test|_bench)$/.test(source)) throw new Error("Database clone source must end with _test or _bench");
if (source === target.database) throw new Error("Source and target databases must differ");
const quote = value => `\`${value.replaceAll("`", "``")}\``;
const admin = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), charset: "utf8mb4" });
let destination;
try {
  const [[exists]] = await admin.query("SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?", [source]);
  if (!Number(exists.n)) throw new Error(`Disposable source database ${source} does not exist`);
  await admin.query(`DROP DATABASE IF EXISTS ${quote(target.database)}`);
  await admin.query(`CREATE DATABASE ${quote(target.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  destination = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), database: target.database, charset: "utf8mb4" });
  const [tables] = await admin.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME", [source]);
  await destination.query("SET FOREIGN_KEY_CHECKS=0");
  for (const { name } of tables) {
    const [ddl] = await admin.query(`SHOW CREATE TABLE ${quote(source)}.${quote(name)}`);
    await destination.query(ddl[0]["Create Table"]);
  }
  for (const { name } of tables) await destination.query(`INSERT INTO ${quote(target.database)}.${quote(name)} SELECT * FROM ${quote(source)}.${quote(name)}`);
  await destination.query("SET FOREIGN_KEY_CHECKS=1");
  const [[orderCount]] = await destination.query("SELECT COUNT(*) AS n FROM `Order`");
  console.log(JSON.stringify({ status: "PASS", host: target.host, database: target.database, clonedFrom: source, tables: tables.length, orders: Number(orderCount.n) }));
} finally {
  if (destination) await destination.end();
  await admin.end();
}
