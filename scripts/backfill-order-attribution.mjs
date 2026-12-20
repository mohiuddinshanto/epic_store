import { randomUUID } from "node:crypto";
import { config as loadEnv } from "dotenv";
import mysql from "mysql2/promise";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

loadEnv();
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const target = process.argv[2];
if (!['test', 'main'].includes(target)) throw new Error("Usage: node scripts/backfill-order-attribution.mjs test|main");
const url = new URL(process.env.DATABASE_URL);
if (!url.protocol.startsWith("mysql")) throw new Error(`Expected MySQL, received ${url.protocol}`);
const mainDatabase = decodeURIComponent(url.pathname.slice(1));
const database = target === "test" ? `${mainDatabase}_test` : mainDatabase;
if (target === "test" && !database.endsWith("_test")) throw new Error("Test database must end with _test");
url.pathname = `/${database}`;
requireConfirmedDatabase(url.toString(), process.argv, target === "test" ? ["_test"] : []);
const db = await mysql.createConnection({
  host: decodeURIComponent(url.hostname), port: Number(url.port || 3306),
  user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  database, charset: "utf8mb4",
});
const batchSize = 500;
let batches = 0, updated = 0, cursor = "";
function searchTokens(name, phone) {
  const tokens = new Set();
  const chars = Array.from((name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase());
  for (let i = 0; i <= chars.length - 3; i++) tokens.add(`n:${chars.slice(i, i + 3).join("")}`);
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length >= 4) tokens.add(`p:${digits.slice(-4)}`);
  return [...tokens];
}
try {
  while (true) {
    const [rows] = await db.query(
      "SELECT id, shippingDetails FROM `Order` WHERE id > ? ORDER BY id LIMIT ?",
      [cursor, batchSize],
    );
    if (!rows.length) break;
    const searchRows = [];
    const values = rows.map(({ id, shippingDetails }) => {
      const details = typeof shippingDetails === "string" ? JSON.parse(shippingDetails) : shippingDetails;
      const source = details?._source ?? {};
      cursor = id;
      const name = typeof details?.name === "string" ? details.name.slice(0, 191) : null;
      const phone = typeof details?.phone === "string" ? details.phone.slice(0, 32) : null;
      for (const token of searchTokens(name, phone)) searchRows.push([randomUUID(), id, token]);
      return [
        typeof source.source === "string" ? source.source.slice(0, 100) : null,
        typeof source.medium === "string" ? source.medium.slice(0, 100) : null,
        typeof source.campaign === "string" ? source.campaign.slice(0, 500) : null,
        typeof source.ad === "string" ? source.ad.slice(0, 500) : null,
        typeof source.placement === "string" ? source.placement.slice(0, 200) : null,
        typeof source.clickIdType === "string" ? source.clickIdType.slice(0, 16) : null,
        name,
        phone,
        id,
      ];
    });
    for (const value of values) await db.execute(
      "UPDATE `Order` SET source = COALESCE(source, ?), medium = COALESCE(medium, ?), campaign = COALESCE(campaign, ?), adContent = COALESCE(adContent, ?), placement = COALESCE(placement, ?), clickIdType = COALESCE(clickIdType, ?), customerName = COALESCE(customerName, ?), customerPhone = COALESCE(customerPhone, ?) WHERE id = ?",
      value,
    );
    for (let offset = 0; offset < searchRows.length; offset += 1000) {
      await db.query("INSERT IGNORE INTO `OrderSearchToken` (`id`, `orderId`, `token`) VALUES ?", [searchRows.slice(offset, offset + 1000)]);
    }
    updated += rows.length;
    batches++;
    console.log(`[attribution backfill] batch ${batches}: ${rows.length} rows (total ${updated})`);
  }
  console.log(`[attribution backfill] complete: ${updated} order(s) in ${batches} batch(es)`);
} finally {
  await db.end();
}
