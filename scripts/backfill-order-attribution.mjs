import { config as loadEnv } from "dotenv";
import mysql from "mysql2/promise";

loadEnv();
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const url = new URL(process.env.DATABASE_URL);
if (!url.protocol.startsWith("mysql")) throw new Error(`Expected MySQL, received ${url.protocol}`);
const db = await mysql.createConnection({
  host: decodeURIComponent(url.hostname), port: Number(url.port || 3306),
  user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.slice(1)), charset: "utf8mb4",
});
const batchSize = 500;
let batches = 0, updated = 0, cursor = "";
try {
  while (true) {
    const [rows] = await db.query(
      "SELECT id, shippingDetails FROM `Order` WHERE id > ? ORDER BY id LIMIT ?",
      [cursor, batchSize],
    );
    if (!rows.length) break;
    const values = rows.map(({ id, shippingDetails }) => {
      const details = typeof shippingDetails === "string" ? JSON.parse(shippingDetails) : shippingDetails;
      const source = details?._source ?? {};
      cursor = id;
      return [
        typeof source.source === "string" ? source.source.slice(0, 100) : null,
        typeof source.medium === "string" ? source.medium.slice(0, 100) : null,
        typeof source.campaign === "string" ? source.campaign.slice(0, 500) : null,
        typeof source.ad === "string" ? source.ad.slice(0, 500) : null,
        typeof source.placement === "string" ? source.placement.slice(0, 200) : null,
        typeof source.clickIdType === "string" ? source.clickIdType.slice(0, 16) : null,
        typeof details?.name === "string" ? details.name.slice(0, 191) : null,
        typeof details?.phone === "string" ? details.phone.slice(0, 32) : null,
        id,
      ];
    });
    for (const value of values) await db.execute(
      "UPDATE `Order` SET source = COALESCE(source, ?), medium = COALESCE(medium, ?), campaign = COALESCE(campaign, ?), adContent = COALESCE(adContent, ?), placement = COALESCE(placement, ?), clickIdType = COALESCE(clickIdType, ?), customerName = COALESCE(customerName, ?), customerPhone = COALESCE(customerPhone, ?) WHERE id = ?",
      value,
    );
    updated += rows.length;
    batches++;
    console.log(`[attribution backfill] batch ${batches}: ${rows.length} rows (total ${updated})`);
  }
  console.log(`[attribution backfill] complete: ${updated} order(s) in ${batches} batch(es)`);
} finally {
  await db.end();
}
