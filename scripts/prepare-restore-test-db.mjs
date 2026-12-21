import "dotenv/config";
import mysql from "mysql2/promise";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";
const target = requireConfirmedDatabase(process.env.DATABASE_URL, process.argv, ["_test"]);
const connection = await mysql.createConnection({ host: target.url.hostname, port: Number(target.url.port || 3306), user: decodeURIComponent(target.url.username), password: decodeURIComponent(target.url.password), charset: "utf8mb4" });
try {
  await connection.query(`CREATE DATABASE IF NOT EXISTS \`${target.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await connection.query(`CREATE TABLE IF NOT EXISTS \`${target.database}\`.restore_bootstrap (id INT NOT NULL PRIMARY KEY) ENGINE=InnoDB`);
  await connection.query(`INSERT IGNORE INTO \`${target.database}\`.restore_bootstrap(id) VALUES (1)`);
  console.log(JSON.stringify({ status: "PREPARED", host: target.host, database: target.database }));
} finally { await connection.end(); }
