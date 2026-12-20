import { config as loadEnv } from "dotenv";
import mysql from "mysql2/promise";

loadEnv();
const target = process.argv[2];
if (!['test', 'main'].includes(target)) throw new Error("Usage: node scripts/verify-order-attribution-db.mjs test|main");
const url = new URL(process.env.DATABASE_URL ?? "");
const mainDb = decodeURIComponent(url.pathname.slice(1));
const database = target === "test" ? `${mainDb}_test` : mainDb;
if (target === "test" && !database.endsWith("_test")) throw new Error("Refusing non-test database");
const db = await mysql.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database, charset: "utf8mb4" });
try {
  const [[total]] = await db.query("SELECT COUNT(*) AS count, SUM(source IS NOT NULL) AS withSource FROM `Order`");
  const [[unknown]] = await db.query("SELECT COUNT(*) AS count FROM `Order` WHERE source IS NULL AND JSON_EXTRACT(shippingDetails, '$._source.source') IS NULL");
  const [[benchmark]] = await db.query("SELECT COUNT(*) AS count FROM `Order` WHERE id LIKE 'benchscale\\_%'");
  const [samples] = await db.query("SELECT source, medium, campaign, adContent, placement, clickIdType, shippingDetails FROM `Order` WHERE JSON_EXTRACT(shippingDetails, '$._source.source') IS NOT NULL ORDER BY createdAt ASC LIMIT 20");
  let mismatches = 0;
  for (const row of samples) {
    const details = typeof row.shippingDetails === "string" ? JSON.parse(row.shippingDetails) : row.shippingDetails;
    const source = details?._source ?? {};
    for (const [column, key] of [["source", "source"], ["medium", "medium"], ["campaign", "campaign"], ["adContent", "ad"], ["placement", "placement"], ["clickIdType", "clickIdType"]]) {
      if ((row[column] ?? null) !== (source[key] ?? null)) mismatches++;
    }
  }
  console.log(JSON.stringify({ database, totalOrders: Number(total.count), ordersWithSource: Number(total.withSource ?? 0), unknownOrders: Number(unknown.count), benchmarkTaggedRows: Number(benchmark.count), comparedOldOrders: samples.length, mismatchedFields: mismatches }));
} finally {
  await db.end();
}
