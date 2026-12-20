import mysql from "mysql2/promise";
import { config } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

config();
const base = new URL(process.env.DATABASE_URL ?? "");
const target = process.argv[2];
if (!["test", "bench", "main"].includes(target)) throw new Error("Usage: node scripts/backfill-order-categories.mjs test|bench|main");
const mainDatabase = decodeURIComponent(base.pathname.slice(1));
const database = target === "main" ? mainDatabase : `${mainDatabase}_${target}`;
if (target === "main" ? database !== mainDatabase : !/_(test|bench)$/.test(database)) throw new Error("Unsafe database target");
const targetUrl = new URL(base); targetUrl.pathname = `/${database}`;
requireConfirmedDatabase(targetUrl.toString(), process.argv, target === "main" ? [] : [target === "test" ? "_test" : "_bench"]);
const db = await mysql.createConnection({ host: base.hostname, port: Number(base.port || 3306), user: decodeURIComponent(base.username), password: decodeURIComponent(base.password) });
try {
  await db.query(`INSERT IGNORE INTO \`${database}\`.OrderCategory (orderId, categoryId) WITH RECURSIVE item_index(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM item_index WHERE n < 49) SELECT o.id, JSON_UNQUOTE(JSON_EXTRACT(o.orderItems, CONCAT('$[', item_index.n, '].categoryId'))) FROM \`${database}\`.\`Order\` o JOIN item_index ON item_index.n < JSON_LENGTH(o.orderItems) WHERE JSON_EXTRACT(o.orderItems, CONCAT('$[', item_index.n, '].categoryId')) IS NOT NULL`);
  const [[result]] = await db.query(`SELECT COUNT(*) AS rowCount FROM \`${database}\`.OrderCategory`);
  console.log(JSON.stringify({ database, orderCategoryRows: Number(result.rowCount) }));
} finally { await db.end(); }
