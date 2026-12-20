import mysql from "mysql2/promise";
import { config } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

config();
const sourceUrl = new URL(process.env.DATABASE_URL ?? "");
const mainDb = decodeURIComponent(sourceUrl.pathname.slice(1));
const sourceDb = `${mainDb}_test`;
const benchDb = `${mainDb}_bench`;
if (!sourceDb.endsWith("_test") || !benchDb.endsWith("_bench")) throw new Error("Expected _test source and _bench destination");
const targetUrl = new URL(sourceUrl); targetUrl.pathname = `/${benchDb}`;
requireConfirmedDatabase(targetUrl.toString(), process.argv, ["_bench"]);
const connection = await mysql.createConnection({ host: sourceUrl.hostname, port: Number(sourceUrl.port || 3306), user: decodeURIComponent(sourceUrl.username), password: decodeURIComponent(sourceUrl.password), multipleStatements: true, charset: "utf8mb4" });
try {
  const [exists] = await connection.query("SHOW DATABASES LIKE ?", [benchDb]);
  if (exists.length) throw new Error(`${benchDb} already exists; refusing to overwrite it`);
  await connection.query(`CREATE DATABASE \`${benchDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await connection.query(`USE \`${sourceDb}\``);
  const [tables] = await connection.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
  const names = tables.map((row) => Object.values(row)[0]);
  await connection.query("SET FOREIGN_KEY_CHECKS=0");
  await connection.query(`USE \`${benchDb}\``);
  for (const name of names) {
    const safe = String(name).replaceAll("`", "``");
    const [ddl] = await connection.query(`SHOW CREATE TABLE \`${sourceDb}\`.\`${safe}\``);
    const createSql = ddl[0]["Create Table"].replace(/^CREATE TABLE/, "CREATE TABLE IF NOT EXISTS");
    await connection.query(createSql);
    await connection.query(`INSERT INTO \`${benchDb}\`.\`${safe}\` SELECT * FROM \`${sourceDb}\`.\`${safe}\``);
  }
  await connection.query("SET FOREIGN_KEY_CHECKS=1");
  const [[{ count }]] = await connection.query(`SELECT COUNT(*) AS count FROM \`${benchDb}\`.\`Order\``);
  const [[pool]] = await connection.query("SHOW VARIABLES LIKE 'innodb_buffer_pool_size'");
  console.log(JSON.stringify({ database: benchDb, copiedTables: names.length, copiedOrders: Number(count), innodbBufferPoolBytes: Number(pool.Value) }));
} finally { await connection.end(); }
